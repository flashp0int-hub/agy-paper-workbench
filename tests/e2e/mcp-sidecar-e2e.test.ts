import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, type ChildProcess } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
  GROUNDING_JSON_END,
  GROUNDING_JSON_START,
  MCP_APP_MIME_TYPE,
  MCP_APP_RESOURCE_URI,
  MCP_TOOL_NAMES,
  PLUGIN_DISPLAY_NAME,
  type AiJobStatus,
  type BridgeFileInfo,
  type OpenWorkbenchResult,
} from '../../src/shared/types';

const REPO_ROOT = path.resolve(process.cwd());
const DIST_MCP = path.join(REPO_ROOT, 'dist', 'mcp-server.mjs');
const DIST_SIDECAR = path.join(REPO_ROOT, 'dist', 'sidecar.mjs');
const DIST_UI = path.join(REPO_ROOT, 'dist', 'ui.html');
const MOCK_AGENTAPI = path.join(REPO_ROOT, 'tests', 'e2e', 'fixtures', 'mock-agentapi.mjs');
const THINKING_SENTINEL = 'SECRET_THINKING_TRACE_MUST_NEVER_LEAK_9f8e7d6c';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup on Windows if a file handle is still closing.
    }
  });
  return dir;
}

/**
 * Minimal pure-Node ZIP reader (zero external dependencies) to inspect `word/document.xml`
 * inside exported `.docx` files.
 */
function readZipEntryUtf8(zipPath: string, targetName: string): string | null {
  const buf = fs.readFileSync(zipPath);
  let offset = 0;
  while (offset + 30 <= buf.length) {
    const sig = buf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break; // Local file header signature
    const method = buf.readUInt16LE(offset + 8);
    const compSize = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const dataStart = offset + 30 + nameLen + extraLen;
    const flags = buf.readUInt16LE(offset + 6);

    // Handle data descriptor (bit 3) by falling back to central directory when needed.
    if (flags & 0x08 && compSize === 0) break;

    const compData = buf.subarray(dataStart, dataStart + compSize);
    if (name === targetName) {
      if (method === 0) return compData.toString('utf8');
      if (method === 8) return zlib.inflateRawSync(compData).toString('utf8');
      throw new Error(`Unsupported zip method: ${method}`);
    }
    offset = dataStart + compSize;
  }

  // Fallback: scan Central Directory for ZIP entries created with streaming data descriptors.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const cdCount = buf.readUInt16LE(eocd + 10);
  let pos = cdOffset;
  for (let i = 0; i < cdCount; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    if (name === targetName) {
      const lNameLen = buf.readUInt16LE(localOffset + 26);
      const lExtraLen = buf.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + lNameLen + lExtraLen;
      const slice = buf.subarray(start, start + compSize);
      if (method === 0) return slice.toString('utf8');
      if (method === 8) return zlib.inflateRawSync(slice).toString('utf8');
      throw new Error(`Unsupported zip method: ${method}`);
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

/**
 * Generates a real CID/CMap Chinese PDF encoded with `/Encoding /UniGB-UCS2-H`
 * so `pdfjs-dist` MUST load `dist/pdf-cmaps/UniGB-UCS2-H.bcmap` to decode Chinese characters!
 */
function makeChineseCmapPdf(text: string): Buffer {
  const utf16Hex = [...text]
    .map((ch) => ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'))
    .join('');
  const stream = `BT /F1 12 Tf 72 720 Td <${utf16Hex}> Tj ET`;
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 612 792] /Contents 6 0 R >> endobj',
    '4 0 obj << /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [5 0 R] >> endobj',
    '5 0 obj << /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> >> endobj',
    `6 0 obj << /Length ${Buffer.byteLength(stream, 'ascii')} >> stream\n${stream}\nendstream endobj`,
  ];

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'ascii'));
    body += `${obj}\n`;
  }
  const xrefPos = Buffer.byteLength(body, 'ascii');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(body, 'ascii');
}

function createWalZoteroFixture(zoteroDir: string): { openWriter: DatabaseSync } {
  fs.mkdirSync(path.join(zoteroDir, 'storage', 'ATT_CN1'), { recursive: true });
  const pdfPath = path.join(zoteroDir, 'storage', 'ATT_CN1', 'digital_finance.pdf');
  fs.writeFileSync(
    pdfPath,
    makeChineseCmapPdf('数字金融发展能够显著缓解民营企业融资约束并促进绿色技术创新。'),
  );

  const dbPath = path.join(zoteroDir, 'zotero.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA wal_autocheckpoint = 0;

    CREATE TABLE itemTypes (itemTypeID INTEGER PRIMARY KEY, typeName TEXT);
    CREATE TABLE fieldsCombined (fieldID INTEGER PRIMARY KEY, fieldName TEXT);
    CREATE TABLE creatorTypes (creatorTypeID INTEGER PRIMARY KEY, creatorType TEXT);
    CREATE TABLE collections (collectionID INTEGER PRIMARY KEY, collectionName TEXT, parentCollectionID INTEGER, key TEXT);
    CREATE TABLE deletedCollections (collectionID INTEGER PRIMARY KEY);
    CREATE TABLE items (itemID INTEGER PRIMARY KEY, itemTypeID INTEGER, key TEXT);
    CREATE TABLE deletedItems (itemID INTEGER PRIMARY KEY);
    CREATE TABLE itemDataValues (valueID INTEGER PRIMARY KEY, value TEXT);
    CREATE TABLE itemData (itemID INTEGER, fieldID INTEGER, valueID INTEGER);
    CREATE TABLE creators (creatorID INTEGER PRIMARY KEY, firstName TEXT, lastName TEXT, fieldMode INTEGER);
    CREATE TABLE itemCreators (itemID INTEGER, creatorID INTEGER, creatorTypeID INTEGER, orderIndex INTEGER);
    CREATE TABLE collectionItems (collectionID INTEGER, itemID INTEGER);
    CREATE TABLE itemAttachments (itemID INTEGER PRIMARY KEY, parentItemID INTEGER, linkMode INTEGER, contentType TEXT, path TEXT);
    CREATE TABLE itemNotes (itemID INTEGER PRIMARY KEY, parentItemID INTEGER, note TEXT);
    CREATE TABLE itemAnnotations (itemID INTEGER PRIMARY KEY, parentItemID INTEGER, annotationText TEXT, annotationComment TEXT, annotationPageLabel TEXT);

    INSERT INTO itemTypes VALUES (1, 'journalArticle'), (2, 'attachment'), (3, 'note'), (4, 'annotation');
    INSERT INTO fieldsCombined VALUES (1, 'title'), (2, 'date'), (3, 'publicationTitle'), (4, 'volume'), (5, 'issue'), (6, 'pages'), (7, 'DOI'), (8, 'abstractNote'), (9, 'language');
    INSERT INTO creatorTypes VALUES (1, 'author');

    INSERT INTO collections VALUES (1, '数字金融', NULL, 'COLL_FIN');

    INSERT INTO items VALUES (1, 1, 'ZH_SELECTED');
    INSERT INTO itemDataValues VALUES
      (1, '数字金融发展与企业绿色技术创新'),
      (2, '2024'),
      (3, '经济研究'),
      (4, '59'),
      (5, '4'),
      (6, '45-62'),
      (7, '10.1234/er.2024.99'),
      (8, '验证数字金融对企业融资约束的缓解机制。'),
      (9, 'zh-CN');
    INSERT INTO itemData VALUES (1,1,1),(1,2,2),(1,3,3),(1,4,4),(1,5,5),(1,6,6),(1,7,7),(1,8,8),(1,9,9);
    INSERT INTO creators VALUES (1, '明远', '张', 0), (2, '思齐', '陈', 0), (3, '知夏', '林', 0), (4, '安琪', '周', 0);
    INSERT INTO itemCreators VALUES (1,1,1,0),(1,2,1,1),(1,3,1,2),(1,4,1,3);
    INSERT INTO collectionItems VALUES (1, 1);

    INSERT INTO items VALUES (10, 2, 'ATT_CN1'), (11, 3, 'NOTE_CN1'), (12, 4, 'ANN_CN1');
    INSERT INTO itemAttachments VALUES (10, 1, 0, 'application/pdf', 'storage:digital_finance.pdf');
    INSERT INTO itemNotes VALUES (11, 1, '<p>实证结果表明<strong>数字金融</strong>降低信息不对称。</p>');
    INSERT INTO itemAnnotations VALUES (12, 10, '高技能地区边际效应更强，约提升35.4%。', '核心发现', '52');

    -- Unselected item with unique sentinel that MUST NEVER leak when scoped to ZH_SELECTED
    INSERT INTO items VALUES (2, 1, 'EN_UNSELECTED');
    INSERT INTO itemDataValues VALUES
      (20, 'Unselected Quantum Banking Study'),
      (21, '2023'),
      (22, 'Journal of Finance'),
      (23, 'UNIQUE_LEAK_SENTINEL_量子银行机密结论_XYZ999');
    INSERT INTO itemData VALUES (2,1,20),(2,2,21),(2,3,22),(2,8,23);
    INSERT INTO creators VALUES (5, 'Alice', 'Smith', 0), (6, 'Bob', 'Jones', 0), (7, 'Carol', 'Lee', 0), (8, 'Dave', 'Kim', 0);
    INSERT INTO itemCreators VALUES (2,5,1,0),(2,6,1,1),(2,7,1,2),(2,8,1,3);
  `);

  // Write extra WAL-only annotation without checkpointing.
  db.exec(`
    INSERT INTO itemDataValues VALUES (50, 'WAL实时增量批注：区域算力协同显著改善研发效率');
    INSERT INTO items VALUES (13, 3, 'NOTE_WAL_ONLY');
    INSERT INTO itemNotes VALUES (13, 1, '<p>WAL实时增量批注：区域算力协同显著改善研发效率</p>');
  `);

  return { openWriter: db };
}

function createMockAgentApiShim(binDir: string): void {
  fs.mkdirSync(binDir, { recursive: true });
  if (process.platform === 'win32') {
    fs.writeFileSync(
      path.join(binDir, 'agentapi.bat'),
      `@echo off\r\nnode "${MOCK_AGENTAPI}" %*\r\n`,
      'utf8',
    );
  } else {
    const sh = path.join(binDir, 'agentapi');
    fs.writeFileSync(sh, `#!/bin/sh\nexec node "${MOCK_AGENTAPI}" "$@"\n`, 'utf8');
    fs.chmodSync(sh, 0o755);
  }
}

function writeScenario(scenarioPath: string, data: Record<string, unknown>): void {
  fs.writeFileSync(scenarioPath, JSON.stringify(data, null, 2), 'utf8');
}

function resetMockCounter(mockStateDir: string): void {
  fs.writeFileSync(path.join(mockStateDir, 'counter.json'), JSON.stringify({ askIndex: 0 }), 'utf8');
}

function readCalls(mockStateDir: string): Array<{
  subcommand: string;
  flags: Record<string, unknown>;
  positional: string[];
}> {
  const file = path.join(mockStateDir, 'calls.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l));
}

async function waitForBridgeFile(dataDir: string, timeoutMs = 8000): Promise<BridgeFileInfo> {
  const bridgePath = path.join(dataDir, 'bridge.json');
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fs.existsSync(bridgePath)) {
      try {
        return JSON.parse(fs.readFileSync(bridgePath, 'utf8')) as BridgeFileInfo;
      } catch {
        // Retry if mid-write
      }
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for bridge.json in ${dataDir}`);
}

async function pollAiJobUntilDone(
  client: Client,
  jobId: string,
  timeoutMs = 15000,
): Promise<AiJobStatus> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await client.callTool({
      name: MCP_TOOL_NAMES.aiPollJob,
      arguments: { jobId },
    });
    const sc = (res as { structuredContent?: AiJobStatus }).structuredContent!;
    if (!sc) throw new Error(`ai_poll_job returned no structuredContent: ${JSON.stringify(res)}`);
    if (sc.status === 'done' || sc.status === 'cancelled' || sc.status === 'error') {
      return sc;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for AI job ${jobId}`);
}

function wrapGroundingJson(payload: Record<string, unknown>): string {
  return `${GROUNDING_JSON_START}\n${JSON.stringify(payload)}\n${GROUNDING_JSON_END}`;
}

describe('End-to-End: built dist/sidecar.mjs + built dist/mcp-server.mjs over real stdio JSON-RPC', () => {
  it('passes full protocol, WAL Zotero + CJK PDF CMap, zero-fabrication retry, permanent session, /compact, soft-cancel draining, and DOCX/OMML round-trip gates', async () => {
    // Gate 0: built artifacts exist & UI fits limits
    expect(fs.existsSync(DIST_MCP)).toBe(true);
    expect(fs.existsSync(DIST_SIDECAR)).toBe(true);
    expect(fs.existsSync(DIST_UI)).toBe(true);
    const uiBytes = fs.statSync(DIST_UI).size;
    expect(uiBytes).toBeLessThan(10 * 1024 * 1024);
    expect(uiBytes).toBeLessThan(3 * 1024 * 1024);
    expect(fs.readdirSync(path.join(REPO_ROOT, 'dist', 'pdf-cmaps')).length).toBeGreaterThan(100);

    const dataDir = makeTempDir('pw-e2e-data-');
    const appDataDir = makeTempDir('pw-e2e-appdata-');
    const mockStateDir = makeTempDir('pw-e2e-mockstate-');
    const binDir = makeTempDir('pw-e2e-bin-');
    const zoteroDir = makeTempDir('pw-e2e-zotero-');
    const scenarioPath = path.join(mockStateDir, 'scenario.json');
    const releaseFile = path.join(mockStateDir, 'release-turn.flag');

    createMockAgentApiShim(binDir);
    writeScenario(scenarioPath, { responses: [] });
    const { openWriter } = createWalZoteroFixture(zoteroDir);
    cleanups.push(() => {
      try {
        openWriter.close();
      } catch {
        // ignore
      }
    });

    const pathKey = process.platform === 'win32' ? 'Path' : 'PATH';
    const childEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) childEnv[k] = v;
    }
    childEnv[pathKey] = `${binDir}${path.delimiter}${process.env.PATH ?? process.env.Path ?? ''}`;
    childEnv.PATH = childEnv[pathKey];
    childEnv.ANTIGRAVITY_APP_DATA_DIR = appDataDir;
    childEnv.PW_MOCK_STATE_DIR = mockStateDir;
    childEnv.PW_MOCK_SCENARIO = scenarioPath;
    // Force transcript fallback mode cleanly (no real LS endpoint)
    delete childEnv.ANTIGRAVITY_LS_ADDRESS;
    delete childEnv.ANTIGRAVITY_CSRF_TOKEN;

    // Spawn REAL built dist/sidecar.mjs
    const sidecarProc: ChildProcess = spawn(
      process.execPath,
      [DIST_SIDECAR, `--data-dir=${dataDir}`],
      { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          if (sidecarProc.exitCode !== null) return resolve();
          sidecarProc.once('exit', () => resolve());
          sidecarProc.kill('SIGTERM');
          setTimeout(() => {
            if (sidecarProc.exitCode === null) sidecarProc.kill();
            resolve();
          }, 1500);
        }),
    );

    const bridgeInfo = await waitForBridgeFile(dataDir);
    expect(bridgeInfo.token).toMatch(/^[0-9a-f]{64}$/);

    // Verify Sidecar rejects unauthenticated HTTP requests (401)
    const unauthRes = await fetch(`http://127.0.0.1:${bridgeInfo.port}/health`);
    expect(unauthRes.status).toBe(401);

    // Spawn REAL built dist/mcp-server.mjs over stdio JSON-RPC
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [DIST_MCP, `--data-dir=${dataDir}`, `--plugin-root=${REPO_ROOT}`],
      env: childEnv,
    });
    const client = new Client({ name: 'e2e-verifier', version: '1.0.0' }, {});
    await client.connect(transport);
    cleanups.push(async () => {
      await client.close();
    });

    // 1. Resources check
    const resList = await client.listResources();
    const uiRes = resList.resources.find((r) => r.uri === MCP_APP_RESOURCE_URI);
    expect(uiRes?.mimeType).toBe(MCP_APP_MIME_TYPE);
    const uiRead = await client.readResource({ uri: MCP_APP_RESOURCE_URI });
    expect(uiRead.contents[0]?.mimeType).toBe(MCP_APP_MIME_TYPE);
    expect(String((uiRead.contents[0] as { text?: string }).text)).toContain('<!doctype html>');

    // 2. Tools list & visibility check
    const toolsList = await client.listTools();
    const toolMap = new Map(toolsList.tools.map((t) => [t.name, t]));
    const openTool = toolMap.get(MCP_TOOL_NAMES.openPaperWorkbench)!;
    const openMeta = (openTool as unknown as { _meta?: Record<string, unknown> })._meta;
    expect(
      (openMeta?.['com.google.antigravity/ui'] as { entrypoints?: unknown[] })?.entrypoints,
    ).toEqual([{ type: 'global', title: PLUGIN_DISPLAY_NAME }]);
    for (const toolName of Object.values(MCP_TOOL_NAMES)) {
      expect(toolMap.has(toolName), `Missing tool ${toolName}`).toBe(true);
      if (toolName === MCP_TOOL_NAMES.openPaperWorkbench) continue;
      const meta = (toolMap.get(toolName) as unknown as { _meta?: { ui?: { visibility?: string[] } } })
        ._meta;
      expect(meta?.ui?.visibility).toEqual(['app']);
    }

    // 3. open_paper_workbench({}) compact (<100KB, <50KB) & sidecarReady === true
    const openRes = await client.callTool({
      name: MCP_TOOL_NAMES.openPaperWorkbench,
      arguments: {},
    });
    expect(Buffer.byteLength(JSON.stringify(openRes), 'utf8')).toBeLessThan(50 * 1024);
    const openSc = (openRes as { structuredContent?: OpenWorkbenchResult }).structuredContent!;
    expect(openSc.sidecarReady).toBe(true);
    const projectId = openSc.activeProject.id;

    // 4. WAL Zotero sync + CJK PDF CMap extraction + strict scoped FTS5 retrieval
    const setZotRes = await client.callTool({
      name: MCP_TOOL_NAMES.zoteroSetDir,
      arguments: { dataDir: zoteroDir },
    });
    const zotSc = (setZotRes as { structuredContent?: { found: boolean; itemCount: number } })
      .structuredContent!;
    expect(zotSc.found).toBe(true);
    expect(zotSc.itemCount).toBe(2);

    // Search scoped to ZH_SELECTED for Chinese PDF text (proves CJK CMap loaded!)
    const pdfSearch = await client.callTool({
      name: MCP_TOOL_NAMES.zoteroSearch,
      arguments: { query: '缓解民营企业融资约束', itemKeys: ['ZH_SELECTED'], topK: 5 },
    });
    const pdfChunks = (pdfSearch as { structuredContent?: { chunks: Array<{ sourceType: string; text: string; itemKey: string }> } })
      .structuredContent!.chunks;
    expect(pdfChunks.length).toBeGreaterThanOrEqual(1);
    expect(pdfChunks.every((c) => c.itemKey === 'ZH_SELECTED')).toBe(true);

    // Search WAL-only uncommitted note
    const walSearch = await client.callTool({
      name: MCP_TOOL_NAMES.zoteroSearch,
      arguments: { query: '区域算力协同', itemKeys: ['ZH_SELECTED'], topK: 5 },
    });
    expect(
      (walSearch as { structuredContent?: { chunks: unknown[] } }).structuredContent!.chunks.length,
    ).toBeGreaterThanOrEqual(1);

    // Attempt to retrieve unselected sentinel while scoped to ZH_SELECTED -> MUST return 0!
    const leakSearch = await client.callTool({
      name: MCP_TOOL_NAMES.zoteroSearch,
      arguments: { query: '量子银行机密结论', itemKeys: ['ZH_SELECTED'], topK: 5 },
    });
    expect(
      (leakSearch as { structuredContent?: { chunks: unknown[] } }).structuredContent!.chunks,
    ).toHaveLength(0);

    // 5. Type A zero-fabrication retry: Turn 1 invents [E99], retry anchors [E1]
    await client.callTool({
      name: MCP_TOOL_NAMES.projectUpdate,
      arguments: {
        projectId,
        patch: {
          selectedZoteroItemKeys: ['ZH_SELECTED'],
          selectedModel: 'gemini-4-neon-xhigh',
        },
      },
    });

    resetMockCounter(mockStateDir);
    writeScenario(scenarioPath, {
      responses: [
        {
          content: wrapGroundingJson({
            grounded: true,
            segments: [
              {
                text: '虚假捏造论断称数字金融导致融资成本翻倍。',
                relation: 'paraphrase',
                evidenceIds: ['E99'],
              },
            ],
          }),
          model: 'gemini-4-neon-xhigh',
        },
        {
          content: wrapGroundingJson({
            grounded: true,
            segments: [
              {
                text: '数字金融发展通过降低信息不对称缓解了企业融资约束。',
                relation: 'paraphrase',
                evidenceIds: ['E1'],
              },
            ],
          }),
          model: 'gemini-4-neon-xhigh',
        },
      ],
    });

    const job1Start = await client.callTool({
      name: MCP_TOOL_NAMES.aiStartTask,
      arguments: {
        projectId,
        taskKind: 'selection_cited_rewrite',
        mode: 'library',
        instruction: '结合融资约束证据改写',
        selectedText: '数字金融有助融资。',
        selectedZoteroItemKeys: ['ZH_SELECTED'],
      },
    });
    const job1Id = (job1Start as { structuredContent?: AiJobStatus }).structuredContent!.jobId;
    const job1Done = await pollAiJobUntilDone(client, job1Id);
    expect(job1Done.status).toBe('done');
    expect(job1Done.retryCount).toBe(1);
    expect(job1Done.result?.hasUnverifiedSegments).toBe(false);
    expect(job1Done.result?.grounded).toBe(true);
    expect(JSON.stringify(job1Done)).not.toContain(THINKING_SENTINEL);
    const permanentConvId = job1Done.conversationId!;
    expect(permanentConvId).toBeTruthy();

    // 6. Persistent ungrounded Type A after retry -> flagged red warning (hasUnverifiedSegments: true)
    resetMockCounter(mockStateDir);
    writeScenario(scenarioPath, {
      responses: [
        {
          content: wrapGroundingJson({
            grounded: true,
            segments: [{ text: '未经证实的外推结论一。', relation: 'paraphrase', evidenceIds: ['E99'] }],
          }),
          model: 'gemini-4-carbon-high',
        },
        {
          content: wrapGroundingJson({
            grounded: true,
            segments: [{ text: '依然未经证实的外推结论二。', relation: 'paraphrase', evidenceIds: ['E88'] }],
          }),
          model: 'gemini-4-carbon-high',
        },
      ],
    });
    // Switch model per turn on SAME permanent conversation!
    const job2Start = await client.callTool({
      name: MCP_TOOL_NAMES.aiStartTask,
      arguments: {
        projectId,
        taskKind: 'selection_expand',
        mode: 'library',
        instruction: '数字金融 融资约束 扩写',
        selectedText: '融资约束渠道。',
        model: 'gemini-4-carbon-high',
        selectedZoteroItemKeys: ['ZH_SELECTED'],
      },
    });
    const job2Done = await pollAiJobUntilDone(
      client,
      (job2Start as { structuredContent?: AiJobStatus }).structuredContent!.jobId,
    );
    expect(job2Done.status).toBe('done');
    expect(job2Done.conversationId).toBe(permanentConvId); // Permanent reuse!
    expect(job2Done.retryCount).toBe(1);
    expect(job2Done.result?.hasUnverifiedSegments).toBe(true);
    expect(job2Done.result?.segments.some((s) => !s.verified)).toBe(true);
    expect(JSON.stringify(job2Done)).not.toContain(THINKING_SENTINEL);

    // 7. Type B `仅基于本稿` works cleanly with ZERO Zotero papers selected!
    resetMockCounter(mockStateDir);
    writeScenario(scenarioPath, {
      responses: [
        {
          content: wrapGroundingJson({
            grounded: true,
            segments: [
              {
                text: '凝练表述：数字化进程改善了资源配置效率。',
                relation: 'manuscript_only',
                evidenceIds: [],
              },
            ],
          }),
          model: 'gemini-4-hydrogen-high',
        },
      ],
    });
    const job3Start = await client.callTool({
      name: MCP_TOOL_NAMES.aiStartTask,
      arguments: {
        projectId,
        taskKind: 'selection_condense',
        mode: 'manuscript',
        instruction: '精简凝练本句',
        selectedText: '在数字化持续推进的过程之中，整体资源配置效率得到了改善。',
        model: 'gemini-4-hydrogen-high',
        selectedZoteroItemKeys: [],
      },
    });
    const job3Done = await pollAiJobUntilDone(
      client,
      (job3Start as { structuredContent?: AiJobStatus }).structuredContent!.jobId,
    );
    expect(job3Done.status).toBe('done');
    expect(job3Done.conversationId).toBe(permanentConvId);
    expect(job3Done.result?.hasUnverifiedSegments).toBe(false);
    expect(JSON.stringify(job3Done)).not.toContain(THINKING_SENTINEL);

    // 8. Reopen /compact gate: triggers when turnsSinceLastCompact > 0, skips when 0!
    const compactBefore = readCalls(mockStateDir).filter(
      (c) => c.subcommand === 'send-message' && c.positional[1] === '/compact',
    ).length;
    const reopen1 = await client.callTool({
      name: MCP_TOOL_NAMES.openPaperWorkbench,
      arguments: {},
    });
    const r1 = (reopen1 as { structuredContent?: OpenWorkbenchResult }).structuredContent!;
    expect(r1.compactTriggered).toBe(true);
    // Allow compact job to finish polling
    await new Promise((r) => setTimeout(r, 800));
    const compactAfter1 = readCalls(mockStateDir).filter(
      (c) => c.subcommand === 'send-message' && c.positional[1] === '/compact',
    ).length;
    expect(compactAfter1).toBe(compactBefore + 1);

    // Reopen again immediately -> turnsSinceLastCompact === 0 -> MUST NOT trigger /compact!
    const reopen2 = await client.callTool({
      name: MCP_TOOL_NAMES.openPaperWorkbench,
      arguments: {},
    });
    const r2 = (reopen2 as { structuredContent?: OpenWorkbenchResult }).structuredContent!;
    expect(r2.compactTriggered).toBe(false);
    await new Promise((r) => setTimeout(r, 200));
    const compactAfter2 = readCalls(mockStateDir).filter(
      (c) => c.subcommand === 'send-message' && c.positional[1] === '/compact',
    ).length;
    expect(compactAfter2).toBe(compactAfter1);

    // 9. Soft-cancel draining mutex directly against live dist/sidecar.mjs
    resetMockCounter(mockStateDir);
    if (fs.existsSync(releaseFile)) fs.unlinkSync(releaseFile);
    writeScenario(scenarioPath, {
      responses: [
        {
          content: 'CANCELLED_TURN_MUST_NEVER_APPEAR',
          releaseFile,
          model: 'gemini-4-neon-xhigh',
        },
        {
          content: 'SECOND_TURN_CLEAN_RESULT',
          model: 'gemini-4-neon-xhigh',
        },
      ],
    });
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bridgeInfo.token}`,
    };
    const slowAsk = (await (
      await fetch(`http://127.0.0.1:${bridgeInfo.port}/session/ask`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          conversationId: permanentConvId,
          model: 'gemini-4-neon-xhigh',
          prompt: 'slow gated turn',
        }),
      })
    ).json()) as { jobId: string };

    await new Promise((r) => setTimeout(r, 150));
    const cancelRes = (await (
      await fetch(`http://127.0.0.1:${bridgeInfo.port}/jobs/${slowAsk.jobId}/cancel`, {
        method: 'POST',
        headers: authHeaders,
      })
    ).json()) as { status: string; draining: boolean };
    expect(cancelRes.status).toBe('cancelled');
    expect(cancelRes.draining).toBe(true);

    // Queue successor turn while first turn is still draining
    const nextAsk = (await (
      await fetch(`http://127.0.0.1:${bridgeInfo.port}/session/ask`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          conversationId: permanentConvId,
          model: 'gemini-4-neon-xhigh',
          prompt: 'successor turn',
        }),
      })
    ).json()) as { jobId: string; status: string };
    expect(nextAsk.status).toBe('draining_previous');

    // Release first turn -> successor must execute cleanly with zero cross-contamination
    fs.writeFileSync(releaseFile, 'go', 'utf8');
    let nextStatus: { status: string; content?: string } = { status: 'draining_previous' };
    const waitStart = Date.now();
    while (Date.now() - waitStart < 10000) {
      nextStatus = (await (
        await fetch(`http://127.0.0.1:${bridgeInfo.port}/jobs/${nextAsk.jobId}`, {
          headers: authHeaders,
        })
      ).json()) as { status: string; content?: string };
      if (nextStatus.status === 'done' || nextStatus.status === 'error') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(nextStatus.status).toBe('done');
    expect(nextStatus.content).toBe('SECOND_TURN_CLEAN_RESULT');
    expect(JSON.stringify(nextStatus)).not.toContain('CANCELLED_TURN_MUST_NEVER_APPEAR');
    expect(JSON.stringify(nextStatus)).not.toContain(THINKING_SENTINEL);

    // Verify permanent conversation creation count = 1 & per-turn --model switching logged!
    const allCalls = readCalls(mockStateDir);
    const newConvs = allCalls.filter((c) => c.subcommand === 'new-conversation');
    expect(newConvs).toHaveLength(1);
    const modelsUsed = allCalls
      .filter((c) => c.subcommand === 'send-message' && c.flags.asUser && c.flags.model)
      .map((c) => c.flags.model);
    expect(modelsUsed).toContain('gemini-4-carbon-high');
    expect(modelsUsed).toContain('gemini-4-hydrogen-high');

    // 10. .docx Export (Chinese headings, table, OMML m:oMath, GB/T 7714 bib) -> Re-import round-trip!
    const testDoc = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '一、实证研究设计' }] },
        {
          type: 'paragraph',
          attrs: { indent: true },
          content: [
            { type: 'text', text: '既有研究表明数字金融显著缓解融资约束' },
            { type: 'citation', attrs: { itemKey: 'ZH_SELECTED', pageLabel: 'p.52' } },
            { type: 'text', text: '，核心模型满足 ' },
            { type: 'mathInline', attrs: { latex: 'Y_{it}=\\alpha+\\beta X_{it}' } },
            { type: 'text', text: '。' },
          ],
        },
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '变量名称' }] }] },
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '估计系数' }] }] },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '数字金融' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '0.248***' }] }] },
              ],
            },
          ],
        },
      ],
    };

    await client.callTool({
      name: MCP_TOOL_NAMES.docSave,
      arguments: { projectId, content: testDoc },
    });

    const exportedPath = path.join(dataDir, 'roundtrip-test.docx');
    const expRes = await client.callTool({
      name: MCP_TOOL_NAMES.docxExport,
      arguments: { projectId, outputPath: exportedPath, citationStyle: 'sequential' },
    });
    const expSc = (
      expRes as { structuredContent?: { filePath: string; ommlConvertedCount: number } }
    ).structuredContent!;
    expect(fs.existsSync(expSc.filePath)).toBe(true);
    expect(expSc.ommlConvertedCount).toBeGreaterThanOrEqual(1);

    const docXml = readZipEntryUtf8(expSc.filePath, 'word/document.xml');
    expect(docXml).toBeTruthy();
    expect(docXml).toContain('一、实证研究设计');
    expect(docXml).toContain('<w:tbl');
    expect(docXml).toContain('<m:oMath');
    expect(docXml).toContain('参考文献');
    expect(docXml).toContain('[J]');
    expect(docXml).toContain('等');

    // Re-import into a second project and verify headings + table + Chinese text survive
    const p2Res = await client.callTool({
      name: MCP_TOOL_NAMES.projectCreate,
      arguments: { name: '导入回环验证' },
    });
    const p2Id = (p2Res as { structuredContent?: { project: { id: string } } }).structuredContent!.project.id;
    const impRes = await client.callTool({
      name: MCP_TOOL_NAMES.docxImport,
      arguments: { projectId: p2Id, filePath: expSc.filePath },
    });
    const impText = JSON.stringify(impRes);
    expect(impText).toContain('一、实证研究设计');
    expect(impText).toContain('变量名称');
    expect(impText).toContain('0.248***');
    expect(impText).toContain('数字金融发展与企业绿色技术创新');
  }, 45_000);
});
