import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import {
  MCP_TOOL_NAMES,
  type AiJobRequest,
  type AiJobStatus,
  type ChatViewEntry,
  type CitationResolveArgs,
  type CitationResolveResult,
  type DocLoadResult,
  type DocSaveArgs,
  type DocSaveResult,
  type DocxExportArgs,
  type DocxExportResult,
  type DocxImportArgs,
  type DocxImportChunkArgs,
  type DocxImportResult,
  type GlobalSettings,
  type OpenWorkbenchResult,
  type OsPickPathArgs,
  type OsPickPathResult,
  type OsRevealPathArgs,
  type OsRevealPathResult,
  type ProjectCreateArgs,
  type ProjectMeta,
  type ProjectSwitchResult,
  type ProjectUpdateArgs,
  type SidecarHealthCheckResult,
  type StyleDNA,
  type StyleExtractJobStatus,
  type StyleExtractStartArgs,
  type StyleExtractStartResult,
  type StyleListResult,
  type StyleUploadChunkArgs,
  type StyleUploadChunkResult,
  type ZoteroItemDetailResult,
  type ZoteroItemsListArgs,
  type ZoteroItemsListResult,
  type ZoteroSearchArgs,
  type ZoteroSearchResult,
  type ZoteroStatus,
  type ZoteroTreeResult,
} from '../../shared/types';
import { countAcademicWords, extractOutline, extractPlainText } from './doc-helpers';
import { mockStore } from './mock-adapter';

export interface HostThemeInfo {
  theme: 'light' | 'dark';
}

const MAX_CONCURRENT_CALLS = 3;

export function isStandalonePreview(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  if (params.get('preview') === '1') return true;
  try {
    return window.parent === window;
  } catch {
    return false;
  }
}

class WorkbenchMcpClient {
  private app: App | null = null;
  private previewMode = false;
  private connected = false;
  private inflight = 0;
  private queue: Array<() => void> = [];
  private hostThemeListeners = new Set<(info: HostThemeInfo) => void>();
  private initialResultListeners = new Set<(res: OpenWorkbenchResult) => void>();
  private lastInitialResult: OpenWorkbenchResult | null = null;
  private currentHostTheme: 'light' | 'dark' = 'light';

  isPreview(): boolean {
    return this.previewMode;
  }

  getHostTheme(): 'light' | 'dark' {
    return this.currentHostTheme;
  }

  onHostThemeChange(fn: (info: HostThemeInfo) => void): () => void {
    this.hostThemeListeners.add(fn);
    return () => this.hostThemeListeners.delete(fn);
  }

  onInitialToolResult(fn: (res: OpenWorkbenchResult) => void): () => void {
    this.initialResultListeners.add(fn);
    if (this.lastInitialResult) fn(this.lastInitialResult);
    return () => this.initialResultListeners.delete(fn);
  }

  private emitHostTheme(theme: 'light' | 'dark') {
    this.currentHostTheme = theme;
    this.hostThemeListeners.forEach((fn) => fn({ theme }));
  }

  async connect(): Promise<OpenWorkbenchResult> {
    if (this.connected && this.lastInitialResult) {
      return this.lastInitialResult;
    }

    this.previewMode = isStandalonePreview();
    if (this.previewMode) {
      this.connected = true;
      const params = new URLSearchParams(window.location.search);
      const forcedHostTheme = params.get('hostTheme');
      const prefersDark =
        window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      const resolvedHostTheme =
        forcedHostTheme === 'dark'
          ? 'dark'
          : forcedHostTheme === 'light'
            ? 'light'
            : prefersDark
              ? 'dark'
              : 'light';
      this.emitHostTheme(resolvedHostTheme);
      const res = mockStore.getOpenResult();
      if (params.get('theme') === 'host' || forcedHostTheme === 'dark') {
        res.activeProject = {
          ...res.activeProject,
          theme: {
            mode: 'host',
            paperTint: params.get('paper') === 'white' ? 'white' : params.get('paper') === 'warm' ? 'warm' : 'dark',
          },
        };
      }
      this.lastInitialResult = res;
      return res;
    }

    const app = new App({ name: '论文工作台', version: '1.0.0' }, {});
    this.app = app;

    // Register handlers BEFORE connect() so no initial notification is missed.
    app.ontoolresult = (result) => {
      let data = result?.structuredContent as unknown as OpenWorkbenchResult | undefined;
      if (!data?.activeProject) {
        const text = result?.content
          ?.map((c) => ('text' in c && typeof c.text === 'string' ? c.text : ''))
          .find(Boolean);
        if (text) {
          try {
            const parsed = JSON.parse(text) as OpenWorkbenchResult;
            if (parsed && parsed.activeProject) data = parsed;
          } catch {
            // Non-JSON summary text; fall through to open_paper_workbench call
          }
        }
      }
      if (data && data.activeProject) {
        this.lastInitialResult = data;
        this.initialResultListeners.forEach((fn) => fn(data));
      }
    };

    app.onhostcontextchanged = (ctx) => {
      if (ctx.theme) {
        applyDocumentTheme(ctx.theme);
        this.emitHostTheme(ctx.theme === 'dark' ? 'dark' : 'light');
      }
      if (ctx.styles?.variables) {
        applyHostStyleVariables(ctx.styles.variables);
      }
    };

    await app.connect();
    this.connected = true;

    const ctx = app.getHostContext();
    if (ctx?.theme) {
      applyDocumentTheme(ctx.theme);
      this.emitHostTheme(ctx.theme === 'dark' ? 'dark' : 'light');
    }
    if (ctx?.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }

    // Give host a brief moment to push ontoolresult; otherwise invoke open_paper_workbench directly.
    if (!this.lastInitialResult) {
      await new Promise((r) => window.setTimeout(r, 120));
    }
    if (!this.lastInitialResult) {
      this.lastInitialResult = await this.call<OpenWorkbenchResult>(
        MCP_TOOL_NAMES.openPaperWorkbench,
        {}
      );
    }
    return this.lastInitialResult;
  }

  /**
   * Concurrency-limited MCP tool caller (max 3 simultaneous requests,
   * safely below Antigravity's per-view cap of 4).
   */
  private async call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    if (this.previewMode || !this.app) {
      return this.handleMockCall<T>(name, args);
    }

    await this.acquireSlot();
    try {
      const result = await this.app.callServerTool({ name, arguments: args });
      if (result.isError) {
        const msg =
          result.content
            ?.map((c) => ('text' in c && typeof c.text === 'string' ? c.text : ''))
            .filter(Boolean)
            .join('\n') || `工具 ${name} 调用失败`;
        throw new Error(msg);
      }
      if (result.structuredContent !== undefined) {
        return result.structuredContent as unknown as T;
      }
      const text = result.content
        ?.map((c) => ('text' in c && typeof c.text === 'string' ? c.text : ''))
        .find(Boolean);
      if (text) {
        try {
          return JSON.parse(text) as T;
        } catch {
          return text as unknown as T;
        }
      }
      return undefined as T;
    } finally {
      this.releaseSlot();
    }
  }

  private acquireSlot(): Promise<void> {
    if (this.inflight < MAX_CONCURRENT_CALLS) {
      this.inflight += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.queue.push(() => {
        this.inflight += 1;
        resolve();
      });
    });
  }

  private releaseSlot() {
    this.inflight = Math.max(0, this.inflight - 1);
    const next = this.queue.shift();
    if (next) next();
  }

  private async handleMockCall<T>(name: string, args: Record<string, unknown>): Promise<T> {
    // Keep mock latency super crisp for responsive interactive QA
    await new Promise((r) => window.setTimeout(r, 30));

    switch (name) {
      case MCP_TOOL_NAMES.openPaperWorkbench:
        return mockStore.getOpenResult() as T;
      case MCP_TOOL_NAMES.projectList:
        return {
          projects: mockStore.projects,
          lastProjectId: mockStore.settings.lastProjectId,
        } as T;
      case MCP_TOOL_NAMES.projectCreate: {
        const a = args as unknown as ProjectCreateArgs;
        const id = `proj-${Date.now()}`;
        const proj: ProjectMeta = {
          id,
          name: a.name || '未命名论文',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          wordCount: 0,
          conversationId: null,
          selectedModel: a.selectedModel || mockStore.projects[0]!.selectedModel,
          citationStyle: a.citationStyle || 'sequential',
          turnsSinceLastCompact: 0,
          lastCompactedAt: null,
          activeStyleId: mockStore.styles[0]?.id ?? null,
          styleEnabled: true,
          styleStrength: 'standard',
          selectedZoteroItemKeys: mockStore.projects[0]?.selectedZoteroItemKeys ?? [],
          selectedZoteroCollectionKeys: [],
          theme: { ...mockStore.settings.defaultTheme },
          zoom: 100,
        };
        mockStore.projects.unshift(proj);
        mockStore.docs[id] = {
          projectId: id,
          content: {
            type: 'doc',
            content: [
              { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: proj.name }] },
              { type: 'paragraph', attrs: { indent: true }, content: [] },
            ],
          },
          updatedAt: proj.updatedAt,
          wordCount: 0,
          version: 1,
        };
        mockStore.chatViews[id] = [];
        return { project: proj } as T;
      }
      case MCP_TOOL_NAMES.projectUpdate: {
        const a = args as unknown as ProjectUpdateArgs;
        const idx = mockStore.projects.findIndex((p) => p.id === a.projectId);
        if (idx >= 0) {
          mockStore.projects[idx] = {
            ...mockStore.projects[idx]!,
            ...a.patch,
            updatedAt: new Date().toISOString(),
          };
          return { project: mockStore.projects[idx] } as T;
        }
        throw new Error('项目不存在');
      }
      case MCP_TOOL_NAMES.projectDelete: {
        const projectId = String(args.projectId);
        mockStore.projects = mockStore.projects.filter((p) => p.id !== projectId);
        delete mockStore.docs[projectId];
        return {
          deleted: true,
          nextProjectId: mockStore.projects[0]?.id ?? null,
          projects: mockStore.projects,
        } as T;
      }
      case MCP_TOOL_NAMES.projectSwitch: {
        const projectId = String(args.projectId);
        const proj = mockStore.projects.find((p) => p.id === projectId);
        if (!proj) throw new Error('项目不存在');
        mockStore.settings.lastProjectId = projectId;
        return {
          project: proj,
          compactTriggered: proj.turnsSinceLastCompact > 0,
          compactJobId: proj.turnsSinceLastCompact > 0 ? 'mock-compact' : null,
          documentWordCount: proj.wordCount,
        } as T;
      }
      case MCP_TOOL_NAMES.settingsGet:
        return {
          settings: mockStore.settings,
          modelCatalog: [...mockStore.getOpenResult().modelCatalog],
        } as T;
      case MCP_TOOL_NAMES.settingsUpdate: {
        const patch = ((args as { patch?: Partial<GlobalSettings> }).patch ?? args) as Partial<GlobalSettings>;
        mockStore.settings = { ...mockStore.settings, ...patch };
        return {
          settings: mockStore.settings,
          modelCatalog: [...mockStore.getOpenResult().modelCatalog],
        } as T;
      }
      case MCP_TOOL_NAMES.docLoad: {
        const projectId = String(args.projectId);
        const doc = mockStore.docs[projectId] ?? mockStore.docs['proj-main']!;
        return {
          document: { ...doc, outline: extractOutline(doc.content) },
          snapshots: [],
        } as T;
      }
      case MCP_TOOL_NAMES.docSave: {
        const a = args as unknown as DocSaveArgs;
        const wc = countAcademicWords(extractPlainText(a.content));
        const prev = mockStore.docs[a.projectId];
        const nextVer = (prev?.version ?? 0) + 1;
        const now = new Date().toISOString();
        mockStore.docs[a.projectId] = {
          projectId: a.projectId,
          content: a.content,
          updatedAt: now,
          wordCount: wc,
          version: nextVer,
        };
        const p = mockStore.projects.find((x) => x.id === a.projectId);
        if (p) {
          p.wordCount = wc;
          p.updatedAt = now;
        }
        return {
          projectId: a.projectId,
          updatedAt: now,
          wordCount: wc,
          version: nextVer,
        } as T;
      }
      case MCP_TOOL_NAMES.chatViewLoad:
        return { entries: mockStore.chatViews[String(args.projectId)] ?? [] } as T;
      case MCP_TOOL_NAMES.chatViewSave: {
        const entries = (args.entries as ChatViewEntry[]) ?? [];
        mockStore.chatViews[String(args.projectId)] = entries;
        return { entries } as T;
      }
      case MCP_TOOL_NAMES.citationResolve: {
        const a = args as unknown as CitationResolveArgs;
        const map = mockStore.getItemsMap();
        const items = a.itemKeys.map((k) => map[k]).filter(Boolean);
        const evidence: Record<string, ReturnType<typeof mockStore.getEvidence>> = {};
        a.itemKeys.forEach((k) => {
          evidence[k] = mockStore.getEvidence(k);
        });
        return {
          items,
          evidence,
          missingItemKeys: a.itemKeys.filter((k) => !map[k]),
        } as T;
      }
      case MCP_TOOL_NAMES.zoteroStatus:
        return mockStore.getZoteroStatus() as T;
      case MCP_TOOL_NAMES.zoteroSync:
        return mockStore.getZoteroStatus() as T;
      case MCP_TOOL_NAMES.zoteroTree:
        return {
          status: mockStore.getZoteroStatus(),
          collections: mockStore.getCollections(),
          unfiledItemKeys: [],
        } as T;
      case MCP_TOOL_NAMES.zoteroItemsList: {
        const a = args as unknown as ZoteroItemsListArgs;
        const items = mockStore.getItems(a.query, a.collectionKey);
        return { items, total: items.length, offset: 0, limit: a.limit ?? 200 } as T;
      }
      case MCP_TOOL_NAMES.zoteroItemDetail: {
        const key = String(args.itemKey);
        const map = mockStore.getItemsMap();
        return { item: map[key] ?? null, chunks: mockStore.getEvidence(key) } as T;
      }
      case MCP_TOOL_NAMES.zoteroSetDir: {
        mockStore.settings.zoteroDataDirOverride = (args.dataDir as string | null) ?? null;
        return mockStore.getZoteroStatus() as T;
      }
      case MCP_TOOL_NAMES.styleList: {
        const pid = String(args.projectId || '');
        return {
          globalStyles: mockStore.styles.filter((s) => s.scope === 'global'),
          projectStyles: mockStore.styles.filter((s) => s.scope === 'project' && (!pid || s.projectId === pid)),
        } as T;
      }
      case MCP_TOOL_NAMES.styleSave: {
        const style = args.style as StyleDNA;
        const idx = mockStore.styles.findIndex((s) => s.id === style.id);
        if (idx >= 0) mockStore.styles[idx] = style;
        else mockStore.styles.unshift(style);
        return { style } as T;
      }
      case MCP_TOOL_NAMES.styleDelete: {
        const sid = String(args.styleId);
        mockStore.styles = mockStore.styles.filter((s) => s.id !== sid);
        return { deleted: true } as T;
      }
      case MCP_TOOL_NAMES.styleUploadChunk: {
        const a = args as unknown as StyleUploadChunkArgs;
        return {
          uploadId: a.uploadId,
          completed: a.chunkIndex + 1 >= a.totalChunks,
          filePath: `uploads/${a.fileName}`,
          fileName: a.fileName,
          charCount: 6240,
        } as T;
      }
      case MCP_TOOL_NAMES.styleExtractStart: {
        const a = args as unknown as StyleExtractStartArgs;
        const jobId = `mock-style-${Date.now()}`;
        const base = mockStore.styles[0]!;
        const created: StyleDNA = {
          ...base,
          id: `style-${Date.now()}`,
          name: a.name || '新提炼文风卡',
          scope: a.scope,
          projectId: a.projectId,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        mockStore.styleJobs.set(jobId, {
          finishAt: Date.now() + 1350,
          final: {
            jobId,
            status: 'done',
            elapsedMs: 1350,
            style: created,
            modelUsed: a.model || 'gemini-4-neon-xhigh',
          },
        });
        return { jobId, stats: created.stats, sampleCount: 2 } as T;
      }
      case MCP_TOOL_NAMES.styleExtractPoll: {
        const jobId = String(args.jobId);
        const rec = mockStore.styleJobs.get(jobId);
        if (!rec) return { jobId, status: 'error', elapsedMs: 0, error: '任务不存在' } as T;
        if (Date.now() >= rec.finishAt) {
          if (rec.final.style && !mockStore.styles.some((s) => s.id === rec.final.style!.id)) {
            mockStore.styles.unshift(rec.final.style);
          }
          return rec.final as T;
        }
        return { jobId, status: 'running', elapsedMs: 500 } as T;
      }
      case MCP_TOOL_NAMES.sidecarHealth:
        return { ready: true } as T;
      case MCP_TOOL_NAMES.aiStartTask:
        return mockStore.buildMockAiJob(args as unknown as AiJobRequest) as T;
      case MCP_TOOL_NAMES.aiPollJob:
        return mockStore.pollAiJob(String(args.jobId)) as T;
      case MCP_TOOL_NAMES.aiCancelJob:
        return mockStore.cancelAiJob(String(args.jobId)) as T;
      case MCP_TOOL_NAMES.aiCompactNow: {
        await new Promise((r) => window.setTimeout(r, 900));
        const p = mockStore.projects.find((x) => x.id === String(args.projectId));
        if (p) {
          p.turnsSinceLastCompact = 0;
          p.lastCompactedAt = new Date().toISOString();
        }
        return {
          compactTriggered: true,
          compactJobId: 'mock-compact-done',
          lastCompactedAt: new Date().toISOString(),
        } as T;
      }
      case MCP_TOOL_NAMES.docxExport:
        return {
          filePath: 'exports/数字基础设施与新质生产力.docx',
          byteSize: 48620,
          formulaCount: 4,
          ommlConvertedCount: 4,
          ommlFallbackCount: 0,
          citationCount: 6,
          warnings: [],
        } as T;
      case MCP_TOOL_NAMES.osPickPath:
        return { cancelled: true, path: null, fallbackRequired: true } as T;
      case MCP_TOOL_NAMES.osRevealPath:
        return { ok: true } as T;
      default:
        return {} as T;
    }
  }

  /* Typed public API wrappers (aligned verbatim with src/mcp/index.ts) */
  projectCreate = async (args: ProjectCreateArgs): Promise<ProjectMeta> => {
    const res = await this.call<{ project: ProjectMeta } | ProjectMeta>(
      MCP_TOOL_NAMES.projectCreate,
      args as unknown as Record<string, unknown>
    );
    return 'project' in res ? res.project : res;
  };
  projectUpdate = async (args: ProjectUpdateArgs): Promise<ProjectMeta> => {
    const res = await this.call<{ project: ProjectMeta } | ProjectMeta>(
      MCP_TOOL_NAMES.projectUpdate,
      args as unknown as Record<string, unknown>
    );
    return 'project' in res ? res.project : res;
  };
  projectDelete = (projectId: string) =>
    this.call<{ deleted?: boolean; nextProjectId?: string | null; projects?: ProjectMeta[] }>(
      MCP_TOOL_NAMES.projectDelete,
      { projectId }
    );
  projectSwitch = (projectId: string) =>
    this.call<ProjectSwitchResult>(MCP_TOOL_NAMES.projectSwitch, { projectId });
  settingsUpdate = (patch: Partial<GlobalSettings>) =>
    this.call<{ settings: GlobalSettings }>(MCP_TOOL_NAMES.settingsUpdate, {
      patch: patch as Record<string, unknown>,
    });
  docLoad = (projectId: string) =>
    this.call<DocLoadResult>(MCP_TOOL_NAMES.docLoad, { projectId });
  docSave = (args: DocSaveArgs) =>
    this.call<DocSaveResult>(MCP_TOOL_NAMES.docSave, args as unknown as Record<string, unknown>);
  chatViewLoad = (projectId: string) =>
    this.call<{ entries: ChatViewEntry[] }>(MCP_TOOL_NAMES.chatViewLoad, { projectId });
  chatViewSave = (projectId: string, entries: ChatViewEntry[]) =>
    this.call<{ entries: ChatViewEntry[] }>(MCP_TOOL_NAMES.chatViewSave, { projectId, entries });
  citationResolve = (args: CitationResolveArgs) =>
    this.call<CitationResolveResult>(
      MCP_TOOL_NAMES.citationResolve,
      args as unknown as Record<string, unknown>
    );
  zoteroStatus = () => this.call<ZoteroStatus>(MCP_TOOL_NAMES.zoteroStatus);
  zoteroSync = () => this.call<ZoteroStatus>(MCP_TOOL_NAMES.zoteroSync);
  zoteroTree = () => this.call<ZoteroTreeResult>(MCP_TOOL_NAMES.zoteroTree);
  zoteroItemsList = (args: ZoteroItemsListArgs = {}) =>
    this.call<ZoteroItemsListResult>(
      MCP_TOOL_NAMES.zoteroItemsList,
      args as unknown as Record<string, unknown>
    );
  zoteroSearch = (args: ZoteroSearchArgs) =>
    this.call<ZoteroSearchResult>(
      MCP_TOOL_NAMES.zoteroSearch,
      args as unknown as Record<string, unknown>
    );
  zoteroItemDetail = (itemKey: string) =>
    this.call<ZoteroItemDetailResult>(MCP_TOOL_NAMES.zoteroItemDetail, { itemKey });
  zoteroSetDir = (dataDir: string | null) =>
    this.call<ZoteroStatus>(MCP_TOOL_NAMES.zoteroSetDir, { dataDir });
  styleList = (projectId?: string) =>
    this.call<StyleListResult>(MCP_TOOL_NAMES.styleList, projectId ? { projectId } : {});
  styleSave = async (style: StyleDNA): Promise<StyleDNA> => {
    const res = await this.call<{ style: StyleDNA } | StyleDNA>(MCP_TOOL_NAMES.styleSave, { style });
    return 'style' in res ? res.style : res;
  };
  styleDelete = (styleId: string, scope: 'global' | 'project', projectId?: string) =>
    this.call<{ deleted?: boolean; ok?: boolean }>(MCP_TOOL_NAMES.styleDelete, {
      styleId,
      scope,
      ...(projectId ? { projectId } : {}),
    });
  styleUploadChunk = (args: StyleUploadChunkArgs) =>
    this.call<StyleUploadChunkResult>(
      MCP_TOOL_NAMES.styleUploadChunk,
      args as unknown as Record<string, unknown>
    );
  styleExtractStart = (args: StyleExtractStartArgs) =>
    this.call<StyleExtractStartResult>(
      MCP_TOOL_NAMES.styleExtractStart,
      args as unknown as Record<string, unknown>
    );
  styleExtractPoll = (jobId: string) =>
    this.call<StyleExtractJobStatus>(MCP_TOOL_NAMES.styleExtractPoll, { jobId });
  sidecarHealth = () => this.call<SidecarHealthCheckResult>(MCP_TOOL_NAMES.sidecarHealth);
  aiStartTask = (req: AiJobRequest) =>
    this.call<AiJobStatus>(MCP_TOOL_NAMES.aiStartTask, req as unknown as Record<string, unknown>);
  aiPollJob = (jobId: string) =>
    this.call<AiJobStatus>(MCP_TOOL_NAMES.aiPollJob, { jobId });
  aiCancelJob = (jobId: string) =>
    this.call<{ jobId: string; status: string; draining: boolean }>(
      MCP_TOOL_NAMES.aiCancelJob,
      { jobId }
    );
  aiCompactNow = (projectId: string) =>
    this.call<{
      compactTriggered?: boolean;
      compactJobId?: string | null;
      warning?: string;
      compactWarning?: string;
      lastCompactedAt?: string;
    }>(MCP_TOOL_NAMES.aiCompactNow, { projectId });
  docxImport = (args: DocxImportArgs) =>
    this.call<DocxImportResult>(MCP_TOOL_NAMES.docxImport, args as unknown as Record<string, unknown>);
  docxImportChunk = (args: DocxImportChunkArgs) =>
    this.call<DocxImportResult>(
      MCP_TOOL_NAMES.docxImportChunk,
      args as unknown as Record<string, unknown>
    );
  docxExport = (args: DocxExportArgs) =>
    this.call<DocxExportResult>(MCP_TOOL_NAMES.docxExport, args as unknown as Record<string, unknown>);
  osPickPath = (args: OsPickPathArgs) =>
    this.call<OsPickPathResult>(MCP_TOOL_NAMES.osPickPath, args as unknown as Record<string, unknown>);
  osRevealPath = (args: OsRevealPathArgs) =>
    this.call<OsRevealPathResult>(MCP_TOOL_NAMES.osRevealPath, args as unknown as Record<string, unknown>);
}

export const mcpClient = new WorkbenchMcpClient();
