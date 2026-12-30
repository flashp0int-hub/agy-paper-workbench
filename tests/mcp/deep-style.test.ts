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

const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function startMockSidecar(
  dataDir: string,
  responder: (args: { prompt: string; askCount: number; body: Record<string, unknown> }) => string
) {
  const token = 'b'.repeat(64);
  const prompts: string[] = [];
  const jobs = new Map<string, { conversationId: string; status: string; content: string; modelUsed: string }>();
  let askCount = 0;

  const server = http.createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401);
      res.end('{}');
      return;
    }
    const url = req.url || '/';
    let raw = '';
    for await (const ch of req) raw += ch;
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    res.setHeader('Content-Type', 'application/json');

    if (url === '/health') {
      res.end(
        JSON.stringify({
          ok: true,
          pid: process.pid,
          startedAt: new Date().toISOString(),
          agentapiAvailable: true,
          agentapiPath: 'mock',
          activeJobCount: 0,
          uptimeMs: 10,
        })
      );
      return;
    }
    if (url === '/session/ask') {
      askCount++;
      const prompt = String(body.prompt || '');
      prompts.push(prompt);
      const jobId = `sj_${askCount}`;
      const content = responder({ prompt, askCount, body });
      jobs.set(jobId, {
        conversationId: String(body.conversationId || 'conv_style_deep'),
        status: 'done',
        content,
        modelUsed: String(body.model || 'gemini-4-neon-xhigh'),
      });
      res.end(JSON.stringify({ jobId, conversationId: String(body.conversationId || 'conv_style_deep'), status: 'running' }));
      return;
    }
    const m = url.match(/^\/jobs\/([^/]+)$/);
    if (m) {
      const j = jobs.get(decodeURIComponent(m[1]!));
      if (!j) {
        res.writeHead(404);
        res.end('{}');
        return;
      }
      res.end(JSON.stringify({ jobId: m[1], kind: 'ask', elapsedMs: 15, ...j }));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  writeJsonAtomic(path.join(dataDir, 'bridge.json'), {
    port: addr.port,
    token,
    pid: process.pid,
    startedAt: new Date().toISOString(),
  });
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { prompts };
}

function seedTwoPapers(indexDbPath: string): void {
  const db = new DatabaseSync(indexDbPath);
  const items: Array<{ item: ZoteroItemRecord; chunkId: string; page: number; text: string }> = [
    {
      item: {
        key: 'P1',
        itemType: 'journalArticle',
        title: '数字金融与绿色创新效率',
        authors: [{ firstName: '三', lastName: '张', creatorType: 'author' }],
        year: '2024',
        publication: '经济研究',
        language: 'zh-CN',
        collectionKeys: [],
        attachments: [],
        indexedChunkCount: 1,
        hasNotes: false,
        hasAnnotations: false,
      },
      chunkId: 'P1_p4_c0',
      page: 4,
      text: '数字金融通过缓解中小企业融资约束显著提高绿色专利申请质量与持续性。',
    },
    {
      item: {
        key: 'P2',
        itemType: 'journalArticle',
        title: '供应链韧性与低碳转型',
        authors: [{ firstName: '四', lastName: '李', creatorType: 'author' }],
        year: '2023',
        publication: '管理世界',
        language: 'zh-CN',
        collectionKeys: [],
        attachments: [],
        indexedChunkCount: 1,
        hasNotes: false,
        hasAnnotations: false,
      },
      chunkId: 'P2_p9_c0',
      page: 9,
      text: '产业链协同网络能够降低低碳工艺升级中的技术搜寻成本与试错风险。',
    },
  ];
  try {
    for (const row of items) {
      db.prepare(
        `INSERT INTO items(itemKey, itemType, title, year, hasNotes, hasAnnotations, indexedChunkCount, json)
         VALUES (?, ?, ?, ?, 0, 0, 1, ?)`
      ).run(row.item.key, row.item.itemType, row.item.title, row.item.year ?? null, JSON.stringify(row.item));
      db.prepare(
        `INSERT INTO chunks(chunkId, itemKey, attachmentKey, sourceType, pageNumber, pageLabel, charOffset, text, annotationComment)
         VALUES (?, ?, ?, 'pdf', ?, ?, 0, ?, NULL)`
      ).run(row.chunkId, row.item.key, `ATT_${row.item.key}`, row.page, `p.${row.page}`, row.text);
      db.prepare(
        `INSERT INTO chunks_fts(chunkId, itemKey, title, text, annotationComment) VALUES (?, ?, ?, ?, '')`
      ).run(row.chunkId, row.item.key, row.item.title, row.text);
    }
  } finally {
    db.close();
  }
}

const SAMPLE_AUTHOR_CORPUS = [
  '一、引言',
  '数字技术渗透实体经济已成定势。企业绿色转型却仍受制于要素错配与信息摩擦。既有举措多偏重末端补贴，难以从根源扭转激励偏差。据此，本文着力厘清数字金融影响绿色技术创新的传导机理，以期回应现实关切。',
  '二、文献综述',
  '既有研究围绕环境规制与企业创新展开广泛讨论。部分学者指出，命令控制型政策在短期内推高合规成本。另一些学者强调，市场激励工具更能引导企业自主研发。相比之下，关于数字金融如何协同改善资金可得性的研究仍显薄弱。',
  '四、实证检验与回归结果',
  '回归结果显示，核心解释变量系数为0.184，且在1%水平上显著为正。更换被解释变量度量口径后，基准结论依然稳健。异质性检验表明，该正向效应在民营企业与融资约束较高样本中尤为突出。工具变量估计进一步缓解了潜在内生性担忧。',
].join('\n\n');

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

describe('4-Layer Deep Stylometry & Anti-Drift Engine', () => {
  it('indexes role-classified exemplars in SQLite FTS5, retrieves by role+query, and isolates by styleId', async () => {
    const dataDir = makeTempDir('pw-deep-style-');
    const store = new ProjectStore(dataDir);
    const zotero = new ZoteroEngine({ dataDir });
    const sidecar = new SidecarClient(dataDir);
    const styleEngine = new StyleEngine({ store, zotero, sidecar });
    cleanups.push(() => zotero.close());

    await startMockSidecar(dataDir, () =>
      '```json\n' +
      JSON.stringify({
        description: '冷峻精炼的中文实证期刊风格',
        lexicalPreferences: ['据此', '厘清', '着力', '尤为突出'],
        lexicalAvoidances: ['总而言之', '显而易见'],
        sentenceOpeners: ['据此，', '回归结果显示，', '相比之下，'],
        antiPatterns: ['滥用首先其次最后三段式'],
        rhythmRules: ['短句立论，长句推进机制，严格控制「的」字频率'],
        reasoningChain: ['现实张力', '文献分歧', '传导机制', '实证验证'],
      }) +
      '\n```'
    );

    const samplePath = path.join(dataDir, 'author.txt');
    fs.writeFileSync(samplePath, SAMPLE_AUTHOR_CORPUS, 'utf8');

    const started = await styleEngine.startExtract({
      name: '冷峻实证风',
      scope: 'global',
      uploadedFilePaths: [samplePath],
    });
    expect(started.stats.deParticlePer100Chars).toBeDefined();
    expect(started.stats.sentenceLengthStdDev).toBeGreaterThan(0);
    expect(started.stats.voiceSignature).toBeDefined();
    expect(started.stats.aiClicheBlacklist?.length).toBeGreaterThan(0);

    const polled = await styleEngine.pollExtract(started.jobId);
    expect(polled.status).toBe('done');
    const style = polled.style!;
    expect(style.exemplars?.length).toBe(3);
    expect(style.sentenceOpeners).toContain('据此，');
    expect(style.antiPatterns).toContain('滥用首先其次最后三段式');

    // Role + FTS5 retrieval prioritizes empirical paragraph when asking about 回归结果
    const empMatches = styleEngine.retrieveStyleExemplars(
      style.id,
      '异质性检验 回归结果',
      '四、实证结果',
      2
    );
    expect(empMatches[0]?.role).toBe('empirical');
    expect(empMatches[0]?.text).toContain('回归结果显示');

    // Literature retrieval prioritizes literature review paragraph
    const litMatches = styleEngine.retrieveStyleExemplars(
      style.id,
      '既有文献 环境规制',
      '二、文献综述',
      2
    );
    expect(litMatches[0]?.role).toBe('literature');
    expect(litMatches[0]?.text).toContain('既有研究');

    // Strict isolation by styleId
    expect(styleEngine.retrieveStyleExemplars('other_style_id', '回归结果', '实证', 2)).toEqual([]);
  });

  it('auto-calibrates AI-cliché draft while strictly preserving [E1], and rejects calibration that drops [E1]', async () => {
    const dataDir = makeTempDir('pw-deep-cal-');
    const store = new ProjectStore(dataDir);
    const zotero = new ZoteroEngine({ dataDir });
    const sidecar = new SidecarClient(dataDir);
    const styleEngine = new StyleEngine({ store, zotero, sidecar });
    const ai = new AiOrchestrator({
      store,
      zotero,
      sidecar,
      retrieveExemplars: (sid, q, h, l, pid) =>
        styleEngine.retrieveStyleExemplars(sid, q, h, l, pid),
    });
    cleanups.push(() => zotero.close());
    seedTwoPapers(zotero.indexDbPath);

    // Save a style card directly & index its exemplars
    const style = store.saveStyle({
      id: 'st_cal_test',
      name: '严谨期刊风',
      scope: 'global',
      createdAt: '',
      updatedAt: '',
      samples: [],
      exemplars: [
        {
          id: 'ex-1',
          role: 'empirical',
          text: '回归结果表明，融资约束缓解是关键传导渠道。工具变量检验进一步排除了内生性干扰。',
          charCount: 38,
          sentenceCount: 2,
          sourceLabel: '范文A',
        },
      ],
      stats: {
        sentenceCount: 8,
        clauseCount: 16,
        charCount: 200,
        paragraphCount: 2,
        meanSentenceLen: 22,
        medianSentenceLen: 21,
        p90SentenceLen: 32,
        meanClauseLen: 11,
        shortRatio: 0.25,
        mediumRatio: 0.65,
        longRatio: 0.1,
        alternationScore: 0.65,
        discourseMarkers: [{ word: '据此', count: 2 }],
        perspectiveStats: { firstPersonSingular: 0, firstPersonPluralOrPaper: 2, impersonalRatio: 0.75 },
        sentenceLengthStdDev: 7,
        deParticlePer100Chars: 3.5,
        voiceSignature: 'benwen',
        aiClicheBlacklist: ['值得注意的是', '总而言之', '毋庸置疑'],
      },
      lexicalPreferences: ['据此', '厘清'],
      lexicalAvoidances: ['总而言之'],
      rhythmRules: ['短长交替'],
      reasoningChain: ['现象', '机制', '验证'],
    });
    styleEngine.indexStyleExemplars(style);

    const mock = await startMockSidecar(dataDir, ({ askCount }) => {
      if (askCount === 1) {
        // First draft hits banned AI clichés!
        return `${GROUNDING_JSON_START}${JSON.stringify({
          grounded: true,
          segments: [
            {
              text: '值得注意的是，总而言之，数字金融通过缓解中小企业融资约束显著提高绿色专利申请质量与持续性。',
              relation: 'paraphrase',
              evidenceIds: ['E1'],
            },
          ],
        })}${GROUNDING_JSON_END}`;
      }
      if (askCount === 2) {
        // Calibration pass removes clichés & keeps [E1] cleanly!
        return `${GROUNDING_JSON_START}${JSON.stringify({
          grounded: true,
          segments: [
            {
              text: '数字金融借由缓解融资约束改善绿色专利质量。这一效应具备持续性。',
              relation: 'paraphrase',
              evidenceIds: ['E1'],
            },
          ],
        })}${GROUNDING_JSON_END}`;
      }
      if (askCount === 3) {
        // Second test initial draft hits AI cliché
        return `${GROUNDING_JSON_START}${JSON.stringify({
          grounded: true,
          segments: [
            {
              text: '毋庸置疑，数字金融通过缓解融资约束显著提升绿色专利申请质量。',
              relation: 'paraphrase',
              evidenceIds: ['E1'],
            },
          ],
        })}${GROUNDING_JSON_END}`;
      }
      // Second test calibration tries to DROP [E1] — must be REJECTED!
      return `${GROUNDING_JSON_START}${JSON.stringify({
        grounded: true,
        segments: [
          {
            text: '数字金融改善了绿色专利质量。',
            relation: 'paraphrase',
            evidenceIds: [],
          },
        ],
      })}${GROUNDING_JSON_END}`;
    });

    const proj = store.createProject({ name: '校准测试' });
    store.updateProject(proj.id, {
      selectedZoteroItemKeys: ['P1'],
      activeStyleId: style.id,
      styleEnabled: true,
      styleStrength: 'strict',
    });

    // Case 1: Calibration succeeds and keeps E1
    const s1 = await ai.startTask({
      projectId: proj.id,
      taskKind: 'selection_cited_rewrite',
      mode: 'library',
      instruction: '改写数字金融缓解融资约束的作用',
      selectedText: '数字金融能提升绿色创新。',
    });
    // Prompt places style mirror block AFTER evidence and BEFORE user instruction!
    const p1 = mock.prompts[0]!;
    expect(p1.indexOf('【本轮唯一允许引用的文献原文切片】')).toBeLessThan(p1.indexOf('【高优先级文风镜像锚点'));
    expect(p1.indexOf('【高优先级文风镜像锚点')).toBeLessThan(p1.indexOf('【用户指令】'));
    expect(p1).toContain('严禁借用其中任何研究对象、数据或事实');

    const calPending = await ai.pollJob(s1.jobId);
    expect(calPending.status).toBe('retrying');
    const done1 = await ai.pollJob(s1.jobId);
    expect(done1.status).toBe('done');
    expect(done1.result?.styleFidelity?.calibrated).toBe(true);
    expect(done1.result?.styleFidelity?.aiClicheHits).toEqual([]);
    expect(done1.result?.plainText).not.toContain('值得注意的是');
    expect(done1.result?.citations?.[0]?.itemKey).toBe('P1');

    // Case 2: Calibration drops [E1] -> discarded, pre-cal grounded draft preserved!
    const s2 = await ai.startTask({
      projectId: proj.id,
      taskKind: 'selection_cited_rewrite',
      mode: 'library',
      instruction: '再次改写数字金融与绿色专利',
      selectedText: '数字金融缓解融资约束。',
    });
    await ai.pollJob(s2.jobId); // triggers calibration
    const done2 = await ai.pollJob(s2.jobId);
    expect(done2.status).toBe('done');
    expect(done2.result?.styleFidelity?.calibrated).toBe(true);
    expect(done2.result?.plainText).toContain('毋庸置疑'); // pre-cal grounded winner retained!
    expect(done2.result?.citations?.[0]?.itemKey).toBe('P1');
  });

  it('splits long selections (>650 chars) into sequential sliding-window chunks with cadence anchor carryover and merged citations', async () => {
    const dataDir = makeTempDir('pw-deep-long-');
    const store = new ProjectStore(dataDir);
    const zotero = new ZoteroEngine({ dataDir });
    const sidecar = new SidecarClient(dataDir);
    const ai = new AiOrchestrator({ store, zotero, sidecar });
    cleanups.push(() => zotero.close());
    seedTwoPapers(zotero.indexDbPath);

    const style = store.saveStyle({
      id: 'st_long',
      name: '长文本测试风',
      scope: 'global',
      createdAt: '',
      updatedAt: '',
      samples: [],
      stats: {
        sentenceCount: 10,
        clauseCount: 20,
        charCount: 250,
        paragraphCount: 3,
        meanSentenceLen: 25,
        medianSentenceLen: 24,
        p90SentenceLen: 36,
        meanClauseLen: 12,
        shortRatio: 0.2,
        mediumRatio: 0.6,
        longRatio: 0.2,
        alternationScore: 0.6,
        discourseMarkers: [],
        perspectiveStats: { firstPersonSingular: 0, firstPersonPluralOrPaper: 2, impersonalRatio: 0.8 },
      },
      lexicalPreferences: ['据此'],
      lexicalAvoidances: [],
      rhythmRules: ['保持节奏一致'],
      reasoningChain: ['机制', '检验'],
    });

    const mock = await startMockSidecar(dataDir, ({ askCount }) => {
      if (askCount === 1) {
        return `${GROUNDING_JSON_START}${JSON.stringify({
          grounded: true,
          segments: [
            {
              text: '数字金融显著缓解中小企业融资约束。第一段收尾句锚点在这里。',
              relation: 'paraphrase',
              evidenceIds: ['E1'],
            },
          ],
        })}${GROUNDING_JSON_END}`;
      }
      return `${GROUNDING_JSON_START}${JSON.stringify({
        grounded: true,
        segments: [
          {
            text: '供应链协同网络亦能降低低碳工艺升级的技术搜寻成本。',
            relation: 'paraphrase',
            evidenceIds: ['E1'],
          },
        ],
      })}${GROUNDING_JSON_END}`;
    });

    const longSelection =
      '数字金融通过改善信息不对称缓解中小企业融资约束并提升绿色专利申请质量与持续性。'.repeat(10) +
      '\n\n' +
      '供应链协同网络降低低碳工艺升级的技术搜寻成本与试错风险。'.repeat(10);
    expect(longSelection.length).toBeGreaterThan(650);

    const proj = store.createProject({ name: '长文本防漂移测试' });
    store.updateProject(proj.id, {
      selectedZoteroItemKeys: ['P1', 'P2'],
      activeStyleId: style.id,
      styleEnabled: true,
      styleStrength: 'light', // skip calibration so exact 2 chunk calls
    });

    const start = await ai.startTask({
      projectId: proj.id,
      taskKind: 'selection_cited_rewrite',
      mode: 'library',
      instruction: '按目标文风分段改写并保持前后衔接',
      selectedText: longSelection,
    });

    const mid = await ai.pollJob(start.jobId);
    expect(mid.status).toBe('running');
    expect(mid.queueNote).toContain('2/2');
    // Verify second chunk prompt received tail cadence anchor from chunk 1!
    expect(mock.prompts).toHaveLength(2);
    expect(mock.prompts[1]).toContain('【前序段落韵律衔接锚点');
    expect(mock.prompts[1]).toContain('第一段收尾句锚点在这里');

    const done = await ai.pollJob(start.jobId);
    expect(done.status).toBe('done');
    expect(done.result?.segments).toHaveLength(2);
    expect(done.result?.plainText).toContain('第一段收尾句锚点在这里');
    expect(done.result?.plainText).toContain('供应链协同网络亦能降低');
    expect(done.result?.styleFidelity).toBeDefined();
    expect(done.result?.citations?.length).toBeGreaterThanOrEqual(1);
  });
});
