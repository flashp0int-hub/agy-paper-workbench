/**
 * Atomic JSON persistence for global settings, multi-paper projects, TipTap
 * documents, rolling snapshots (20 max), chat view history, Style DNA cards,
 * and chunked uploads.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  DEFAULT_MODEL_ID,
  DEFAULT_THEME_CONFIG,
  type ChatViewEntry,
  type CitationNodeAttrs,
  type CitationStyle,
  type DocumentJson,
  type DocumentState,
  type GlobalSettings,
  type OutlineItem,
  type ProjectCreateArgs,
  type ProjectMeta,
  type ProjectSnapshotMeta,
  type ProjectUpdateArgs,
  type StyleDNA,
  type StyleUploadChunkArgs,
  type StyleUploadChunkResult,
  type TipTapNode,
} from '../shared/types';

const MAX_SNAPSHOTS = 20;
const AUTO_SNAPSHOT_INTERVAL_MS = 5 * 60 * 1000;

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function sanitizeId(raw: string, fallback = 'default'): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned.slice(0, 80);
}

function sanitizeFileName(raw: string): string {
  const base = path.basename(raw).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return base || 'upload.bin';
}

export function writeJsonAtomic(filePath: string, data: unknown, mode?: number): void {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const content = JSON.stringify(data, null, 2);
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', ...(mode ? { mode } : {}) });
  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    // Windows fallback when target is momentarily locked or cannot be overwritten directly.
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // Ignore and attempt rename again.
    }
    fs.renameSync(tmpPath, filePath);
  }
  if (mode) {
    try {
      fs.chmodSync(filePath, mode);
    } catch {
      // chmod is best-effort on Windows.
    }
  }
}

export function writeBufferAtomic(filePath: string, buffer: Buffer): void {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, buffer);
  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore
    }
    fs.renameSync(tmpPath, filePath);
  }
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function generateId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

export function extractNodeText(node?: TipTapNode | null): string {
  if (!node) return '';
  if (typeof node.text === 'string') return node.text;
  if (node.type === 'hardBreak') return '\n';
  if (
    node.type === 'mathInline' ||
    node.type === 'inlineMath' ||
    node.type === 'mathBlock' ||
    node.type === 'blockMath'
  ) {
    const latex = typeof node.attrs?.latex === 'string' ? node.attrs.latex : '';
    return latex ? `$${latex}$` : '';
  }
  if (!Array.isArray(node.content)) return '';
  return node.content.map(extractNodeText).join('');
}

export function extractDocumentPlainText(doc: DocumentJson): string {
  const blocks: string[] = [];
  const walkBlock = (node: TipTapNode): void => {
    if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'codeBlock') {
      blocks.push(extractNodeText(node));
      return;
    }
    if (node.type === 'mathBlock' || node.type === 'blockMath') {
      const latex = typeof node.attrs?.latex === 'string' ? node.attrs.latex : '';
      if (latex) blocks.push(`$$${latex}$$`);
      return;
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) {
        walkBlock(child);
      }
    }
  };
  walkBlock(doc);
  return blocks.join('\n').trim();
}

export function countDocumentWords(doc: DocumentJson): number {
  const text = extractDocumentPlainText(doc);
  if (!text) return 0;
  // Count CJK chars individually + Latin/number word tokens (standard Chinese academic word count).
  const cjkMatches = text.match(/[\u3400-\u9fff\uf900-\ufaff]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjk = text.replace(/[\u3400-\u9fff\uf900-\ufaff]/g, ' ');
  const wordMatches = nonCjk.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g);
  const wordCount = wordMatches ? wordMatches.length : 0;
  return cjkCount + wordCount;
}

export function extractOutline(doc: DocumentJson): OutlineItem[] {
  const outline: OutlineItem[] = [];
  const nodes = Array.isArray(doc.content) ? doc.content : [];
  let charPos = 0;

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    if (node.type === 'heading') {
      const rawLevel = Number(node.attrs?.level ?? 1);
      const level = Math.min(4, Math.max(1, rawLevel)) as 1 | 2 | 3 | 4;
      const text = extractNodeText(node).trim();
      if (text) {
        outline.push({
          id: `h_${i}_${charPos}`,
          level,
          text,
          charCount: 0,
          position: charPos,
        });
      }
    }
    charPos += extractNodeText(node).length + 1;
  }

  // Compute section char counts up to next heading of same or higher level.
  const blockTexts = nodes.map((n) => extractNodeText(n).replace(/\s+/g, '').length);
  const headingIndices: number[] = [];
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i]?.type === 'heading' && extractNodeText(nodes[i]).trim()) {
      headingIndices.push(i);
    }
  }
  headingIndices.forEach((nodeIdx, outIdx) => {
    const item = outline[outIdx];
    if (!item) return;
    let sum = 0;
    for (let j = nodeIdx + 1; j < nodes.length; j++) {
      const next = nodes[j]!;
      if (next.type === 'heading') {
        const nextLevel = Math.min(4, Math.max(1, Number(next.attrs?.level ?? 1)));
        if (nextLevel <= item.level) break;
      }
      sum += blockTexts[j] ?? 0;
    }
    item.charCount = sum;
  });

  return outline;
}

export function extractCitationNodes(doc: DocumentJson): CitationNodeAttrs[] {
  const citations: CitationNodeAttrs[] = [];
  const walk = (node?: TipTapNode | null): void => {
    if (!node) return;
    if (
      (node.type === 'citation' || node.type === 'citationNode') &&
      typeof node.attrs?.itemKey === 'string' &&
      node.attrs.itemKey.trim()
    ) {
      citations.push({
        itemKey: node.attrs.itemKey.trim(),
        ...(typeof node.attrs.evidenceId === 'string' ? { evidenceId: node.attrs.evidenceId } : {}),
        ...(typeof node.attrs.chunkId === 'string' ? { chunkId: node.attrs.chunkId } : {}),
        ...(typeof node.attrs.pageLabel === 'string' ? { pageLabel: node.attrs.pageLabel } : {}),
        ...(typeof node.attrs.excerpt === 'string' ? { excerpt: node.attrs.excerpt } : {}),
        ...(typeof node.attrs.unverified === 'boolean' ? { unverified: node.attrs.unverified } : {}),
      });
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) walk(child);
    }
  };
  walk(doc);
  return citations;
}

export function buildDefaultChinesePaperDoc(title = '数字经济背景下绿色创新机制研究'): DocumentJson {
  return {
    type: 'doc',
    content: [
      {
        type: 'heading',
        attrs: { level: 1, textAlign: 'center' },
        content: [{ type: 'text', text: title }],
      },
      {
        type: 'paragraph',
        attrs: { textAlign: 'center' },
        content: [
          {
            type: 'text',
            marks: [{ type: 'textStyle', attrs: { fontFamily: 'FangSong' } }],
            text: '摘要：请在右侧「文献库藏」中勾选 Zotero 参考文献，或在「文风模拟」中加载目标期刊文风基因卡。选中任意文本即可浮出优化条，在光标处右键可唤起极简悬浮对话框。',
          },
        ],
      },
      {
        type: 'heading',
        attrs: { level: 2, textAlign: 'left' },
        content: [{ type: 'text', text: '一、引言' }],
      },
      {
        type: 'paragraph',
        attrs: { textAlign: 'justify', indent: true },
        content: [
          {
            type: 'text',
            text: '随着数字技术与实体经济的深度融合，企业绿色创新正经历由要素驱动向知识与数据双轮驱动的结构性跃迁。在此背景下，厘清数字基础设施建设、要素配置效率与绿色技术产出之间的内在传导机制，已成为当前学术研究亟待回应的重要议题。',
          },
        ],
      },
      {
        type: 'heading',
        attrs: { level: 2, textAlign: 'left' },
        content: [{ type: 'text', text: '二、文献综述与理论基础' }],
      },
      {
        type: 'paragraph',
        attrs: { textAlign: 'justify', indent: true },
        content: [
          {
            type: 'text',
            text: '本节建议在右侧「文献库藏」勾选核心文献后，通过选中段落「文献支撑改写」或右键悬浮框「文献库藏」模式生成带可溯源角标的综述段落，确保每一项学术判断均锚定本地 Zotero 原文证据。',
          },
        ],
      },
      {
        type: 'heading',
        attrs: { level: 2, textAlign: 'left' },
        content: [{ type: 'text', text: '三、研究设计与模型设定' }],
      },
      {
        type: 'paragraph',
        attrs: { textAlign: 'justify', indent: true },
        content: [
          {
            type: 'text',
            text: '为识别核心解释变量对被解释变量的净效应，本文构建如下双向固定效应基准回归模型：',
          },
        ],
      },
      {
        type: 'mathBlock',
        attrs: {
          latex: 'Green_{it} = \\alpha_0 + \\beta_1 Digital_{it} + \\gamma X_{it} + \\mu_i + \\lambda_t + \\varepsilon_{it}',
        },
      },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableHeader',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: '变量名称' }] }],
              },
              {
                type: 'tableHeader',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: '符号' }] }],
              },
              {
                type: 'tableHeader',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: '测度口径说明' }] }],
              },
            ],
          },
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: '绿色创新水平' }] }],
              },
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Green' }] }],
              },
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: '绿色专利申请数量加一取自然对数' }] }],
              },
            ],
          },
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: '数字化转型指数' }] }],
              },
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Digital' }] }],
              },
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: '基于文本挖掘构建的年度综合指标' }] }],
              },
            ],
          },
        ],
      },
      {
        type: 'heading',
        attrs: { level: 2, textAlign: 'left' },
        content: [{ type: 'text', text: '四、结语与展望' }],
      },
      {
        type: 'paragraph',
        attrs: { textAlign: 'justify', indent: true },
        content: [
          {
            type: 'text',
            text: '完成正文写作后，可点击顶栏「导出 .docx」生成符合 A4 版式、宋体小四首行缩进、黑体标题、原生可编辑 Word 公式及 GB/T 7714-2015 自动参考文献表的规范稿件。',
          },
        ],
      },
    ],
  };
}

export function buildBlankPaperDoc(title = '未命名论文'): DocumentJson {
  return {
    type: 'doc',
    content: [
      {
        type: 'heading',
        attrs: { level: 1, textAlign: 'center' },
        content: [{ type: 'text', text: title }],
      },
      {
        type: 'paragraph',
        attrs: { textAlign: 'justify', indent: true },
        content: [],
      },
    ],
  };
}

export class ProjectStore {
  readonly dataDir: string;
  readonly settingsPath: string;
  readonly projectsDir: string;
  readonly globalStylesDir: string;
  readonly uploadsDir: string;
  readonly tmpDir: string;

  private lastAutoSnapshotAt = new Map<string, number>();

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.settingsPath = path.join(this.dataDir, 'settings.json');
    this.projectsDir = path.join(this.dataDir, 'projects');
    this.globalStylesDir = path.join(this.dataDir, 'global_styles');
    this.uploadsDir = path.join(this.dataDir, 'uploads');
    this.tmpDir = path.join(this.dataDir, 'tmp');
    ensureDir(this.dataDir);
    ensureDir(this.projectsDir);
    ensureDir(this.globalStylesDir);
    ensureDir(this.uploadsDir);
    ensureDir(this.tmpDir);
  }

  getSettings(): GlobalSettings {
    const defaults: GlobalSettings = {
      lastProjectId: null,
      styleAnalysisConversationId: null,
      styleTurnsSinceLastCompact: 0,
      styleLastCompactedAt: null,
      zoteroDataDirOverride: null,
      customModels: [],
      defaultTheme: { ...DEFAULT_THEME_CONFIG },
    };
    const loaded = readJsonSafe<Partial<GlobalSettings>>(this.settingsPath, {});
    return {
      ...defaults,
      ...loaded,
      customModels: Array.isArray(loaded.customModels) ? loaded.customModels : [],
      defaultTheme: {
        ...DEFAULT_THEME_CONFIG,
        ...(loaded.defaultTheme ?? {}),
      },
    };
  }

  updateSettings(patch: Partial<GlobalSettings>): GlobalSettings {
    const current = this.getSettings();
    const next: GlobalSettings = {
      ...current,
      ...patch,
      customModels: patch.customModels ?? current.customModels,
      defaultTheme: patch.defaultTheme
        ? { ...current.defaultTheme, ...patch.defaultTheme }
        : current.defaultTheme,
    };
    writeJsonAtomic(this.settingsPath, next);
    return next;
  }

  projectDir(projectId: string): string {
    return path.join(this.projectsDir, sanitizeId(projectId));
  }

  projectMetaPath(projectId: string): string {
    return path.join(this.projectDir(projectId), 'project.json');
  }

  projectDocPath(projectId: string): string {
    return path.join(this.projectDir(projectId), 'document.json');
  }

  projectSnapshotsDir(projectId: string): string {
    return path.join(this.projectDir(projectId), 'snapshots');
  }

  projectChatViewPath(projectId: string): string {
    return path.join(this.projectDir(projectId), 'chat_view.json');
  }

  projectStylesDir(projectId: string): string {
    return path.join(this.projectDir(projectId), 'styles');
  }

  projectExportsDir(projectId: string): string {
    return path.join(this.projectDir(projectId), 'exports');
  }

  ensureActiveProject(): ProjectMeta {
    const projects = this.listProjects();
    const settings = this.getSettings();
    if (projects.length > 0) {
      const matched = projects.find((p) => p.id === settings.lastProjectId);
      if (matched) return matched;
      this.updateSettings({ lastProjectId: projects[0]!.id });
      return projects[0]!;
    }
    const created = this.createProject({
      name: '示例论文 · 绿色创新研究',
      template: 'chinese-paper',
      citationStyle: 'sequential',
    });
    return created;
  }

  listProjects(): ProjectMeta[] {
    if (!fs.existsSync(this.projectsDir)) return [];
    const entries = fs.readdirSync(this.projectsDir, { withFileTypes: true });
    const projects: ProjectMeta[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const metaPath = path.join(this.projectsDir, entry.name, 'project.json');
      if (!fs.existsSync(metaPath)) continue;
      const meta = readJsonSafe<ProjectMeta | null>(metaPath, null);
      if (meta && meta.id) {
        projects.push(meta);
      }
    }
    projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return projects;
  }

  getProject(projectId: string): ProjectMeta | null {
    const metaPath = this.projectMetaPath(projectId);
    if (!fs.existsSync(metaPath)) return null;
    return readJsonSafe<ProjectMeta | null>(metaPath, null);
  }

  createProject(args: ProjectCreateArgs): ProjectMeta {
    const id = generateId('proj');
    const now = new Date().toISOString();
    const settings = this.getSettings();
    const name = args.name.trim() || '未命名论文';
    const content =
      args.template === 'blank' ? buildBlankPaperDoc(name) : buildDefaultChinesePaperDoc(name);
    const wordCount = countDocumentWords(content);

    const meta: ProjectMeta = {
      id,
      name,
      createdAt: now,
      updatedAt: now,
      wordCount,
      conversationId: null,
      selectedModel: args.selectedModel?.trim() || DEFAULT_MODEL_ID,
      citationStyle: args.citationStyle ?? 'sequential',
      turnsSinceLastCompact: 0,
      lastCompactedAt: null,
      activeStyleId: null,
      styleEnabled: false,
      styleStrength: 'standard',
      selectedZoteroItemKeys: [],
      selectedZoteroCollectionKeys: [],
      theme: { ...settings.defaultTheme },
      zoom: 100,
    };

    const dir = this.projectDir(id);
    ensureDir(dir);
    ensureDir(this.projectSnapshotsDir(id));
    ensureDir(this.projectStylesDir(id));
    ensureDir(this.projectExportsDir(id));

    writeJsonAtomic(this.projectMetaPath(id), meta);
    const docState: DocumentState = {
      projectId: id,
      content,
      updatedAt: now,
      wordCount,
      version: 1,
      outline: extractOutline(content),
    };
    writeJsonAtomic(this.projectDocPath(id), docState);
    writeJsonAtomic(this.projectChatViewPath(id), []);
    this.updateSettings({ lastProjectId: id });
    return meta;
  }

  updateProject(
    projectId: string,
    patch: ProjectUpdateArgs['patch'] &
      Partial<
        Pick<
          ProjectMeta,
          'conversationId' | 'turnsSinceLastCompact' | 'lastCompactedAt' | 'wordCount'
        >
      >
  ): ProjectMeta {
    const current = this.getProject(projectId);
    if (!current) {
      throw new Error(`未找到论文项目：${projectId}`);
    }
    const next: ProjectMeta = {
      ...current,
      ...patch,
      name: patch.name !== undefined ? patch.name.trim() || current.name : current.name,
      theme: patch.theme ? { ...current.theme, ...patch.theme } : current.theme,
      updatedAt: new Date().toISOString(),
    };
    writeJsonAtomic(this.projectMetaPath(projectId), next);
    return next;
  }

  deleteProject(projectId: string): { deleted: boolean; nextProjectId: string | null } {
    const dir = this.projectDir(projectId);
    if (!fs.existsSync(dir)) {
      return { deleted: false, nextProjectId: this.getSettings().lastProjectId };
    }
    fs.rmSync(dir, { recursive: true, force: true });
    this.lastAutoSnapshotAt.delete(projectId);
    const remaining = this.listProjects();
    const settings = this.getSettings();
    let nextProjectId = settings.lastProjectId;
    if (nextProjectId === projectId) {
      nextProjectId = remaining[0]?.id ?? null;
      this.updateSettings({ lastProjectId: nextProjectId });
    }
    return { deleted: true, nextProjectId };
  }

  switchProject(projectId: string): ProjectMeta {
    const project = this.getProject(projectId);
    if (!project) {
      throw new Error(`未找到论文项目：${projectId}`);
    }
    this.updateSettings({ lastProjectId: projectId });
    return project;
  }

  loadDocument(projectId: string): DocumentState {
    const project = this.getProject(projectId);
    if (!project) {
      throw new Error(`未找到论文项目：${projectId}`);
    }
    const docPath = this.projectDocPath(projectId);
    const fallback: DocumentState = {
      projectId,
      content: buildBlankPaperDoc(project.name),
      updatedAt: new Date().toISOString(),
      wordCount: 0,
      version: 1,
      outline: [],
    };
    const loaded = readJsonSafe<DocumentState>(docPath, fallback);
    const content = loaded.content ?? fallback.content;
    return {
      projectId,
      content,
      updatedAt: loaded.updatedAt ?? fallback.updatedAt,
      wordCount: countDocumentWords(content),
      version: typeof loaded.version === 'number' ? loaded.version : 1,
      outline: extractOutline(content),
    };
  }

  saveDocument(args: {
    projectId: string;
    content: DocumentJson;
    version?: number;
    createSnapshot?: boolean;
    snapshotReason?: string;
  }): {
    projectId: string;
    updatedAt: string;
    wordCount: number;
    version: number;
    snapshotId?: string;
  } {
    const project = this.getProject(args.projectId);
    if (!project) {
      throw new Error(`未找到论文项目：${args.projectId}`);
    }
    const prev = this.loadDocument(args.projectId);
    const now = new Date().toISOString();
    const wordCount = countDocumentWords(args.content);
    const nextVersion = Math.max(prev.version, args.version ?? prev.version) + 1;

    const docState: DocumentState = {
      projectId: args.projectId,
      content: args.content,
      updatedAt: now,
      wordCount,
      version: nextVersion,
      outline: extractOutline(args.content),
    };

    writeJsonAtomic(this.projectDocPath(args.projectId), docState);
    this.updateProject(args.projectId, { wordCount });

    let snapshotId: string | undefined;
    const nowMs = Date.now();
    const lastSnap = this.lastAutoSnapshotAt.get(args.projectId) ?? 0;
    const shouldAutoSnap = nowMs - lastSnap >= AUTO_SNAPSHOT_INTERVAL_MS && prev.wordCount > 0;
    if (args.createSnapshot || shouldAutoSnap) {
      snapshotId = this.createSnapshot(
        args.projectId,
        args.createSnapshot ? args.content : prev.content,
        args.snapshotReason ?? (args.createSnapshot ? '手动快照' : '自动保存快照')
      );
      this.lastAutoSnapshotAt.set(args.projectId, nowMs);
    }

    return {
      projectId: args.projectId,
      updatedAt: now,
      wordCount,
      version: nextVersion,
      ...(snapshotId ? { snapshotId } : {}),
    };
  }

  createSnapshot(projectId: string, content: DocumentJson, reason?: string): string {
    const snapDir = this.projectSnapshotsDir(projectId);
    ensureDir(snapDir);
    const id = generateId('snap');
    const createdAt = new Date().toISOString();
    const wordCount = countDocumentWords(content);
    writeJsonAtomic(path.join(snapDir, `${id}.json`), {
      id,
      createdAt,
      wordCount,
      reason: reason ?? '自动快照',
      content,
    });
    this.pruneSnapshots(projectId);
    return id;
  }

  private pruneSnapshots(projectId: string): void {
    const snapDir = this.projectSnapshotsDir(projectId);
    if (!fs.existsSync(snapDir)) return;
    const files = fs
      .readdirSync(snapDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        const full = path.join(snapDir, f);
        const stat = fs.statSync(full);
        return { full, mtimeMs: stat.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (let i = MAX_SNAPSHOTS; i < files.length; i++) {
      try {
        fs.unlinkSync(files[i]!.full);
      } catch {
        // ignore
      }
    }
  }

  listSnapshots(projectId: string): ProjectSnapshotMeta[] {
    const snapDir = this.projectSnapshotsDir(projectId);
    if (!fs.existsSync(snapDir)) return [];
    const entries = fs.readdirSync(snapDir).filter((f) => f.endsWith('.json'));
    const metas: ProjectSnapshotMeta[] = [];
    for (const file of entries) {
      const data = readJsonSafe<{
        id?: string;
        createdAt?: string;
        wordCount?: number;
        reason?: string;
      } | null>(path.join(snapDir, file), null);
      if (data?.id && data.createdAt) {
        metas.push({
          id: data.id,
          createdAt: data.createdAt,
          wordCount: data.wordCount ?? 0,
          ...(data.reason ? { reason: data.reason } : {}),
        });
      }
    }
    metas.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return metas;
  }

  restoreSnapshot(projectId: string, snapshotId: string): DocumentState {
    const safeId = sanitizeId(snapshotId);
    const snapPath = path.join(this.projectSnapshotsDir(projectId), `${safeId}.json`);
    if (!fs.existsSync(snapPath)) {
      throw new Error(`未找到历史快照：${snapshotId}`);
    }
    const snap = readJsonSafe<{ content: DocumentJson } | null>(snapPath, null);
    if (!snap?.content) {
      throw new Error(`快照内容已损坏：${snapshotId}`);
    }
    // Backup current state before restoring.
    const current = this.loadDocument(projectId);
    this.createSnapshot(projectId, current.content, '恢复前自动备份');
    this.saveDocument({
      projectId,
      content: snap.content,
      createSnapshot: false,
    });
    return this.loadDocument(projectId);
  }

  loadChatView(projectId: string): ChatViewEntry[] {
    const raw = readJsonSafe<unknown>(this.projectChatViewPath(projectId), []);
    return Array.isArray(raw) ? (raw as ChatViewEntry[]) : [];
  }

  saveChatView(projectId: string, entries: ChatViewEntry[]): ChatViewEntry[] {
    const trimmed = entries.slice(-60);
    writeJsonAtomic(this.projectChatViewPath(projectId), trimmed);
    return trimmed;
  }

  /* ------------------------------------------------------------------------ */
  /* Style DNA Cards                                                          */
  /* ------------------------------------------------------------------------ */

  listStyles(projectId?: string): { globalStyles: StyleDNA[]; projectStyles: StyleDNA[] } {
    const readDirStyles = (dir: string): StyleDNA[] => {
      if (!fs.existsSync(dir)) return [];
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
      const styles: StyleDNA[] = [];
      for (const f of files) {
        const s = readJsonSafe<StyleDNA | null>(path.join(dir, f), null);
        if (s && s.id && s.name) styles.push(s);
      }
      styles.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return styles;
    };

    const globalStyles = readDirStyles(this.globalStylesDir);
    const projectStyles = projectId ? readDirStyles(this.projectStylesDir(projectId)) : [];
    return { globalStyles, projectStyles };
  }

  getStyleById(styleId: string, projectId?: string): StyleDNA | null {
    const safeId = sanitizeId(styleId);
    if (projectId) {
      const pPath = path.join(this.projectStylesDir(projectId), `${safeId}.json`);
      if (fs.existsSync(pPath)) {
        return readJsonSafe<StyleDNA | null>(pPath, null);
      }
    }
    const gPath = path.join(this.globalStylesDir, `${safeId}.json`);
    if (fs.existsSync(gPath)) {
      return readJsonSafe<StyleDNA | null>(gPath, null);
    }
    return null;
  }

  saveStyle(style: StyleDNA): StyleDNA {
    const now = new Date().toISOString();
    const id = style.id ? sanitizeId(style.id) : generateId('style');
    const dir =
      style.scope === 'project' && style.projectId
        ? this.projectStylesDir(style.projectId)
        : this.globalStylesDir;
    ensureDir(dir);
    const saved: StyleDNA = {
      ...style,
      id,
      createdAt: style.createdAt || now,
      updatedAt: now,
    };
    writeJsonAtomic(path.join(dir, `${id}.json`), saved);
    return saved;
  }

  deleteStyle(styleId: string, scope: 'global' | 'project', projectId?: string): boolean {
    const safeId = sanitizeId(styleId);
    const dir =
      scope === 'project' && projectId
        ? this.projectStylesDir(projectId)
        : this.globalStylesDir;
    const target = path.join(dir, `${safeId}.json`);
    if (!fs.existsSync(target)) return false;
    fs.unlinkSync(target);
    return true;
  }

  /* ------------------------------------------------------------------------ */
  /* Chunked Base64 Upload Persistence                                        */
  /* ------------------------------------------------------------------------ */

  storeUploadChunk(args: {
    uploadId: string;
    fileName: string;
    chunkIndex: number;
    totalChunks: number;
    base64Data: string;
    destDir: string;
  }): { completed: boolean; filePath?: string; fileName: string } {
    const safeUploadId = sanitizeId(args.uploadId);
    const safeName = sanitizeFileName(args.fileName);
    const chunkDir = path.join(this.uploadsDir, safeUploadId);
    ensureDir(chunkDir);
    const chunkBuf = Buffer.from(args.base64Data, 'base64');
    fs.writeFileSync(path.join(chunkDir, `part_${args.chunkIndex}`), chunkBuf);

    const expected = Math.max(1, Math.floor(args.totalChunks));
    let allPresent = true;
    for (let i = 0; i < expected; i++) {
      if (!fs.existsSync(path.join(chunkDir, `part_${i}`))) {
        allPresent = false;
        break;
      }
    }

    if (!allPresent) {
      return { completed: false, fileName: safeName };
    }

    const buffers: Buffer[] = [];
    for (let i = 0; i < expected; i++) {
      buffers.push(fs.readFileSync(path.join(chunkDir, `part_${i}`)));
    }
    const combined = Buffer.concat(buffers);
    ensureDir(args.destDir);
    const outPath = path.join(args.destDir, `${safeUploadId}_${safeName}`);
    writeBufferAtomic(outPath, combined);
    fs.rmSync(chunkDir, { recursive: true, force: true });
    return { completed: true, filePath: outPath, fileName: safeName };
  }

  styleSamplesDir(scope: 'global' | 'project', projectId?: string): string {
    const dir =
      scope === 'project' && projectId
        ? path.join(this.projectStylesDir(projectId), 'samples')
        : path.join(this.globalStylesDir, 'samples');
    ensureDir(dir);
    return dir;
  }

  /** Helper returning the StyleUploadChunkResult shape base fields. */
  makeUploadChunkPath(args: StyleUploadChunkArgs): {
    completed: boolean;
    filePath?: string;
    fileName: string;
  } {
    return this.storeUploadChunk({
      uploadId: args.uploadId,
      fileName: args.fileName,
      chunkIndex: args.chunkIndex,
      totalChunks: args.totalChunks,
      base64Data: args.base64Data,
      destDir: this.styleSamplesDir(args.scope, args.projectId),
    });
  }

  resolveCitationStyleForProject(projectId: string, override?: CitationStyle): CitationStyle {
    if (override) return override;
    return this.getProject(projectId)?.citationStyle ?? 'sequential';
  }
}

export type { StyleUploadChunkResult };
