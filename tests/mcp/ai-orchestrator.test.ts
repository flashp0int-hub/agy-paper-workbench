import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { AiOrchestrator } from '../../src/mcp/ai-orchestrator';
import { ProjectStore, writeJsonAtomic } from '../../src/mcp/project-store';
import { SidecarClient } from '../../src/mcp/sidecar-client';
import { StyleEngine } from '../../src/mcp/style-engine';
import { ZoteroEngine } from '../../src/mcp/zotero-engine';
import {
  GROUNDING_JSON_END,
  GROUNDING_JSON_START,
  type ZoteroItemRecord,
} from '../../src/shared/types';

interface MockServerHandle {
  url: string;
  port: number;
  token: string;
  calls: Array<{ endpoint: string; body: Record<string, unknown> }>;
  close: () => Promise<void>;
}

const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function startMockSidecar(
  dataDir: string,
  responder: (args: {
    endpoint: string;
    body: Record<string, unknown>;
    askCount: number;
  }) => { status?: string; content?: string; modelUsed?: string; conversationId?: string; compactError?: string }
): Promise<MockServerHandle> {
  const token = 'a'.repeat(64);
  const calls: MockServerHandle['calls'] = [];
  const jobs = new Map<
    string,
    { conversationId: string; kind: 'ask' | 'compact'; status: string; content?: string; modelUsed?: string; error?: string }
  >();
  let askCount = 0;

  const server = http.createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    const url = req.url || '/';
    let rawBody = '';
    for await (const chunk of req) rawBody += chunk;
    const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
    calls.push({ endpoint: url, body });

    res.setHeader('Content-Type', 'application/json');

    if (url === '/health') {
      res.end(
        JSON.stringify({
          ok: true,
          pid: process.pid,
          startedAt: new Date().toISOString(),
          agentapiAvailable: true,
          agentapiPath: 'mock-agentapi',
          activeJobCount: 0,
          uptimeMs: 100,
        })
      );
      return;
    }

    if (url === '/session/ask') {
      askCount++;
      const jobId = `sj_ask_${askCount}`;
      const reply = responder({ endpoint: url, body, askCount });
      const convId = reply.conversationId || String(body.conversationId || 'conv_perm_1');
      jobs.set(jobId, {
        conversationId: convId,
        kind: 'ask',
        status: reply.status || 'done',
        content: reply.content,
        modelUsed: reply.modelUsed || String(body.model || 'gemini-4-neon-xhigh'),
      });
      res.end(JSON.stringify({ jobId, conversationId: convId, status: 'running' }));
      return;
    }

    if (url === '/session/compact') {
      const jobId = `sj_cmp_${calls.length}`;
      const reply = responder({ endpoint: url, body, askCount });
      const convId = String(body.conversationId || 'conv_perm_1');
      jobs.set(jobId, {
        conversationId: convId,
        kind: 'compact',
        status: reply.compactError ? 'error' : 'done',
        error: reply.compactError,
      });
      res.end(JSON.stringify({ jobId, conversationId: convId, status: 'compacting' }));
      return;
    }

    const getJobMatch = url.match(/^\/jobs\/([^/]+)$/);
    if (getJobMatch && req.method === 'GET') {
      const job = jobs.get(decodeURIComponent(getJobMatch[1]!));
      if (!job) {
        res.writeHead(404);
        res.end(JSON.stringify({ error: 'not found' }));
        return;
      }
      res.end(JSON.stringify({ jobId: getJobMatch[1], elapsedMs: 25, ...job }));
      return;
    }

    const cancelMatch = url.match(/^\/jobs\/([^/]+)\/cancel$/);
    if (cancelMatch && req.method === 'POST') {
      const job = jobs.get(decodeURIComponent(cancelMatch[1]!));
      if (job) job.status = 'cancelled';
      res.end(JSON.stringify({ jobId: cancelMatch[1], status: 'cancelled', draining: true }));
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ error: 'unknown endpoint' }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };

  writeJsonAtomic(path.join(dataDir, 'bridge.json'), {
    port: addr.port,
    token,
    pid: process.pid,
    startedAt: new Date().toISOString(),
  });

  const handle: MockServerHandle = {
    url: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    token,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
  cleanups.push(() => handle.close());
  return handle;
}

function seedZoteroChunk(indexDbPath: string): void {
  const db = new DatabaseSync(indexDbPath);
  const item: ZoteroItemRecord = {
    key: 'PAPER_A',
    itemType: 'journalArticle',
    title: '绿色信贷政策与企业低碳转型',
    authors: [{ firstName: '明', lastName: '王', creatorType: 'author' }],
    year: '2024',
    publication: '中国工业经济',
    volume: '42',
    issue: '1',
    pages: '18-35',
    language: 'zh-CN',
    collectionKeys: [],
    attachments: [],
    indexedChunkCount: 1,
    hasNotes: false,
    hasAnnotations: false,
  };
  try {
    db.prepare(
      `INSERT INTO items(itemKey, itemType, title, year, hasNotes, hasAnnotations, indexedChunkCount, json)
       VALUES (?, ?, ?, ?, 0, 0, 1, ?)`
    ).run(item.key, item.itemType, item.title, item.year ?? null, JSON.stringify(item));
    db.prepare(
      `INSERT INTO chunks(chunkId, itemKey, attachmentKey, sourceType, pageNumber, pageLabel, charOffset, text, annotationComment)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'PAPER_A_p5_c0',
      'PAPER_A',
      'ATT_A',
      'pdf',
      5,
      'p.5',
      0,
      '绿色信贷政策通过提高高污染企业融资成本，倒逼企业加快低碳技术创新与产业升级。',
      null
    );
    db.prepare(
      `INSERT INTO chunks_fts(chunkId, itemKey, title, text, annotationComment)
       VALUES (?, ?, ?, ?, ?)`
    ).run(
      'PAPER_A_p5_c0',
      'PAPER_A',
      item.title,
      '绿色信贷政策通过提高高污染企业融资成本，倒逼企业加快低碳技术创新与产业升级。',
      ''
    );
  } finally {
    db.close();
  }
}

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

describe('AiOrchestrator & StyleEngine', () => {
  it('blocks Type A task when no Zotero items are selected, while allowing Type B manuscript-only', async () => {
    const dataDir = makeTempDir('pw-ai-empty-');
    const store = new ProjectStore(dataDir);
    const zotero = new ZoteroEngine({ dataDir });
    const sidecar = new SidecarClient(dataDir);
    const ai = new AiOrchestrator({ store, zotero, sidecar });
    cleanups.push(() => zotero.close());

    await startMockSidecar(dataDir, () => ({
      content: `${GROUNDING_JSON_START}${JSON.stringify({
        grounded: true,
        segments: [{ text: '精简后的学术表述。', relation: 'manuscript_only', evidenceIds: [] }],
      })}${GROUNDING_JSON_END}`,
    }));

    const proj = store.createProject({ name: '空选库测试' });
    const blocked = await ai.startTask({
      projectId: proj.id,
      taskKind: 'selection_cited_rewrite',
      mode: 'library',
      instruction: '用文献改写',
      selectedText: '企业需要转型。',
    });
    expect(blocked.status).toBe('error');
    expect(blocked.error).toContain('文献库藏');

    const typeB = await ai.startTask({
      projectId: proj.id,
      taskKind: 'selection_condense',
      mode: 'manuscript',
      instruction: '精简凝练',
      selectedText: '企业需要加快推进自身的绿色转型工作。',
    });
    expect(typeB.status).not.toBe('error');
    const done = await ai.pollJob(typeB.jobId);
    expect(done.status).toBe('done');
    expect(done.result?.segments[0]?.verified).toBe(true);
    expect(done.result?.segments[0]?.relation).toBe('manuscript_only');
    expect(store.getProject(proj.id)?.conversationId).toBe('conv_perm_1');
  });

  it('retries once automatically when Type A cites fabricated [E99], then builds citations strictly from SQLite metadata', async () => {
    const dataDir = makeTempDir('pw-ai-retry-');
    const store = new ProjectStore(dataDir);
    const zotero = new ZoteroEngine({ dataDir });
    const sidecar = new SidecarClient(dataDir);
    const ai = new AiOrchestrator({ store, zotero, sidecar });
    cleanups.push(() => zotero.close());
    seedZoteroChunk(zotero.indexDbPath);

    const mock = await startMockSidecar(dataDir, ({ askCount }) => {
      if (askCount === 1) {
        return {
          conversationId: 'conv_zh_99',
          content: `${GROUNDING_JSON_START}${JSON.stringify({
            grounded: true,
            segments: [
              { text: '虚构引用的句子。', relation: 'paraphrase', evidenceIds: ['E99'] },
            ],
          })}${GROUNDING_JSON_END}`,
        };
      }
      return {
        conversationId: 'conv_zh_99',
        content: `${GROUNDING_JSON_START}${JSON.stringify({
          grounded: true,
          segments: [
            { text: '绿色信贷政策通过推高高污染企业融资成本促进低碳技术创新。', relation: 'paraphrase', evidenceIds: ['E1'] },
          ],
        })}${GROUNDING_JSON_END}`,
      };
    });

    const proj = store.createProject({ name: '重试校验测试' });
    store.updateProject(proj.id, { selectedZoteroItemKeys: ['PAPER_A'] });

    const start = await ai.startTask({
      projectId: proj.id,
      taskKind: 'caret_chat',
      mode: 'library',
      instruction: '绿色信贷政策如何影响低碳技术？',
    });

    // First poll triggers post-validator failure + automatic 1-shot retry!
    const retrying = await ai.pollJob(start.jobId);
    expect(retrying.status).toBe('retrying');
    expect(retrying.retryCount).toBe(1);

    // Second poll completes with valid SQLite-resolved citation!
    const done = await ai.pollJob(start.jobId);
    expect(done.status).toBe('done');
    expect(done.result?.repairedOnce).toBe(true);
    expect(done.result?.hasUnverifiedSegments).toBe(false);
    expect(done.result?.citations).toHaveLength(1);
    expect(done.result?.citations?.[0]?.title).toBe('绿色信贷政策与企业低碳转型');
    expect(done.result?.citations?.[0]?.pageLabel).toBe('p.5');
    expect(done.result?.citations?.[0]?.excerpt).toContain('提高高污染企业融资成本');
    expect(mock.calls.filter((c) => c.endpoint === '/session/ask')).toHaveLength(2);
  });

  it('marks remaining unverified segments with warning after 1 failed retry and triggers auto /compact safely', async () => {
    const dataDir = makeTempDir('pw-ai-warn-');
    const store = new ProjectStore(dataDir);
    const zotero = new ZoteroEngine({ dataDir });
    const sidecar = new SidecarClient(dataDir);
    const ai = new AiOrchestrator({ store, zotero, sidecar });
    cleanups.push(() => zotero.close());
    seedZoteroChunk(zotero.indexDbPath);

    await startMockSidecar(dataDir, ({ endpoint }) => {
      if (endpoint === '/session/compact') {
        return { compactError: 'simulated compact failure' };
      }
      return {
        conversationId: 'conv_persist',
        content: `${GROUNDING_JSON_START}${JSON.stringify({
          grounded: true,
          segments: [{ text: '依然没有依据的论述。', relation: 'paraphrase', evidenceIds: ['E99'] }],
        })}${GROUNDING_JSON_END}`,
      };
    });

    const proj = store.createProject({ name: '标红告警测试' });
    store.updateProject(proj.id, {
      selectedZoteroItemKeys: ['PAPER_A'],
      conversationId: 'conv_persist',
      turnsSinceLastCompact: 2,
    });

    // Trigger auto-compact on project open/switch — verify graceful non-archiving fallback on error!
    const cmp = await ai.triggerAutoCompactIfNeeded(proj.id);
    expect(cmp.compactTriggered).toBe(true);
    const cmpDone = await ai.pollJob(cmp.compactJobId!);
    expect(cmpDone.status).toBe('error');
    expect(cmpDone.compactWarning).toContain('simulated compact failure');
    expect(store.getProject(proj.id)?.conversationId).toBe('conv_persist');

    // Start task that stays ungrounded even after 1 retry
    const start = await ai.startTask({
      projectId: proj.id,
      taskKind: 'caret_chat',
      mode: 'library',
      instruction: '请论述绿色信贷政策',
    });
    const r1 = await ai.pollJob(start.jobId);
    expect(r1.status).toBe('retrying');
    const r2 = await ai.pollJob(start.jobId);
    expect(r2.status).toBe('done');
    expect(r2.result?.hasUnverifiedSegments).toBe(true);
    expect(r2.result?.segments[0]?.verified).toBe(false);
    expect(r2.result?.segments[0]?.warning).toContain('E99');
  });

  it('polls an already-completed in-memory auto-compact job on reopen and skips duplicate compaction when turnsSinceLastCompact resets to 0', async () => {
    const dataDir = makeTempDir('pw-ai-reopen-cmp-');
    const store = new ProjectStore(dataDir);
    const zotero = new ZoteroEngine({ dataDir });
    const sidecar = new SidecarClient(dataDir);
    const ai = new AiOrchestrator({ store, zotero, sidecar });
    cleanups.push(() => zotero.close());

    const mock = await startMockSidecar(dataDir, () => ({
      conversationId: 'conv_cmp_ok',
    }));

    const proj = store.createProject({ name: '重开压缩去重测试' });
    store.updateProject(proj.id, {
      conversationId: 'conv_cmp_ok',
      turnsSinceLastCompact: 3,
    });

    // First open triggers compact, but UI closes without calling ai_poll_job(compactJobId).
    const first = await ai.triggerAutoCompactIfNeeded(proj.id);
    expect(first.compactTriggered).toBe(true);
    expect(first.compactJobId).toBeTruthy();

    // Second open polls the in-memory compact job, resets turnsSinceLastCompact to 0, and does NOT re-trigger!
    const second = await ai.triggerAutoCompactIfNeeded(proj.id);
    expect(second.compactTriggered).toBe(false);
    expect(second.compactJobId).toBeNull();
    expect(store.getProject(proj.id)?.turnsSinceLastCompact).toBe(0);
    expect(store.getProject(proj.id)?.lastCompactedAt).toBeTruthy();
    expect(mock.calls.filter((c) => c.endpoint === '/session/compact')).toHaveLength(1);
  });

  it('runs StyleEngine dual-stage extraction on dedicated permanent style session with chunked upload', async () => {
    const dataDir = makeTempDir('pw-style-');
    const store = new ProjectStore(dataDir);
    const zotero = new ZoteroEngine({ dataDir });
    const sidecar = new SidecarClient(dataDir);
    const styleEngine = new StyleEngine({ store, zotero, sidecar });
    cleanups.push(() => zotero.close());

    const mock = await startMockSidecar(dataDir, () => ({
      conversationId: 'conv_style_global',
      content:
        '```json\n' +
        JSON.stringify({
          description: '严谨实证型中文经济学期刊风',
          lexicalPreferences: ['旨在', '据此', '显著'],
          lexicalAvoidances: ['总而言之', '显而易见'],
          rhythmRules: ['短句点题，长句推演机制'],
          reasoningChain: ['现实痛点', '文献分歧', '机制推演', '实证检验'],
        }) +
        '\n```',
    }));

    const sampleText =
      '数字技术正在重塑企业创新范式。本文旨在探讨数字化转型对企业绿色专利产出的影响机制，据此构建双向固定效应模型展开检验。结果表明，融资约束缓解发挥了显著的中介作用。';
    const b64 = Buffer.from(sampleText, 'utf8').toString('base64');
    const mid = Math.ceil(b64.length / 2);

    const c0 = await styleEngine.uploadSampleChunk({
      uploadId: 'up1',
      fileName: 'sample.txt',
      chunkIndex: 0,
      totalChunks: 2,
      base64Data: b64.slice(0, mid),
      scope: 'global',
    });
    expect(c0.completed).toBe(false);

    const c1 = await styleEngine.uploadSampleChunk({
      uploadId: 'up1',
      fileName: 'sample.txt',
      chunkIndex: 1,
      totalChunks: 2,
      base64Data: b64.slice(mid),
      scope: 'global',
    });
    expect(c1.completed).toBe(true);
    expect(c1.filePath).toBeTruthy();

    const started = await styleEngine.startExtract({
      name: '经济研究范式',
      scope: 'global',
      uploadedFilePaths: [c1.filePath!],
    });
    expect(started.sampleCount).toBe(1);
    expect(started.stats.sentenceCount).toBe(3);

    const polled = await styleEngine.pollExtract(started.jobId);
    expect(polled.status).toBe('done');
    expect(polled.style?.name).toBe('经济研究范式');
    expect(polled.style?.lexicalPreferences).toContain('旨在');
    expect(store.getSettings().styleAnalysisConversationId).toBe('conv_style_global');
    expect(mock.calls.find((c) => c.endpoint === '/session/ask')?.body.title).toBe(
      '[论文工作台 · 文风分析]'
    );
  });
});
