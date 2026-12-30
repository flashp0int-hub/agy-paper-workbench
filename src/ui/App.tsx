import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Superscript from '@tiptap/extension-superscript';
import Subscript from '@tiptap/extension-subscript';
import TextAlign from '@tiptap/extension-text-align';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import FontFamily from '@tiptap/extension-font-family';
import TextStyle from '@tiptap/extension-text-style';
import Placeholder from '@tiptap/extension-placeholder';
import {
  DEFAULT_MODEL_CATALOG,
  DEFAULT_MODEL_ID,
  DEFAULT_THEME_CONFIG,
  type AiJobStatus,
  type AiTaskKind,
  type ChatViewEntry,
  type CitationStyle,
  type DocumentJson,
  type GlobalSettings,
  type GroundedSegment,
  type GroundingMode,
  type ModelOption,
  type OutlineItem,
  type ProjectMeta,
  type ResolvedCitation,
  type StyleDNA,
  type StyleExtractJobStatus,
  type StyleStrength,
  type ThemeConfig,
  type ZoteroCollectionNode,
  type ZoteroItemRecord,
  type ZoteroStatus,
} from '../shared/types';
import { mcpClient } from './lib/mcp-client';
import {
  buildLiveBibliography,
  countAcademicWords,
  extractOutline,
  extractPlainText,
  stripEvidenceTags,
} from './lib/doc-helpers';
import {
  A4_PAGE_STRIDE,
  DEFAULT_ZOOM_PERCENT,
  measureA4Pages,
  normalizeZoomPercent,
  type PageThumbnailSnippet,
} from './lib/paper-pagination';
import {
  AcademicParagraph,
  createCitationExtension,
  createMathBlockExtension,
  createMathInlineExtension,
  publishCitationSnapshot,
  type EditorCallbacks,
} from './lib/tiptap-extensions';
import { TopBar } from './components/TopBar';
import { LeftPanel } from './components/LeftPanel';
import { RightPanel } from './components/RightPanel';
import { PaperCanvas } from './components/PaperCanvas';
import { ModelCapsule } from './components/ModelCapsule';
import { SelectionAiBar } from './components/SelectionAiBar';
import { CaretContextDialog } from './components/CaretContextDialog';
import { CitationPopover, type ActiveCitationPopover } from './components/CitationPopover';
import { MathEditPopover } from './components/MathEditPopover';
import { InsertCitationModal } from './components/InsertCitationModal';
import { configureQyinGlassTheme, refreshQyinGlass, type GlassTone } from './lib/qyin-glass-bridge';

/* Helper to split browser File into <= 400KB base64 chunks for sandboxed upload */
function readFileAsChunks(file: File, chunkSize = 360 * 1024): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取本地文件失败'));
    reader.onload = () => {
      const bytes = new Uint8Array(reader.result as ArrayBuffer);
      const chunks: string[] = [];
      for (let i = 0; i < bytes.length; i += chunkSize) {
        const slice = bytes.subarray(i, i + chunkSize);
        let binary = '';
        for (let j = 0; j < slice.length; j++) {
          binary += String.fromCharCode(slice[j]!);
        }
        chunks.push(btoa(binary));
      }
      resolve(chunks.length > 0 ? chunks : ['']);
    };
    reader.readAsArrayBuffer(file);
  });
}

/* TextStyle extension augmented with academic fontSize attribute */
const AcademicTextStyle = TextStyle.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      fontSize: {
        default: null,
        parseHTML: (el) => el.style.fontSize || null,
        renderHTML: (attrs) =>
          attrs.fontSize ? { style: `font-size: ${attrs.fontSize}` } : {},
      },
    };
  },
});

const EMPTY_DOC: DocumentJson = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '无标题论文' }] },
    { type: 'paragraph', attrs: { indent: true }, content: [] },
  ],
};

export const App: React.FC = () => {
  const [booted, setBooted] = useState(false);
  const [projects, setProjects] = useState<ProjectMeta[]>([]);
  const [activeProject, setActiveProject] = useState<ProjectMeta | null>(null);
  const [settings, setSettings] = useState<GlobalSettings | null>(null);
  const [modelCatalog, setModelCatalog] = useState<ModelOption[]>([...DEFAULT_MODEL_CATALOG]);
  const [hostTheme, setHostTheme] = useState<'light' | 'dark'>('light');

  const [docJson, setDocJson] = useState<DocumentJson>(EMPTY_DOC);
  const [wordCount, setWordCount] = useState(0);
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'dirty'>('saved');

  // Panels (auto-collapse into slide-over drawers on narrow viewports <= 1120px)
  const [leftOpen, setLeftOpen] = useState(() =>
    typeof window === 'undefined' ? true : window.innerWidth > 1120
  );
  const [rightOpen, setRightOpen] = useState(() =>
    typeof window === 'undefined' ? true : window.innerWidth > 1120
  );
  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window === 'undefined' ? false : window.innerWidth <= 1120
  );

  // Pagination & Scroll
  const [pageCount, setPageCount] = useState(1);
  const [pageSnippets, setPageSnippets] = useState<PageThumbnailSnippet[]>([
    { pageNumber: 1, lines: [], empty: true },
  ]);
  const [activePage, setActivePage] = useState(1);
  const [activeHeadingId, setActiveHeadingId] = useState<string | undefined>(undefined);
  const canvasScrollRef = useRef<HTMLDivElement>(null);
  const contentMeasureRef = useRef<HTMLDivElement>(null);
  const flowStyleRef = useRef<HTMLStyleElement>(null);
  const measuringPagesRef = useRef(false);
  const wasNarrowRef = useRef(typeof window !== 'undefined' && window.innerWidth <= 1120);

  // Zotero State
  const [zoteroStatus, setZoteroStatus] = useState<ZoteroStatus>({
    found: false,
    dataDir: null,
    detectedSource: 'none',
    collectionCount: 0,
    itemCount: 0,
    indexedItemCount: 0,
    indexedChunkCount: 0,
    lastSyncedAt: null,
  });
  const [collections, setCollections] = useState<ZoteroCollectionNode[]>([]);
  const [zoteroItems, setZoteroItems] = useState<ZoteroItemRecord[]>([]);
  const [syncingZotero, setSyncingZotero] = useState(false);

  // Style DNA State
  const [styles, setStyles] = useState<StyleDNA[]>([]);
  const [uploadedPaths, setUploadedPaths] = useState<string[]>([]);
  const [uploadedLabels, setUploadedLabels] = useState<string[]>([]);
  const [styleExtractJob, setStyleExtractJob] = useState<StyleExtractJobStatus | null>(null);

  // Sidecar & Compaction (tucked calmly inside ModelCapsule — zero harsh top banner)
  const [sidecarReady, setSidecarReady] = useState(true);
  const [sidecarMessage, setSidecarMessage] = useState<string | undefined>();
  const [checkingSidecar, setCheckingSidecar] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [compactWarning, setCompactWarning] = useState<string | undefined>();

  // Selection Optimization Bar
  const [selectionInfo, setSelectionInfo] = useState<{
    text: string;
    from: number;
    to: number;
    rect: DOMRect;
  } | null>(null);
  const [selectionJob, setSelectionJob] = useState<AiJobStatus | null>(null);
  const lastSelectionReqRef = useRef<{
    kind: AiTaskKind;
    mode: GroundingMode;
    instruction: string;
  } | null>(null);

  // Caret Right-Click Dialog
  const [caretAnchor, setCaretAnchor] = useState<{ x: number; y: number } | null>(null);
  const [chatEntries, setChatEntries] = useState<ChatViewEntry[]>([]);
  const [caretJob, setCaretJob] = useState<AiJobStatus | null>(null);

  // Popovers & Modals
  const [citationPopover, setCitationPopover] = useState<ActiveCitationPopover | null>(null);
  const [mathPopover, setMathPopover] = useState<{
    kind: 'inline' | 'block';
    latex: string;
    pos: number;
    rect: DOMRect;
  } | null>(null);
  const [insertCitationOpen, setInsertCitationOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Hidden file input for .docx import fallback
  const docxInputRef = useRef<HTMLInputElement>(null);

  // Refs for fresh callbacks inside TipTap NodeViews
  const citationStyleRef = useRef<CitationStyle>('sequential');
  const inlineLabelsRef = useRef<Record<string, string>>({});
  const itemsByKeyRef = useRef<Record<string, ZoteroItemRecord>>({});
  const activeProjectRef = useRef<ProjectMeta | null>(null);
  const selectionJobRef = useRef<AiJobStatus | null>(null);
  const loadedProjectIdRef = useRef<string | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const pollTimersRef = useRef<Record<string, number>>({});
  const suppressingSaveRef = useRef(false);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2600);
  }, []);

  const itemsByKey = useMemo(
    () => Object.fromEntries(zoteroItems.map((i) => [i.key, i])),
    [zoteroItems]
  );

  const activeTheme: ThemeConfig = activeProject?.theme ?? settings?.defaultTheme ?? DEFAULT_THEME_CONFIG;
  const activeCitationStyle: CitationStyle = activeProject?.citationStyle ?? 'sequential';
  const isChromeDark = activeTheme.mode === 'host' && hostTheme === 'dark';
  const chromeGlassTone: GlassTone = isChromeDark ? 'dark' : 'light';
  const paperGlassTone: GlassTone = activeTheme.paperTint === 'dark' ? 'dark' : 'light';

  const bibliographyData = useMemo(
    () => buildLiveBibliography(docJson, itemsByKey, activeCitationStyle),
    [docJson, itemsByKey, activeCitationStyle]
  );

  useEffect(() => {
    citationStyleRef.current = activeCitationStyle;
    inlineLabelsRef.current = bibliographyData.inlineLabels;
    itemsByKeyRef.current = itemsByKey;
    activeProjectRef.current = activeProject;
    publishCitationSnapshot(activeCitationStyle, bibliographyData.inlineLabels);
  }, [activeCitationStyle, bibliographyData.inlineLabels, itemsByKey, activeProject]);

  useEffect(() => {
    selectionJobRef.current = selectionJob;
  }, [selectionJob]);

  // Apply theme, paper tint & Qyin Liquid Glass 3.0.1 polarity onto <html>
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = activeTheme.mode;
    root.dataset.hostTheme = hostTheme;
    root.dataset.paper = activeTheme.paperTint;
    configureQyinGlassTheme(activeTheme.mode === 'host' && hostTheme === 'dark');
    refreshQyinGlass();
  }, [activeTheme.mode, activeTheme.paperTint, hostTheme]);

  // Track narrow viewport breakpoint: auto-collapse sidebars when crossing <= 1120px
  useEffect(() => {
    const onResize = () => {
      const narrow = window.innerWidth <= 1120;
      setIsNarrow(narrow);
      if (narrow && !wasNarrowRef.current) {
        setLeftOpen(false);
        setRightOpen(false);
      }
      wasNarrowRef.current = narrow;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && window.innerWidth <= 1120) {
        setLeftOpen(false);
        setRightOpen(false);
      }
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const openCitationSource = useCallback(
    async (
      itemKey: string,
      rect: DOMRect,
      extras?: { pageLabel?: string; excerpt?: string; unverified?: boolean }
    ) => {
      const localItem = itemsByKeyRef.current[itemKey] ?? null;
      const inlineLabel = inlineLabelsRef.current[itemKey];
      setCitationPopover({
        itemKey,
        inlineLabel,
        rect,
        item: localItem,
        pageLabel: extras?.pageLabel,
        excerpt: extras?.excerpt,
        unverified: extras?.unverified,
      });
      try {
        const detail = await mcpClient.zoteroItemDetail(itemKey);
        setCitationPopover((prev) =>
          prev && prev.itemKey === itemKey
            ? {
                ...prev,
                item: detail.item ?? prev.item,
                chunks: detail.chunks,
              }
            : prev
        );
      } catch {
        // Keep local item snapshot visible
      }
    },
    []
  );

  const editorCallbacksRef = useRef<EditorCallbacks>({
    getCitationStyle: () => citationStyleRef.current,
    getCitationLabel: (itemKey, pageLabel) => {
      const base = inlineLabelsRef.current[itemKey] || `[${itemKey}]`;
      if (!pageLabel) return base;
      if (citationStyleRef.current === 'sequential') return `${base}(${pageLabel})`;
      return base.replace(/\)$/, `, ${pageLabel})`);
    },
    onCitationClick: (attrs) => {
      void openCitationSource(attrs.itemKey, attrs.rect, {
        pageLabel: attrs.pageLabel,
        excerpt: attrs.excerpt,
        unverified: attrs.unverified,
      });
    },
    onMathClick: (attrs) => {
      setMathPopover(attrs);
    },
  });

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ paragraph: false }),
      AcademicParagraph,
      Underline,
      Superscript,
      Subscript,
      AcademicTextStyle,
      FontFamily,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      Placeholder.configure({ placeholder: '开始撰写中文学术论文…（选中文本优化，右键光标提问）' }),
      createCitationExtension(editorCallbacksRef.current),
      createMathInlineExtension(editorCallbacksRef.current),
      createMathBlockExtension(editorCallbacksRef.current),
    ],
    editorProps: {
      attributes: {
        class: 'pw-prosemirror',
        spellcheck: 'false',
      },
    },
    onUpdate: ({ editor: ed }) => {
      const json = ed.getJSON() as DocumentJson;
      setDocJson(json);
      const wc = countAcademicWords(extractPlainText(json));
      setWordCount(wc);
      setOutline(extractOutline(json));

      if (suppressingSaveRef.current) return;
      const projId = activeProjectRef.current?.id;
      if (!projId) return;
      setSaveStatus('dirty');
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(async () => {
        setSaveStatus('saving');
        try {
          await mcpClient.docSave({ projectId: projId, content: json });
          setSaveStatus('saved');
          setProjects((prev) =>
            prev.map((p) => (p.id === projId ? { ...p, wordCount: wc } : p))
          );
        } catch (err) {
          setSaveStatus('dirty');
          showToast(`自动保存失败：${err instanceof Error ? err.message : '未知错误'}`);
        }
      }, 600);
    },
    onSelectionUpdate: ({ editor: ed }) => {
      const { from, to, empty } = ed.state.selection;
      if (empty || to - from < 2) {
        // Never dismiss SelectionAiBar while an AI job is running or showing a Diff result.
        const curJob = selectionJobRef.current;
        if (!curJob || curJob.status === 'cancelled') {
          setSelectionInfo(null);
        }
        return;
      }
      const text = ed.state.doc.textBetween(from, to, '\n').trim();
      if (!text) return;
      try {
        const startCoords = ed.view.coordsAtPos(from);
        const endCoords = ed.view.coordsAtPos(to);
        const rect = new DOMRect(
          Math.min(startCoords.left, endCoords.left),
          Math.min(startCoords.top, endCoords.top),
          Math.max(20, Math.abs(endCoords.right - startCoords.left)),
          Math.max(20, Math.abs(endCoords.bottom - startCoords.top))
        );
        setSelectionInfo({ text, from, to, rect });
      } catch {
        // Ignore transient selection coords errors
      }
    },
  });

  // Remeasure A4 pagination whenever docJson changes or content resizes (re-entry guarded)
  useEffect(() => {
    const measure = () => {
      if (measuringPagesRef.current) return;
      measuringPagesRef.current = true;
      try {
        const { pageCount: nextCount, snippets } = measureA4Pages(
          contentMeasureRef.current,
          flowStyleRef.current
        );
        setPageCount((prev) => (prev === nextCount ? prev : nextCount));
        setPageSnippets(snippets);
      } finally {
        window.requestAnimationFrame(() => {
          measuringPagesRef.current = false;
        });
      }
    };
    const raf = window.requestAnimationFrame(measure);
    const el = contentMeasureRef.current;
    if (!el || typeof ResizeObserver === 'undefined') {
      return () => window.cancelAnimationFrame(raf);
    }
    const ro = new ResizeObserver(() => {
      if (!measuringPagesRef.current) measure();
    });
    ro.observe(el);
    return () => {
      window.cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [docJson, bibliographyData.entries.length, activeCitationStyle, booted]);

  // Citation store handles instant reactive NodeView updates across ALL chips.

  const loadProjectData = useCallback(
    async (project: ProjectMeta) => {
      try {
        const [docRes, chatRes, styleRes] = await Promise.all([
          mcpClient.docLoad(project.id),
          mcpClient.chatViewLoad(project.id),
          mcpClient.styleList(project.id),
        ]);
        const content = docRes.document.content ?? EMPTY_DOC;
        suppressingSaveRef.current = true;
        if (editor) {
          editor.commands.setContent(content, false);
          loadedProjectIdRef.current = project.id;
        }
        window.setTimeout(() => {
          suppressingSaveRef.current = false;
        }, 40);
        setDocJson(content);
        const wc = countAcademicWords(extractPlainText(content));
        setWordCount(wc);
        setOutline(extractOutline(content));
        setChatEntries(chatRes.entries ?? []);
        setStyles([...(styleRes.projectStyles ?? []), ...(styleRes.globalStyles ?? [])]);
        setSaveStatus('saved');
      } catch (err) {
        showToast(`加载项目失败：${err instanceof Error ? err.message : '未知错误'}`);
      }
    },
    [editor, showToast]
  );

  const loadZoteroAll = useCallback(async () => {
    try {
      const pageSize = 200; // Matches backend Zod max(200)
      const [treeRes, firstPage] = await Promise.all([
        mcpClient.zoteroTree(),
        mcpClient.zoteroItemsList({ offset: 0, limit: pageSize }),
      ]);
      const allItems = [...(firstPage.items ?? [])];
      const total = firstPage.total ?? allItems.length;
      for (let offset = allItems.length; offset < total && offset < 2000; offset += pageSize) {
        const nextPage = await mcpClient.zoteroItemsList({ offset, limit: pageSize });
        if (!nextPage.items || nextPage.items.length === 0) break;
        allItems.push(...nextPage.items);
      }
      setZoteroStatus(treeRes.status);
      setCollections(treeRes.collections ?? []);
      setZoteroItems(allItems);
    } catch {
      // Keep graceful empty state
    }
  }, []);

  // Poll a background AI job until terminal state
  const pollAiJob = useCallback(
    (
      jobId: string,
      onUpdate: (status: AiJobStatus) => void,
      onTerminal?: (status: AiJobStatus) => void
    ) => {
      const tick = async () => {
        try {
          const st = await mcpClient.aiPollJob(jobId);
          onUpdate(st);
          if (['done', 'cancelled', 'error'].includes(st.status)) {
            delete pollTimersRef.current[jobId];
            if (typeof st.turnsSinceLastCompact === 'number') {
              setActiveProject((prev) =>
                prev && prev.id === st.projectId
                  ? { ...prev, turnsSinceLastCompact: st.turnsSinceLastCompact! }
                  : prev
              );
            }
            onTerminal?.(st);
            return;
          }
          pollTimersRef.current[jobId] = window.setTimeout(tick, 450);
        } catch (err) {
          delete pollTimersRef.current[jobId];
          onUpdate({
            jobId,
            projectId: activeProjectRef.current?.id || '',
            status: 'error',
            elapsedMs: 0,
            modelRequested: activeProjectRef.current?.selectedModel || DEFAULT_MODEL_ID,
            error: err instanceof Error ? err.message : '轮询任务失败',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          });
        }
      };
      pollTimersRef.current[jobId] = window.setTimeout(tick, 350);
    },
    []
  );

  // Initial MCP App handshake & bootstrap
  useEffect(() => {
    let mounted = true;
    const unsubTheme = mcpClient.onHostThemeChange(({ theme }) => {
      if (mounted) setHostTheme(theme);
    });
    const unsubInit = mcpClient.onInitialToolResult((res) => {
      if (!mounted) return;
      setProjects(res.projects);
      setActiveProject(res.activeProject);
      setSettings(res.settings);
      setModelCatalog(res.modelCatalog);
      setZoteroStatus(res.zoteroStatus);
      setSidecarReady(res.sidecarReady);
      setSidecarMessage(res.sidecarMessage);
    });

    (async () => {
      try {
        const res = await mcpClient.connect();
        if (!mounted) return;
        setHostTheme(mcpClient.getHostTheme());
        setProjects(res.projects);
        setActiveProject(res.activeProject);
        setSettings(res.settings);
        setModelCatalog(res.modelCatalog);
        setZoteroStatus(res.zoteroStatus);
        setSidecarReady(res.sidecarReady);
        setSidecarMessage(res.sidecarMessage);
        if (res.compactTriggered) {
          setCompacting(true);
          window.setTimeout(() => setCompacting(false), 1800);
        }
        await Promise.all([loadProjectData(res.activeProject), loadZoteroAll()]);
      } catch (err) {
        showToast(`连接失败：${err instanceof Error ? err.message : '未知错误'}`);
      } finally {
        if (mounted) setBooted(true);
      }
    })();

    return () => {
      mounted = false;
      unsubTheme();
      unsubInit();
      Object.values(pollTimersRef.current).forEach((t) => window.clearTimeout(t));
    };
  }, [loadProjectData, loadZoteroAll, showToast]);

  // Ensure editor hydrates once TipTap instance is ready
  useEffect(() => {
    if (editor && activeProject && loadedProjectIdRef.current !== activeProject.id) {
      loadedProjectIdRef.current = activeProject.id;
      suppressingSaveRef.current = true;
      editor.commands.setContent(docJson, false);
      window.setTimeout(() => {
        suppressingSaveRef.current = false;
      }, 40);
    }
  }, [editor, activeProject, docJson]);

  // Cleanup save timer on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  const updateProjectPatch = useCallback(
    async (
      patch: Partial<
        Pick<
          ProjectMeta,
          | 'name'
          | 'selectedModel'
          | 'citationStyle'
          | 'activeStyleId'
          | 'styleEnabled'
          | 'styleStrength'
          | 'selectedZoteroItemKeys'
          | 'selectedZoteroCollectionKeys'
          | 'theme'
          | 'zoom'
        >
      >
    ) => {
      if (!activeProject) return;
      const updated = { ...activeProject, ...patch };
      setActiveProject(updated);
      setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      try {
        await mcpClient.projectUpdate({ projectId: updated.id, patch });
      } catch (err) {
        showToast(`保存设置失败：${err instanceof Error ? err.message : '未知错误'}`);
      }
    },
    [activeProject, showToast]
  );

  // Project CRUD handlers
  const handleSelectProject = async (id: string) => {
    if (id === activeProject?.id) return;
    try {
      const res = await mcpClient.projectSwitch(id);
      setActiveProject(res.project);
      setSelectionInfo(null);
      setSelectionJob(null);
      setCaretAnchor(null);
      setCaretJob(null);
      if (res.compactTriggered) {
        setCompacting(true);
        window.setTimeout(() => setCompacting(false), 1600);
      }
      await loadProjectData(res.project);
    } catch (err) {
      showToast(`切换项目失败：${err instanceof Error ? err.message : '未知错误'}`);
    }
  };

  const handleCreateProject = async (name: string) => {
    try {
      const created = await mcpClient.projectCreate({
        name,
        citationStyle: activeProject?.citationStyle ?? 'sequential',
        selectedModel: activeProject?.selectedModel ?? DEFAULT_MODEL_ID,
        template: 'chinese-paper',
      });
      setProjects((prev) => [created, ...prev]);
      setActiveProject(created);
      await loadProjectData(created);
      showToast(`已创建论文《${created.name}》`);
    } catch (err) {
      showToast(`创建失败：${err instanceof Error ? err.message : '未知错误'}`);
    }
  };

  const handleRenameProject = async (id: string, name: string) => {
    try {
      await mcpClient.projectUpdate({ projectId: id, patch: { name } });
      setProjects((prev) => prev.map((p) => (p.id === id ? { ...p, name } : p)));
      if (activeProject?.id === id) setActiveProject({ ...activeProject, name });
    } catch (err) {
      showToast(`重命名失败：${err instanceof Error ? err.message : '未知错误'}`);
    }
  };

  const handleDeleteProject = async (id: string) => {
    try {
      await mcpClient.projectDelete(id);
      const nextList = projects.filter((p) => p.id !== id);
      setProjects(nextList);
      if (activeProject?.id === id && nextList[0]) {
        setActiveProject(nextList[0]);
        await loadProjectData(nextList[0]);
      }
      showToast('已删除项目');
    } catch (err) {
      showToast(`删除失败：${err instanceof Error ? err.message : '未知错误'}`);
    }
  };

  // DOCX Import & Export
  const handleImportDocx = async () => {
    if (!activeProject) return;
    try {
      const picked = await mcpClient.osPickPath({
        kind: 'open_file',
        title: '选择要导入的 Word (.docx) 论文',
        filters: [{ name: 'Word 文档', extensions: ['docx'] }],
      });
      if (picked.fallbackRequired) {
        docxInputRef.current?.click();
        return;
      }
      if (picked.cancelled || !picked.path) return;
      const res = await mcpClient.docxImport({
        projectId: activeProject.id,
        filePath: picked.path,
        replaceDocument: true,
      });
      if (res.content && editor) {
        editor.commands.setContent(res.content, true);
        showToast(`已导入文档（${res.wordCount ?? 0} 字）`);
      }
    } catch {
      docxInputRef.current?.click();
    }
  };

  const handleDocxFileInput = async (file: File) => {
    if (!activeProject) return;
    try {
      const chunks = await readFileAsChunks(file);
      const uploadId = `docx-${Date.now()}`;
      for (let i = 0; i < chunks.length; i++) {
        const res = await mcpClient.docxImportChunk({
          projectId: activeProject.id,
          uploadId,
          fileName: file.name,
          chunkIndex: i,
          totalChunks: chunks.length,
          base64Data: chunks[i]!,
          replaceDocument: true,
        });
        if (res.completed && res.content && editor) {
          editor.commands.setContent(res.content, true);
          showToast(`已导入 ${file.name}（${res.wordCount ?? 0} 字）`);
        }
      }
    } catch (err) {
      showToast(`导入失败：${err instanceof Error ? err.message : '未知错误'}`);
    }
  };

  const handleExportDocx = async () => {
    if (!activeProject) return;
    try {
      const res = await mcpClient.docxExport({
        projectId: activeProject.id,
        includeBibliography: true,
        citationStyle: activeProject.citationStyle,
      });
      showToast(
        `导出成功（${res.ommlConvertedCount}/${res.formulaCount} 公式已转原生 OMML，${res.citationCount} 条引文）`
      );
      if (res.filePath && !mcpClient.isPreview()) {
        await mcpClient.osRevealPath({ path: res.filePath });
      }
    } catch (err) {
      showToast(`导出失败：${err instanceof Error ? err.message : '未知错误'}`);
    }
  };

  // Selection AI trigger & Diff apply
  const triggerSelectionAi = async (
    taskKind: AiTaskKind,
    mode: GroundingMode,
    instruction: string
  ) => {
    if (!activeProject || !selectionInfo || !editor) return;
    lastSelectionReqRef.current = { kind: taskKind, mode, instruction };

    const plain = extractPlainText(docJson);
    const idx = plain.indexOf(selectionInfo.text.slice(0, 40));
    const contextBefore = idx > 0 ? plain.slice(Math.max(0, idx - 1500), idx) : '';
    const contextAfter =
      idx >= 0
        ? plain.slice(idx + selectionInfo.text.length, idx + selectionInfo.text.length + 1500)
        : '';

    try {
      const job = await mcpClient.aiStartTask({
        projectId: activeProject.id,
        taskKind,
        mode,
        instruction,
        selectedText: selectionInfo.text,
        contextBefore,
        contextAfter,
        outline,
        model: activeProject.selectedModel,
        activeStyleId: activeProject.styleEnabled ? activeProject.activeStyleId : null,
        styleEnabled: activeProject.styleEnabled,
        styleStrength: activeProject.styleStrength,
        selectedZoteroItemKeys: activeProject.selectedZoteroItemKeys,
        conversationId: activeProject.conversationId,
      });
      setSelectionJob(job);
      pollAiJob(job.jobId, (st) => setSelectionJob(st));
    } catch (err) {
      setSelectionJob({
        jobId: 'err',
        projectId: activeProject.id,
        status: 'error',
        elapsedMs: 0,
        modelRequested: activeProject.selectedModel,
        error: err instanceof Error ? err.message : '发起优化失败',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }
  };

  const buildNodesFromResult = (
    text: string,
    citations: ResolvedCitation[],
    hasUnverified: boolean,
    segments?: GroundedSegment[]
  ) => {
    const makeCiteNode = (c: ResolvedCitation, unverified: boolean): Record<string, unknown> => ({
      type: 'citation',
      attrs: {
        itemKey: c.itemKey,
        evidenceId: c.evidenceId,
        chunkId: c.chunkId,
        pageLabel: c.pageLabel,
        excerpt: c.excerpt,
        unverified,
      },
    });

    if (segments && segments.length > 0) {
      const citeByEvidenceId = new Map<string, ResolvedCitation>();
      citations.forEach((c) => {
        if (c.evidenceId && !citeByEvidenceId.has(c.evidenceId)) {
          citeByEvidenceId.set(c.evidenceId, c);
        }
      });

      const nodes: Array<Record<string, unknown>> = [];
      const matchedItemKeys = new Set<string>();

      for (const seg of segments) {
        const cleanSeg = stripEvidenceTags(seg.text);
        if (!cleanSeg) continue;

        const segCites: ResolvedCitation[] = [];
        const seenInSeg = new Set<string>();
        for (const eid of seg.evidenceIds ?? []) {
          const resolved = citeByEvidenceId.get(eid);
          if (resolved && !seenInSeg.has(resolved.itemKey)) {
            seenInSeg.add(resolved.itemKey);
            matchedItemKeys.add(resolved.itemKey);
            segCites.push(resolved);
          }
        }

        const trailingPunctMatch = cleanSeg.match(/([。！？；.!?]+)$/);
        if (segCites.length > 0 && trailingPunctMatch) {
          const body = cleanSeg.slice(0, -trailingPunctMatch[1]!.length);
          const punct = trailingPunctMatch[1]!;
          if (body) nodes.push({ type: 'text', text: body });
          segCites.forEach((c) => nodes.push(makeCiteNode(c, !seg.verified)));
          nodes.push({ type: 'text', text: punct });
        } else {
          nodes.push({ type: 'text', text: cleanSeg });
          segCites.forEach((c) => nodes.push(makeCiteNode(c, !seg.verified)));
        }
      }

      // Append any remaining resolved citation not referenced by a segment ID
      for (const c of citations) {
        if (!matchedItemKeys.has(c.itemKey)) {
          matchedItemKeys.add(c.itemKey);
          nodes.push(makeCiteNode(c, hasUnverified));
        }
      }

      if (nodes.length > 0) return nodes;
    }

    const clean = stripEvidenceTags(text);
    const nodes: Array<Record<string, unknown>> = clean ? [{ type: 'text', text: clean }] : [];
    const seen = new Set<string>();
    citations.forEach((c) => {
      if (seen.has(c.itemKey)) return;
      seen.add(c.itemKey);
      nodes.push(makeCiteNode(c, hasUnverified));
    });
    return nodes;
  };

  const handleReplaceSelection = (
    text: string,
    citations: ResolvedCitation[],
    hasUnverified: boolean,
    segments?: GroundedSegment[]
  ) => {
    if (!editor || !selectionInfo) return;
    const nodes = buildNodesFromResult(text, citations, hasUnverified, segments);
    editor
      .chain()
      .focus()
      .deleteRange({ from: selectionInfo.from, to: selectionInfo.to })
      .insertContent(nodes)
      .run();
    setSelectionJob(null);
    setSelectionInfo(null);
    showToast('已替换选区内容');
  };

  const handleInsertBelowSelection = (
    text: string,
    citations: ResolvedCitation[],
    hasUnverified: boolean,
    segments?: GroundedSegment[]
  ) => {
    if (!editor || !selectionInfo) return;
    const nodes = buildNodesFromResult(text, citations, hasUnverified, segments);
    editor
      .chain()
      .focus()
      .setTextSelection(selectionInfo.to)
      .insertContent({ type: 'paragraph', attrs: { indent: true }, content: nodes })
      .run();
    setSelectionJob(null);
    setSelectionInfo(null);
    showToast('已插入选区下方');
  };

  // Caret Right-Click Dialog trigger
  const handleEditorContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    // Let user keep normal browser context menu inside modals/inputs
    if ((e.target as HTMLElement).closest('button, input, textarea')) return;
    e.preventDefault();
    setCitationPopover(null);
    setCaretAnchor({ x: e.clientX, y: e.clientY });
  };

  const handleCaretSend = async (prompt: string, mode: GroundingMode) => {
    if (!activeProject || !editor) return;
    const entryId = `turn-${Date.now()}`;
    const newEntry: ChatViewEntry = {
      id: entryId,
      createdAt: new Date().toISOString(),
      mode,
      prompt,
    };
    const pos = editor.state.selection.from;
    const docText = editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n');
    const approxIdx = Math.min(docText.length, pos);
    const cursorContext = docText.slice(Math.max(0, approxIdx - 1200), approxIdx + 1200);

    try {
      const job = await mcpClient.aiStartTask({
        projectId: activeProject.id,
        taskKind: 'caret_chat',
        mode,
        instruction: prompt,
        cursorContext,
        outline,
        model: activeProject.selectedModel,
        activeStyleId: activeProject.styleEnabled ? activeProject.activeStyleId : null,
        styleEnabled: activeProject.styleEnabled,
        styleStrength: activeProject.styleStrength,
        selectedZoteroItemKeys: activeProject.selectedZoteroItemKeys,
        conversationId: activeProject.conversationId,
      });
      setCaretJob(job);
      pollAiJob(
        job.jobId,
        (st) => setCaretJob(st),
        (terminal) => {
          const updatedEntry: ChatViewEntry = {
            ...newEntry,
            result: terminal.result,
            rawText: terminal.result?.plainText,
            citations: terminal.result?.citations,
            modelUsed: terminal.modelUsed,
            cancelled: terminal.status === 'cancelled',
            error: terminal.error,
          };
          setChatEntries((prev) => {
            const next = [...prev, updatedEntry];
            void mcpClient.chatViewSave(activeProject.id, next);
            return next;
          });
          setCaretJob(null);
        }
      );
    } catch (err) {
      showToast(`发送失败：${err instanceof Error ? err.message : '未知错误'}`);
    }
  };

  // Style Upload & Extract
  const handleUploadStyleFile = async (file: File) => {
    if (!activeProject) return;
    try {
      const chunks = await readFileAsChunks(file);
      const uploadId = `style-up-${Date.now()}`;
      for (let i = 0; i < chunks.length; i++) {
        const res = await mcpClient.styleUploadChunk({
          uploadId,
          fileName: file.name,
          chunkIndex: i,
          totalChunks: chunks.length,
          base64Data: chunks[i]!,
          scope: 'project',
          projectId: activeProject.id,
        });
        if (res.completed && res.filePath) {
          setUploadedPaths((prev) => [...prev, res.filePath!]);
          setUploadedLabels((prev) => [...prev, file.name]);
          showToast(`已添加范文：${file.name}`);
        }
      }
    } catch (err) {
      showToast(`上传范文失败：${err instanceof Error ? err.message : '未知错误'}`);
    }
  };

  const handleStartStyleExtract = async (name: string, scope: 'global' | 'project') => {
    if (!activeProject) return;
    try {
      const start = await mcpClient.styleExtractStart({
        name,
        scope,
        projectId: activeProject.id,
        zoteroItemKeys: activeProject.selectedZoteroItemKeys,
        uploadedFilePaths: uploadedPaths,
        model: activeProject.selectedModel,
      });
      setStyleExtractJob({ jobId: start.jobId, status: 'running', elapsedMs: 0 });
      const pollStyle = async () => {
        try {
          const st = await mcpClient.styleExtractPoll(start.jobId);
          setStyleExtractJob(st);
          if (st.status === 'done' && st.style) {
            setStyles((prev) => [st.style!, ...prev]);
            void updateProjectPatch({ activeStyleId: st.style.id, styleEnabled: true });
            showToast(`已提炼文风基因卡《${st.style.name}》`);
            window.setTimeout(() => setStyleExtractJob(null), 500);
            return;
          }
          if (st.status === 'error' || st.status === 'cancelled') {
            showToast(st.error || '文风提炼已中止');
            return;
          }
          window.setTimeout(pollStyle, 500);
        } catch {
          setStyleExtractJob(null);
        }
      };
      window.setTimeout(pollStyle, 450);
    } catch (err) {
      showToast(`提炼文风失败：${err instanceof Error ? err.message : '未知错误'}`);
    }
  };

  const handleUpdateStyle = async (updated: StyleDNA) => {
    setStyles((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    try {
      await mcpClient.styleSave(updated);
    } catch {
      // ignore transient error
    }
  };

  // Zotero handlers
  const handleSyncZotero = async () => {
    setSyncingZotero(true);
    try {
      await mcpClient.zoteroSync();
      await loadZoteroAll();
      showToast('Zotero 本地文献索引已刷新');
    } catch (err) {
      showToast(`刷新失败：${err instanceof Error ? err.message : '未知错误'}`);
    } finally {
      setSyncingZotero(false);
    }
  };

  const handlePickZoteroDir = async () => {
    try {
      const picked = await mcpClient.osPickPath({
        kind: 'folder',
        title: '选择 Zotero 数据目录（包含 zotero.sqlite）',
      });
      if (picked.path && !picked.cancelled) {
        await mcpClient.zoteroSetDir(picked.path);
        await loadZoteroAll();
        showToast('已更新 Zotero 数据目录');
      }
    } catch {
      // Manual path input is already exposed in ZoteroPanel
    }
  };

  // Sidecar retry & compact
  const handleRetrySidecar = async () => {
    setCheckingSidecar(true);
    try {
      const res = await mcpClient.sidecarHealth();
      setSidecarReady(res.ready);
      setSidecarMessage(res.message);
      if (res.ready) showToast('AI 会话桥接已连接');
    } finally {
      setCheckingSidecar(false);
    }
  };

  const handleCompactNow = async () => {
    if (!activeProject) return;
    setCompacting(true);
    setCompactWarning(undefined);
    try {
      const res = await mcpClient.aiCompactNow(activeProject.id);
      const warn = res.warning || res.compactWarning;
      if (warn) setCompactWarning(warn);
      else showToast('已完成永久会话上下文保活压缩');
      if (!warn) {
        setActiveProject((prev) =>
          prev
            ? {
                ...prev,
                turnsSinceLastCompact: 0,
                lastCompactedAt: res.lastCompactedAt || new Date().toISOString(),
              }
            : prev
        );
      }
    } catch (err) {
      setCompactWarning(err instanceof Error ? err.message : '压缩失败');
    } finally {
      setCompacting(false);
    }
  };

  // Scroll sync for active A4 page thumbnail & active outline heading
  const handleCanvasScroll = () => {
    const el = canvasScrollRef.current;
    if (!el || !activeProject) return;
    const scale = normalizeZoomPercent(activeProject.zoom) / 100;
    const stride = A4_PAGE_STRIDE * scale;
    const page = Math.max(
      1,
      Math.min(pageCount, Math.floor((el.scrollTop + stride * 0.32) / stride) + 1)
    );
    if (page !== activePage) setActivePage(page);

    const container = contentMeasureRef.current;
    if (container && outline.length > 0) {
      const scrollerTop = el.getBoundingClientRect().top;
      const headings = Array.from(
        container.querySelectorAll<HTMLElement>(
          '.pw-prosemirror h1, .pw-prosemirror h2, .pw-prosemirror h3, .pw-prosemirror h4'
        )
      );
      let currentIdx = 0;
      for (let i = 0; i < headings.length; i++) {
        if (headings[i]!.getBoundingClientRect().top - scrollerTop <= 140) {
          currentIdx = i;
        }
      }
      const nextId = outline[currentIdx]?.id;
      if (nextId && nextId !== activeHeadingId) setActiveHeadingId(nextId);
    }
  };

  const handleJumpToPage = (pageNum: number) => {
    const el = canvasScrollRef.current;
    if (!el || !activeProject) return;
    const scale = normalizeZoomPercent(activeProject.zoom) / 100;
    const targetTop = (pageNum - 1) * A4_PAGE_STRIDE * scale;
    el.scrollTo({ top: targetTop, behavior: 'smooth' });
    setActivePage(pageNum);
  };

  const handleJumpToHeading = (item: OutlineItem) => {
    const container = contentMeasureRef.current;
    const scrollEl = canvasScrollRef.current;
    if (!container || !scrollEl) return;
    const headings = container.querySelectorAll('.pw-prosemirror h1, .pw-prosemirror h2, .pw-prosemirror h3, .pw-prosemirror h4');
    const target = Array.from(headings).find(
      (h) => (h.textContent || '').trim() === item.text.trim()
    ) as HTMLElement | undefined;
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  const activeStyleName = activeProject?.styleEnabled
    ? styles.find((s) => s.id === activeProject.activeStyleId)?.name
    : undefined;

  if (!activeProject) {
    return (
      <div
        className="pw-app"
        style={{ alignItems: 'center', justifyContent: 'center', color: 'var(--pw-text-secondary)' }}
      >
        正在加载论文工作台…
      </div>
    );
  }

  return (
    <div className="pw-app">
      {/* Hidden file input fallback for .docx import */}
      <input
        ref={docxInputRef}
        type="file"
        accept=".docx"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleDocxFileInput(f);
          e.target.value = '';
        }}
      />

      {/* 48px Editorial Frosted Top Toolbar */}
      <TopBar
        activeProject={activeProject}
        projects={projects}
        wordCount={wordCount}
        theme={activeTheme}
        chromeGlassTone={chromeGlassTone}
        leftOpen={leftOpen}
        rightOpen={rightOpen}
        editor={editor}
        previewMode={mcpClient.isPreview()}
        saveStatus={saveStatus}
        onSelectProject={(id) => void handleSelectProject(id)}
        onCreateProject={(name) => void handleCreateProject(name)}
        onRenameProject={(id, name) => void handleRenameProject(id, name)}
        onDeleteProject={(id) => void handleDeleteProject(id)}
        onImportDocx={() => void handleImportDocx()}
        onExportDocx={() => void handleExportDocx()}
        onInsertInlineMath={() => {
          editor?.chain().focus().insertContent({ type: 'mathInline', attrs: { latex: '\\alpha_1 x_i' } }).run();
        }}
        onInsertBlockMath={() => {
          editor?.chain().focus().insertContent({ type: 'mathBlock', attrs: { latex: 'Y_{it} = \\alpha_0 + \\beta_1 X_{it} + \\varepsilon_{it}' } }).run();
        }}
        onOpenInsertCitation={() => setInsertCitationOpen(true)}
        onToggleLeft={() => {
          setLeftOpen((prev) => {
            const next = !prev;
            if (next && isNarrow) setRightOpen(false);
            return next;
          });
        }}
        onToggleRight={() => {
          setRightOpen((prev) => {
            const next = !prev;
            if (next && isNarrow) setLeftOpen(false);
            return next;
          });
        }}
        onChangeTheme={(patch) => void updateProjectPatch({ theme: { ...activeTheme, ...patch } })}
      />

      {/* Main 3-Column Word Workbench (sidebars become glass slide-over drawers <= 1120px) */}
      <div className="pw-workspace">
        {isNarrow && (leftOpen || rightOpen) && (
          <div
            className="pw-drawer-backdrop"
            onClick={() => {
              setLeftOpen(false);
              setRightOpen(false);
            }}
            aria-hidden="true"
          />
        )}
        <LeftPanel
          open={leftOpen}
          pageSnippets={pageSnippets}
          activePage={activePage}
          outline={outline}
          activeHeadingId={activeHeadingId ?? outline[0]?.id}
          onJumpToPage={(pageNum) => {
            handleJumpToPage(pageNum);
            if (isNarrow) setLeftOpen(false);
          }}
          onJumpToHeading={(item) => {
            setActiveHeadingId(item.id);
            handleJumpToHeading(item);
            if (isNarrow) setLeftOpen(false);
          }}
        />

        <PaperCanvas
          editor={editor}
          projectName={activeProject.name}
          pageCount={pageCount}
          zoom={normalizeZoomPercent(activeProject.zoom ?? DEFAULT_ZOOM_PERCENT)}
          citationStyle={activeCitationStyle}
          zoomGlassTone={chromeGlassTone}
          bibliography={bibliographyData.entries}
          scrollRef={canvasScrollRef}
          contentMeasureRef={contentMeasureRef}
          flowStyleRef={flowStyleRef}
          onZoomChange={(z) => void updateProjectPatch({ zoom: normalizeZoomPercent(z) })}
          onChangeCitationStyle={(s) => void updateProjectPatch({ citationStyle: s })}
          onReferenceClick={(itemKey, rect) => void openCitationSource(itemKey, rect)}
          onScroll={handleCanvasScroll}
          onContextMenuInEditor={handleEditorContextMenu}
        />

        <RightPanel
          open={rightOpen}
          styles={styles}
          activeStyleId={activeProject.activeStyleId}
          styleEnabled={activeProject.styleEnabled}
          styleStrength={activeProject.styleStrength}
          extractJob={styleExtractJob}
          uploadedLabels={uploadedLabels}
          zoteroStatus={zoteroStatus}
          collections={collections}
          zoteroItems={zoteroItems}
          selectedZoteroKeys={activeProject.selectedZoteroItemKeys}
          syncingZotero={syncingZotero}
          onSelectStyle={(id) => void updateProjectPatch({ activeStyleId: id })}
          onToggleStyleEnabled={(enabled) => void updateProjectPatch({ styleEnabled: enabled })}
          onChangeStyleStrength={(strength: StyleStrength) =>
            void updateProjectPatch({ styleStrength: strength })
          }
          onUpdateStyle={(st) => void handleUpdateStyle(st)}
          onUploadStyleFile={handleUploadStyleFile}
          onStartStyleExtract={(name, scope) => void handleStartStyleExtract(name, scope)}
          onToggleZoteroItem={(itemKey) => {
            const set = new Set(activeProject.selectedZoteroItemKeys);
            if (set.has(itemKey)) set.delete(itemKey);
            else set.add(itemKey);
            void updateProjectPatch({ selectedZoteroItemKeys: Array.from(set) });
          }}
          onSetSelectedZoteroItems={(keys) =>
            void updateProjectPatch({ selectedZoteroItemKeys: keys })
          }
          onSyncZotero={() => void handleSyncZotero()}
          onPickZoteroDir={() => void handlePickZoteroDir()}
          onSetManualZoteroDir={(dir) => {
            void mcpClient.zoteroSetDir(dir).then(() => loadZoteroAll());
            showToast('已应用自定义 Zotero 目录');
          }}
        />
      </div>

      {/* ONLY persistent AI chrome: Bottom-Left Qyin Liquid Glass Model Capsule */}
      <ModelCapsule
        project={activeProject}
        modelCatalog={modelCatalog}
        glassTone={chromeGlassTone}
        sidecarReady={sidecarReady}
        sidecarMessage={sidecarMessage}
        checkingSidecar={checkingSidecar}
        compacting={compacting}
        compactWarning={compactWarning}
        onRetrySidecar={() => void handleRetrySidecar()}
        onSelectModel={(modelId) => {
          void updateProjectPatch({ selectedModel: modelId });
          showToast(`已切换模型：${modelId}`);
        }}
        onAddCustomModel={(id) => {
          if (modelCatalog.some((m) => m.id === id)) return;
          const opt: ModelOption = { id, label: id, shortLabel: id, group: 'custom' };
          setModelCatalog((prev) => [...prev, opt]);
          if (settings) {
            const nextCustom = [...settings.customModels, opt];
            setSettings({ ...settings, customModels: nextCustom });
            void mcpClient.settingsUpdate({ customModels: nextCustom });
          }
        }}
        onCompactNow={() => void handleCompactNow()}
      />

      {/* Selection Floating Liquid Glass Optimization Bar */}
      {selectionInfo && !caretAnchor && (
        <SelectionAiBar
          selectedText={selectionInfo.text}
          selectionRect={selectionInfo.rect}
          job={selectionJob}
          glassTone={paperGlassTone}
          modelCatalog={modelCatalog}
          activeZoteroCount={activeProject.selectedZoteroItemKeys.length}
          activeStyleName={activeStyleName}
          onTrigger={(kind, mode, inst) => void triggerSelectionAi(kind, mode, inst)}
          onCancelJob={() => {
            if (selectionJob?.jobId) void mcpClient.aiCancelJob(selectionJob.jobId);
            setSelectionJob(null);
          }}
          onReplace={handleReplaceSelection}
          onInsertBelow={handleInsertBelowSelection}
          onRetry={() => {
            const last = lastSelectionReqRef.current;
            if (last) void triggerSelectionAi(last.kind, last.mode, last.instruction);
          }}
          onClose={() => {
            setSelectionJob(null);
            setSelectionInfo(null);
          }}
          onInspectCitation={(cite, rect) =>
            void openCitationSource(cite.itemKey, rect, {
              pageLabel: cite.pageLabel,
              excerpt: cite.excerpt,
            })
          }
        />
      )}

      {/* Caret Right-Click Minimal Liquid Glass Floating Dialog */}
      {caretAnchor && (
        <CaretContextDialog
          anchor={caretAnchor}
          entries={chatEntries}
          job={caretJob}
          glassTone={paperGlassTone}
          activeZoteroCount={activeProject.selectedZoteroItemKeys.length}
          activeStyleName={activeStyleName}
          onCut={() => {
            document.execCommand('cut');
            setCaretAnchor(null);
          }}
          onCopy={() => {
            document.execCommand('copy');
            setCaretAnchor(null);
          }}
          onPaste={() => {
            void navigator.clipboard.readText().then((txt) => {
              if (txt) editor?.chain().focus().insertContent(txt).run();
            });
            setCaretAnchor(null);
          }}
          onSend={(prompt, mode) => void handleCaretSend(prompt, mode)}
          onCancelJob={() => {
            if (caretJob?.jobId) void mcpClient.aiCancelJob(caretJob.jobId);
            setCaretJob(null);
          }}
          onInsertAtCursor={(text, cites, segments) => {
            if (!editor) return;
            const nodes = buildNodesFromResult(text, cites, false, segments);
            editor.chain().focus().insertContent(nodes).run();
            showToast('已插入到光标处');
          }}
          onCopyText={(text) => {
            void navigator.clipboard.writeText(text);
            showToast('已复制到剪贴板');
          }}
          onInspectCitation={(cite, rect) =>
            void openCitationSource(cite.itemKey, rect, {
              pageLabel: cite.pageLabel,
              excerpt: cite.excerpt,
            })
          }
          onClose={() => setCaretAnchor(null)}
        />
      )}

      {/* Liquid Glass Verbatim Zotero Quote Popover */}
      {citationPopover && (
        <CitationPopover
          data={citationPopover}
          glassTone={paperGlassTone}
          onClose={() => setCitationPopover(null)}
          onCopy={(txt) => {
            void navigator.clipboard.writeText(txt);
            showToast('已复制到剪贴板');
          }}
        />
      )}

      {/* KaTeX LaTeX Edit Popover */}
      {mathPopover && (
        <MathEditPopover
          kind={mathPopover.kind}
          initialLatex={mathPopover.latex}
          rect={mathPopover.rect}
          glassTone={paperGlassTone}
          onSave={(latex) => {
            if (editor && mathPopover.pos >= 0) {
              editor
                .chain()
                .focus()
                .setNodeSelection(mathPopover.pos)
                .updateAttributes(mathPopover.kind === 'block' ? 'mathBlock' : 'mathInline', {
                  latex,
                })
                .run();
            }
            setMathPopover(null);
          }}
          onClose={() => setMathPopover(null)}
        />
      )}

      {/* Manual Insert Citation Modal (adapts glass polarity to the A4 paper behind it) */}
      {insertCitationOpen && (
        <InsertCitationModal
          items={zoteroItems}
          glassTone={paperGlassTone}
          onInsert={(item) => {
            editor
              ?.chain()
              .focus()
              .insertContent({
                type: 'citation',
                attrs: {
                  itemKey: item.key,
                  excerpt: item.abstractNote,
                },
              })
              .run();
            showToast(`已插入引文：${item.title.slice(0, 16)}…`);
          }}
          onClose={() => setInsertCitationOpen(false)}
        />
      )}

      {/* Transient Liquid Glass Toast (uses chromeGlassTone so it never splits across dark desk/bright paper) */}
      {toast && (
        <div
          className="pw-toast liquid-glass-pill animate-float-in-up origin-top"
          data-glass-tone={chromeGlassTone}
          role="status"
        >
          {toast}
        </div>
      )}
    </div>
  );
};
