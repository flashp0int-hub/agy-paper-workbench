/**
 * MCP stdio Server entrypoint for `agy-paper-workbench` ("论文工作台").
 *
 * - Serves MCP App resource `ui://paper-workbench/app.html` (`text/html;profile=mcp-app`)
 * - Registers global sidebar entrypoint tool `open_paper_workbench` (`{}` -> <50KB)
 * - Registers all internal `visibility: ["app"]` tools matching `src/shared/types.ts`
 * - Never writes diagnostic logs to stdout (stdio transport exclusively!)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  DEFAULT_MODEL_CATALOG,
  MCP_APP_MIME_TYPE,
  MCP_APP_RESOURCE_URI,
  MCP_TOOL_NAMES,
  PLUGIN_DISPLAY_NAME,
  PLUGIN_ID,
  type OpenWorkbenchResult,
  type ProjectSwitchResult,
  type StyleDNA,
  type TipTapNode,
} from '../shared/types';
import { AiOrchestrator } from './ai-orchestrator';
import { exportDocxFile, importDocxChunk, importDocxFile } from './docx-io';
import { osPickPath, osRevealPath } from './os-dialogs';
import { ProjectStore } from './project-store';
import { SidecarClient } from './sidecar-client';
import { StyleEngine } from './style-engine';
import { ZoteroEngine } from './zotero-engine';

const APP_ONLY_META = { ui: { visibility: ['app'] } } as const;
const GLOBAL_ENTRY_META = {
  ui: { resourceUri: MCP_APP_RESOURCE_URI },
  'com.google.antigravity/ui': {
    entrypoints: [{ type: 'global', title: PLUGIN_DISPLAY_NAME }],
  },
} as const;

function parseCliArgs(argv: string[]): { dataDir: string; pluginRoot: string } {
  let dataDir =
    process.env.PLUGIN_DATA ||
    process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR ||
    path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', PLUGIN_ID);
  let pluginRoot = process.env.PLUGIN_ROOT || path.resolve(__dirname, '..');

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[++i]!;
    } else if (arg.startsWith('--plugin-root=')) {
      pluginRoot = arg.slice('--plugin-root='.length);
    } else if (arg === '--plugin-root' && argv[i + 1]) {
      pluginRoot = argv[++i]!;
    }
  }

  return {
    dataDir: path.resolve(dataDir),
    pluginRoot: path.resolve(pluginRoot),
  };
}

function loadAppHtml(pluginRoot: string): string {
  const candidates = [
    process.env.PAPER_WORKBENCH_APP_HTML,
    path.join(pluginRoot, 'dist', 'ui.html'),
    path.resolve(process.cwd(), 'dist', 'ui.html'),
  ].filter((p): p is string => Boolean(p));

  for (const file of candidates) {
    if (fs.existsSync(file)) {
      return fs.readFileSync(file, 'utf8');
    }
  }

  return [
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>论文工作台</title></head>',
    '<body style="font-family:system-ui,sans-serif;padding:32px;background:#F3F2EE;color:#1F2329;">',
    '<h2>论文工作台前端资源尚未构建</h2>',
    '<p>未找到 dist/ui.html，请运行 <code>npm run build</code> 后重新打开。</p>',
    '</body></html>',
  ].join('');
}

function okResult<T extends Record<string, unknown>>(payload: T, summaryText?: string) {
  return {
    content: [{ type: 'text' as const, text: summaryText ?? JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function errorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
  };
}

function wrapHandler<T extends Record<string, unknown>>(
  fn: () => Promise<T> | T,
  summary?: (res: T) => string
) {
  return async () => {
    try {
      const res = await fn();
      return okResult(res, summary ? summary(res) : undefined);
    } catch (err) {
      return errorResult(err);
    }
  };
}

const themeSchema = z.object({
  mode: z.enum(['ivory', 'host']),
  paperTint: z.enum(['white', 'warm', 'dark']),
});

const modelOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  shortLabel: z.string().min(1),
  group: z.enum(['flagship', 'balanced', 'partner', 'alias', 'custom']),
  description: z.string().optional(),
});

const outlineItemSchema = z.object({
  id: z.string(),
  level: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  text: z.string(),
  charCount: z.number(),
  position: z.number(),
});

const jsonNodeSchema: z.ZodType<TipTapNode> = z.record(z.string(), z.unknown()) as unknown as z.ZodType<TipTapNode>;

export function createPaperWorkbenchServer(options: {
  dataDir: string;
  pluginRoot: string;
}) {
  const store = new ProjectStore(options.dataDir);
  const initialSettings = store.getSettings();
  const zotero = new ZoteroEngine({
    dataDir: options.dataDir,
    pluginRoot: options.pluginRoot,
    overrideDir: initialSettings.zoteroDataDirOverride,
  });
  const sidecar = new SidecarClient(options.dataDir);
  const styleEngine = new StyleEngine({
    store,
    zotero,
    sidecar,
    pluginRoot: options.pluginRoot,
  });
  const ai = new AiOrchestrator({
    store,
    zotero,
    sidecar,
    retrieveExemplars: (styleId, queryText, sectionHeading, limit, projectId) =>
      styleEngine.retrieveStyleExemplars(styleId, queryText, sectionHeading, limit, projectId),
  });

  const server = new McpServer(
    {
      name: PLUGIN_ID,
      version: '1.0.0',
    },
    {
      capabilities: {
        resources: {},
        tools: {},
      },
    }
  );

  // 1. UI Resource
  server.registerResource(
    'paper-workbench-app',
    MCP_APP_RESOURCE_URI,
    {
      title: PLUGIN_DISPLAY_NAME,
      description: '论文工作台（Word 仿真 A4 写作画布 + Liquid Glass AI 协作）',
      mimeType: MCP_APP_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: MCP_APP_RESOURCE_URI,
          mimeType: MCP_APP_MIME_TYPE,
          text: loadAppHtml(options.pluginRoot),
        },
      ],
    })
  );

  // 2. Entrypoint tool (global sidebar + model + app) — MUST accept `{}` and stay < 50 KB
  server.registerTool(
    MCP_TOOL_NAMES.openPaperWorkbench,
    {
      title: PLUGIN_DISPLAY_NAME,
      description: '打开「论文工作台」全屏中文学术写作视图（返回轻量化初始状态）。',
      inputSchema: {
        projectId: z.string().optional(),
      },
      _meta: GLOBAL_ENTRY_META,
    },
    async (args) => {
      try {
        const projects = store.listProjects();
        let activeProject = args?.projectId ? store.getProject(args.projectId) : null;
        if (!activeProject) {
          activeProject = store.ensureActiveProject();
        } else {
          store.switchProject(activeProject.id);
        }
        const allProjects = store.listProjects().length > 0 ? store.listProjects() : projects;
        const settings = store.getSettings();
        const modelCatalog = [...DEFAULT_MODEL_CATALOG, ...settings.customModels];
        const zoteroStatus = zotero.getStatus();
        const sidecarHealth = await sidecar.checkHealth();

        let compactTriggered = false;
        let compactJobId: string | null = null;
        if (sidecarHealth.ready && activeProject.conversationId && activeProject.turnsSinceLastCompact > 0) {
          const cmp = await ai.triggerAutoCompactIfNeeded(activeProject.id);
          compactTriggered = cmp.compactTriggered;
          compactJobId = cmp.compactJobId;
          activeProject = store.getProject(activeProject.id) ?? activeProject;
        }

        const payload: OpenWorkbenchResult = {
          activeProject,
          projects: allProjects,
          settings,
          modelCatalog,
          zoteroStatus,
          sidecarReady: sidecarHealth.ready,
          ...(sidecarHealth.message ? { sidecarMessage: sidecarHealth.message } : {}),
          compactTriggered,
          compactJobId,
          documentWordCount: activeProject.wordCount,
        };

        return okResult(
          payload as unknown as Record<string, unknown>,
          `已打开论文工作台，当前项目：《${activeProject.name}》（${activeProject.wordCount} 字）。`
        );
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 3. Project Lifecycle (app-only)
  server.registerTool(
    MCP_TOOL_NAMES.projectList,
    {
      title: '列出论文项目',
      inputSchema: {},
      _meta: APP_ONLY_META,
    },
    wrapHandler(() => ({
      projects: store.listProjects(),
      lastProjectId: store.getSettings().lastProjectId,
    }))
  );

  server.registerTool(
    MCP_TOOL_NAMES.projectCreate,
    {
      title: '新建论文项目',
      inputSchema: {
        name: z.string().min(1),
        citationStyle: z.enum(['sequential', 'author-year']).optional(),
        selectedModel: z.string().optional(),
        template: z.enum(['blank', 'chinese-paper']).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(() => ({
        project: store.createProject(args),
      }))()
  );

  server.registerTool(
    MCP_TOOL_NAMES.projectUpdate,
    {
      title: '更新论文项目元信息',
      inputSchema: {
        projectId: z.string().min(1),
        patch: z.object({
          name: z.string().optional(),
          selectedModel: z.string().optional(),
          citationStyle: z.enum(['sequential', 'author-year']).optional(),
          activeStyleId: z.string().nullable().optional(),
          styleEnabled: z.boolean().optional(),
          styleStrength: z.enum(['light', 'standard', 'strict']).optional(),
          selectedZoteroItemKeys: z.array(z.string()).optional(),
          selectedZoteroCollectionKeys: z.array(z.string()).optional(),
          theme: themeSchema.optional(),
          zoom: z.number().min(50).max(200).optional(),
        }),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(() => ({
        project: store.updateProject(args.projectId, args.patch),
      }))()
  );

  server.registerTool(
    MCP_TOOL_NAMES.projectDelete,
    {
      title: '删除论文项目',
      inputSchema: {
        projectId: z.string().min(1),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(() => {
        const res = store.deleteProject(args.projectId);
        return {
          ...res,
          projects: store.listProjects(),
        };
      })()
  );

  server.registerTool(
    MCP_TOOL_NAMES.projectSwitch,
    {
      title: '切换论文项目',
      inputSchema: {
        projectId: z.string().min(1),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(async () => {
        const project = store.switchProject(args.projectId);
        const cmp = await ai.triggerAutoCompactIfNeeded(project.id);
        const refreshed = store.getProject(project.id) ?? project;
        const result: ProjectSwitchResult = {
          project: refreshed,
          compactTriggered: cmp.compactTriggered,
          compactJobId: cmp.compactJobId,
          documentWordCount: refreshed.wordCount,
        };
        return result as unknown as Record<string, unknown>;
      })()
  );

  // 4. Settings (app-only)
  server.registerTool(
    MCP_TOOL_NAMES.settingsGet,
    {
      title: '读取全局设置',
      inputSchema: {},
      _meta: APP_ONLY_META,
    },
    wrapHandler(() => ({
      settings: store.getSettings(),
      modelCatalog: [...DEFAULT_MODEL_CATALOG, ...store.getSettings().customModels],
    }))
  );

  server.registerTool(
    MCP_TOOL_NAMES.settingsUpdate,
    {
      title: '更新全局设置',
      inputSchema: {
        patch: z.object({
          zoteroDataDirOverride: z.string().nullable().optional(),
          customModels: z.array(modelOptionSchema).optional(),
          defaultTheme: themeSchema.optional(),
        }),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(() => {
        const settings = store.updateSettings(args.patch);
        if (args.patch.zoteroDataDirOverride !== undefined) {
          zotero.setOverrideDir(args.patch.zoteroDataDirOverride);
        }
        return {
          settings,
          modelCatalog: [...DEFAULT_MODEL_CATALOG, ...settings.customModels],
        };
      })()
  );

  // 5. Document & Chat View Persistence (app-only)
  server.registerTool(
    MCP_TOOL_NAMES.docLoad,
    {
      title: '加载论文正文',
      inputSchema: { projectId: z.string().min(1) },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(() => ({
        document: store.loadDocument(args.projectId),
        snapshots: store.listSnapshots(args.projectId),
      }))()
  );

  server.registerTool(
    MCP_TOOL_NAMES.docSave,
    {
      title: '保存论文正文',
      inputSchema: {
        projectId: z.string().min(1),
        content: jsonNodeSchema,
        version: z.number().optional(),
        createSnapshot: z.boolean().optional(),
        snapshotReason: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(() => store.saveDocument(args))()
  );

  server.registerTool(
    MCP_TOOL_NAMES.docSnapshotsList,
    {
      title: '列出文档历史快照',
      inputSchema: { projectId: z.string().min(1) },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(() => ({ snapshots: store.listSnapshots(args.projectId) }))()
  );

  server.registerTool(
    MCP_TOOL_NAMES.docSnapshotRestore,
    {
      title: '恢复文档历史快照',
      inputSchema: {
        projectId: z.string().min(1),
        snapshotId: z.string().min(1),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(() => ({
        document: store.restoreSnapshot(args.projectId, args.snapshotId),
        snapshots: store.listSnapshots(args.projectId),
      }))()
  );

  server.registerTool(
    MCP_TOOL_NAMES.chatViewLoad,
    {
      title: '读取悬浮对话框历史记录',
      inputSchema: { projectId: z.string().min(1) },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(() => ({ entries: store.loadChatView(args.projectId) }))()
  );

  server.registerTool(
    MCP_TOOL_NAMES.chatViewSave,
    {
      title: '保存悬浮对话框历史记录',
      inputSchema: {
        projectId: z.string().min(1),
        entries: z.array(z.record(z.string(), z.unknown())),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(() => ({
        entries: store.saveChatView(args.projectId, args.entries as unknown as []),
      }))()
  );

  // 6. Citation & GB/T 7714 (app-only)
  server.registerTool(
    MCP_TOOL_NAMES.citationResolve,
    {
      title: '解析引文书目与原文证据',
      inputSchema: {
        itemKeys: z.array(z.string()),
        citationStyle: z.enum(['sequential', 'author-year']).default('sequential'),
        pageLabels: z.record(z.string(), z.string()).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(() => zotero.resolveCitations(args) as unknown as Record<string, unknown>)()
  );

  server.registerTool(
    MCP_TOOL_NAMES.bibliographyFormat,
    {
      title: '格式化 GB/T 7714-2015 参考文献表',
      inputSchema: {
        itemKeys: z.array(z.string()),
        citationStyle: z.enum(['sequential', 'author-year']).default('sequential'),
        pageLabels: z.record(z.string(), z.string()).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(() => zotero.formatBibliography(args) as unknown as Record<string, unknown>)()
  );

  // 7. Zotero Local Library & FTS5 Engine (app-only)
  server.registerTool(
    MCP_TOOL_NAMES.zoteroStatus,
    {
      title: '检查本地 Zotero 状态',
      inputSchema: {},
      _meta: APP_ONLY_META,
    },
    wrapHandler(() => zotero.getStatus() as unknown as Record<string, unknown>)
  );

  server.registerTool(
    MCP_TOOL_NAMES.zoteroSync,
    {
      title: '刷新同步本地 Zotero 索引',
      inputSchema: {
        indexPdfsForItemKeys: z.array(z.string()).optional(),
        indexAllPdfs: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(async () => (await zotero.sync(args)) as unknown as Record<string, unknown>)()
  );

  server.registerTool(
    MCP_TOOL_NAMES.zoteroTree,
    {
      title: '获取 Zotero 合集目录树',
      inputSchema: {},
      _meta: APP_ONLY_META,
    },
    wrapHandler(() => zotero.getTree() as unknown as Record<string, unknown>)
  );

  server.registerTool(
    MCP_TOOL_NAMES.zoteroItemsList,
    {
      title: '分页列出 Zotero 文献条目',
      inputSchema: {
        collectionKey: z.string().optional(),
        query: z.string().optional(),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(() => zotero.listItems(args) as unknown as Record<string, unknown>)()
  );

  server.registerTool(
    MCP_TOOL_NAMES.zoteroSearch,
    {
      title: '按范围检索 Zotero 原文切片',
      inputSchema: {
        query: z.string(),
        itemKeys: z.array(z.string()).optional(),
        topK: z.number().int().min(1).max(20).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(async () => {
        if (args.itemKeys && args.itemKeys.length > 0) {
          await zotero.ensureItemsIndexed(args.itemKeys);
        }
        const res = zotero.searchChunks(args);
        return {
          query: args.query,
          chunks: res.chunks,
          totalScannedItems: res.totalScannedItems,
        };
      })()
  );

  server.registerTool(
    MCP_TOOL_NAMES.zoteroItemDetail,
    {
      title: '查看单篇 Zotero 文献详情与切片',
      inputSchema: { itemKey: z.string().min(1) },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(async () => {
        await zotero.ensureItemsIndexed([args.itemKey]);
        return zotero.getItemDetail(args.itemKey) as unknown as Record<string, unknown>;
      })()
  );

  server.registerTool(
    MCP_TOOL_NAMES.zoteroSetDir,
    {
      title: '设置 Zotero 数据目录并刷新',
      inputSchema: { dataDir: z.string().nullable() },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(async () => {
        store.updateSettings({ zoteroDataDirOverride: args.dataDir });
        zotero.setOverrideDir(args.dataDir);
        const status = await zotero.sync();
        return status as unknown as Record<string, unknown>;
      })()
  );

  // 8. Style DNA Engine (app-only)
  server.registerTool(
    MCP_TOOL_NAMES.styleList,
    {
      title: '列出文风基因卡',
      inputSchema: { projectId: z.string().optional() },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(() => store.listStyles(args?.projectId) as unknown as Record<string, unknown>)()
  );

  server.registerTool(
    MCP_TOOL_NAMES.styleSave,
    {
      title: '保存文风基因卡',
      inputSchema: { style: z.record(z.string(), z.unknown()) },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(() => {
        const saved = store.saveStyle(args.style as unknown as StyleDNA);
        styleEngine.indexStyleExemplars(saved);
        return { style: saved };
      })()
  );

  server.registerTool(
    MCP_TOOL_NAMES.styleDelete,
    {
      title: '删除文风基因卡',
      inputSchema: {
        styleId: z.string().min(1),
        scope: z.enum(['global', 'project']),
        projectId: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(() => {
        const deleted = store.deleteStyle(args.styleId, args.scope, args.projectId);
        if (deleted) {
          styleEngine.deleteStyleExemplars(args.styleId);
        }
        return { deleted };
      })()
  );

  server.registerTool(
    MCP_TOOL_NAMES.styleUploadChunk,
    {
      title: '分片上传本地文风范文',
      inputSchema: {
        uploadId: z.string().min(1),
        fileName: z.string().min(1),
        chunkIndex: z.number().int().min(0),
        totalChunks: z.number().int().min(1),
        base64Data: z.string(),
        scope: z.enum(['global', 'project']),
        projectId: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(
        async () => (await styleEngine.uploadSampleChunk(args)) as unknown as Record<string, unknown>
      )()
  );

  server.registerTool(
    MCP_TOOL_NAMES.styleExtractStart,
    {
      title: '启动两阶段文风基因卡提炼',
      inputSchema: {
        name: z.string().min(1),
        scope: z.enum(['global', 'project']),
        projectId: z.string().optional(),
        zoteroItemKeys: z.array(z.string()).optional(),
        uploadedFilePaths: z.array(z.string()).optional(),
        model: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(
        async () => (await styleEngine.startExtract(args)) as unknown as Record<string, unknown>
      )()
  );

  server.registerTool(
    MCP_TOOL_NAMES.styleExtractPoll,
    {
      title: '轮询文风提炼状态',
      inputSchema: { jobId: z.string().min(1) },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(
        async () => (await styleEngine.pollExtract(args.jobId)) as unknown as Record<string, unknown>
      )()
  );

  // 9. Sidecar Bridge & AI Orchestration (app-only)
  server.registerTool(
    MCP_TOOL_NAMES.sidecarHealth,
    {
      title: '检测 Sidecar 会话桥接状态',
      inputSchema: {},
      _meta: APP_ONLY_META,
    },
    wrapHandler(async () => (await sidecar.checkHealth()) as unknown as Record<string, unknown>)
  );

  server.registerTool(
    MCP_TOOL_NAMES.aiStartTask,
    {
      title: '发起论文 AI 辅助任务',
      inputSchema: {
        projectId: z.string().min(1),
        taskKind: z.enum([
          'selection_cited_rewrite',
          'selection_style',
          'selection_logic',
          'selection_condense',
          'selection_expand',
          'selection_custom',
          'caret_chat',
          'style_extract',
        ]),
        mode: z.enum(['library', 'manuscript']),
        instruction: z.string().min(1),
        selectedText: z.string().optional(),
        contextBefore: z.string().optional(),
        contextAfter: z.string().optional(),
        outline: z.array(outlineItemSchema).optional(),
        cursorContext: z.string().optional(),
        documentExcerpt: z.string().optional(),
        model: z.string().optional(),
        activeStyleId: z.string().nullable().optional(),
        styleEnabled: z.boolean().optional(),
        styleStrength: z.enum(['light', 'standard', 'strict']).optional(),
        selectedZoteroItemKeys: z.array(z.string()).optional(),
        conversationId: z.string().nullable().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(async () => (await ai.startTask(args)) as unknown as Record<string, unknown>)()
  );

  server.registerTool(
    MCP_TOOL_NAMES.aiPollJob,
    {
      title: '轮询 AI 任务状态',
      inputSchema: { jobId: z.string().min(1) },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(async () => (await ai.pollJob(args.jobId)) as unknown as Record<string, unknown>)()
  );

  server.registerTool(
    MCP_TOOL_NAMES.aiCancelJob,
    {
      title: '软取消 AI 任务',
      inputSchema: { jobId: z.string().min(1) },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(async () => (await ai.cancelJob(args.jobId)) as unknown as Record<string, unknown>)()
  );

  server.registerTool(
    MCP_TOOL_NAMES.aiCompactNow,
    {
      title: '立即压缩当前永久会话上下文',
      inputSchema: { projectId: z.string().min(1) },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(async () => (await ai.startCompact(args.projectId)) as unknown as Record<string, unknown>)()
  );

  // 10. DOCX Import/Export & Native OS Helpers (app-only)
  server.registerTool(
    MCP_TOOL_NAMES.docxImport,
    {
      title: '导入本地 .docx 文档',
      inputSchema: {
        projectId: z.string().min(1),
        filePath: z.string().min(1),
        replaceDocument: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(
        async () => (await importDocxFile(store, args)) as unknown as Record<string, unknown>
      )()
  );

  server.registerTool(
    MCP_TOOL_NAMES.docxImportChunk,
    {
      title: '分片上传并导入 .docx 文档',
      inputSchema: {
        projectId: z.string().min(1),
        uploadId: z.string().min(1),
        fileName: z.string().min(1),
        chunkIndex: z.number().int().min(0),
        totalChunks: z.number().int().min(1),
        base64Data: z.string(),
        replaceDocument: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(
        async () => (await importDocxChunk(store, args)) as unknown as Record<string, unknown>
      )()
  );

  server.registerTool(
    MCP_TOOL_NAMES.docxExport,
    {
      title: '导出规范排版 .docx（含 OMML 公式与 GB/T 7714 参考文献）',
      inputSchema: {
        projectId: z.string().min(1),
        outputPath: z.string().optional(),
        includeBibliography: z.boolean().optional(),
        citationStyle: z.enum(['sequential', 'author-year']).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(
        async () => (await exportDocxFile(store, zotero, args)) as unknown as Record<string, unknown>
      )()
  );

  server.registerTool(
    MCP_TOOL_NAMES.osPickPath,
    {
      title: '打开系统文件或目录选择器',
      inputSchema: {
        kind: z.enum(['folder', 'open_file', 'save_file']),
        title: z.string().optional(),
        defaultPath: z.string().optional(),
        defaultFileName: z.string().optional(),
        filters: z
          .array(
            z.object({
              name: z.string(),
              extensions: z.array(z.string()),
            })
          )
          .optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(async () => (await osPickPath(args)) as unknown as Record<string, unknown>)()
  );

  server.registerTool(
    MCP_TOOL_NAMES.osRevealPath,
    {
      title: '在系统文件管理器中定位文件',
      inputSchema: { path: z.string().min(1) },
      _meta: APP_ONLY_META,
    },
    async (args) =>
      wrapHandler(async () => (await osRevealPath(args.path)) as unknown as Record<string, unknown>)()
  );

  return {
    server,
    store,
    zotero,
    sidecar,
    ai,
    styleEngine,
    close: () => {
      zotero.close();
    },
  };
}

async function main(): Promise<void> {
  const { dataDir, pluginRoot } = parseCliArgs(process.argv.slice(2));
  const instance = createPaperWorkbenchServer({ dataDir, pluginRoot });
  const transport = new StdioServerTransport();

  const cleanup = () => {
    instance.close();
    process.exit(0);
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  await instance.server.connect(transport);
}

// Only auto-start when run directly as CLI (not imported by Vitest!).
const isDirectEntry = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  const norm = entry.replace(/\\/g, '/');
  return norm.endsWith('/mcp-server.mjs') || norm.endsWith('/src/mcp/index.ts') || norm.endsWith('/src/mcp/index.js');
})();

if (isDirectEntry) {
  main().catch((err) => {
    console.error('[paper-workbench-mcp] Fatal:', err);
    process.exit(1);
  });
}
