/**
 * Single source of truth for all shared types, constants, Sidecar endpoints,
 * and MCP tool contracts in `agy-paper-workbench`.
 */

export const PLUGIN_ID = 'agy-paper-workbench' as const;
export const PLUGIN_DISPLAY_NAME = '论文工作台' as const;
export const MCP_APP_RESOURCE_URI = 'ui://paper-workbench/app.html' as const;
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app' as const;

export const GROUNDING_JSON_START = '<<<PW_JSON_START>>>' as const;
export const GROUNDING_JSON_END = '<<<PW_JSON_END>>>' as const;

export type ThemeMode = 'ivory' | 'host';
export type PaperTint = 'white' | 'warm' | 'dark';

export interface ThemeConfig {
  mode: ThemeMode;
  paperTint: PaperTint;
}

export const DEFAULT_THEME_CONFIG: ThemeConfig = {
  mode: 'ivory',
  paperTint: 'white',
};

export type CitationStyle = 'sequential' | 'author-year';
export type GroundingMode = 'library' | 'manuscript';
export type StyleStrength = 'light' | 'standard' | 'strict';

export type DocFontFamily =
  | 'SimSun'
  | 'SimHei'
  | 'FangSong'
  | 'KaiTi'
  | 'Times New Roman';

export type AiTaskKind =
  | 'selection_cited_rewrite'
  | 'selection_style'
  | 'selection_logic'
  | 'selection_condense'
  | 'selection_expand'
  | 'selection_custom'
  | 'caret_chat'
  | 'style_extract';

export type ModelGroup = 'flagship' | 'balanced' | 'partner' | 'alias' | 'custom';

export interface ModelOption {
  id: string;
  label: string;
  shortLabel: string;
  group: ModelGroup;
  description?: string;
}

export const DEFAULT_MODEL_ID = 'gemini-4-neon-xhigh' as const;

export const DEFAULT_MODEL_CATALOG: readonly ModelOption[] = [
  {
    id: 'gemini-4-neon-xhigh',
    label: 'Gemini 4 Neon · Extra',
    shortLabel: 'Neon · Extra',
    group: 'flagship',
    description: '深度学术推理与严谨文献核对（推荐）',
  },
  {
    id: 'gemini-4-neon-high',
    label: 'Gemini 4 Neon · High',
    shortLabel: 'Neon · High',
    group: 'flagship',
    description: '高质量论证构建与长段润色',
  },
  {
    id: 'gemini-4-neon-medium',
    label: 'Gemini 4 Neon · Medium',
    shortLabel: 'Neon · Med',
    group: 'flagship',
    description: '兼顾质量与响应速度',
  },
  {
    id: 'gemini-4-neon-low',
    label: 'Gemini 4 Neon · Low',
    shortLabel: 'Neon · Low',
    group: 'balanced',
    description: '轻量快速改写与凝练',
  },
  {
    id: 'gemini-4-carbon-high',
    label: 'Gemini 4 Carbon · High',
    shortLabel: 'Carbon · High',
    group: 'flagship',
    description: '复杂理论推演与章节结构审校',
  },
  {
    id: 'gemini-4-carbon-medium',
    label: 'Gemini 4 Carbon · Medium',
    shortLabel: 'Carbon · Med',
    group: 'balanced',
    description: '均衡日常学术写作',
  },
  {
    id: 'gemini-4-hydrogen-high',
    label: 'Gemini 4 Hydrogen · High',
    shortLabel: 'Hydrogen · High',
    group: 'balanced',
    description: '高速中文行文与逻辑检查',
  },
  {
    id: 'gemini-helium-high',
    label: 'Gemini Helium · High',
    shortLabel: 'Helium · High',
    group: 'balanced',
    description: '敏捷响应的轻量学术助手',
  },
  {
    id: 'claude-sonnet',
    label: 'Claude Sonnet（合作模型）',
    shortLabel: 'Claude Sonnet',
    group: 'partner',
    description: '可选合作模型（视账号套餐权限）',
  },
  {
    id: 'pro',
    label: '通用档位 · pro',
    shortLabel: 'pro',
    group: 'alias',
    description: '自动映射至当前账号旗舰档位',
  },
  {
    id: 'flash',
    label: '通用档位 · flash',
    shortLabel: 'flash',
    group: 'alias',
    description: '自动映射至当前账号高速档位',
  },
  {
    id: 'flash_lite',
    label: '通用档位 · flash_lite',
    shortLabel: 'flash_lite',
    group: 'alias',
    description: '自动映射至当前账号极速轻量档位',
  },
] as const;

export interface TipTapMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface TipTapNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: TipTapNode[];
  marks?: TipTapMark[];
  text?: string;
}

export type DocumentJson = TipTapNode;

export interface OutlineItem {
  id: string;
  level: 1 | 2 | 3 | 4;
  text: string;
  charCount: number;
  position: number;
}

export interface CitationNodeAttrs {
  itemKey: string;
  evidenceId?: string;
  chunkId?: string;
  pageLabel?: string;
  excerpt?: string;
  unverified?: boolean;
}

export interface ProjectMeta {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  wordCount: number;
  conversationId: string | null;
  selectedModel: string;
  citationStyle: CitationStyle;
  turnsSinceLastCompact: number;
  lastCompactedAt: string | null;
  activeStyleId: string | null;
  styleEnabled: boolean;
  styleStrength: StyleStrength;
  selectedZoteroItemKeys: string[];
  selectedZoteroCollectionKeys: string[];
  theme: ThemeConfig;
  zoom: number;
}

export interface DocumentState {
  projectId: string;
  content: DocumentJson;
  updatedAt: string;
  wordCount: number;
  version: number;
  outline?: OutlineItem[];
}

export interface ProjectSnapshotMeta {
  id: string;
  createdAt: string;
  wordCount: number;
  reason?: string;
}

export interface GlobalSettings {
  lastProjectId: string | null;
  styleAnalysisConversationId: string | null;
  styleTurnsSinceLastCompact: number;
  styleLastCompactedAt: string | null;
  zoteroDataDirOverride: string | null;
  customModels: ModelOption[];
  defaultTheme: ThemeConfig;
}

export type ZoteroItemType =
  | 'journalArticle'
  | 'book'
  | 'bookSection'
  | 'conferencePaper'
  | 'thesis'
  | 'report'
  | 'webpage'
  | 'preprint'
  | 'other';

export interface ZoteroCreator {
  firstName?: string;
  lastName?: string;
  name?: string;
  creatorType: 'author' | 'translator' | 'editor' | 'contributor' | string;
}

export interface ZoteroAttachmentSummary {
  key: string;
  contentType: string;
  path: string | null;
  title?: string;
  exists: boolean;
}

export interface ZoteroCollectionNode {
  key: string;
  name: string;
  parentKey: string | null;
  itemCount: number;
  totalItemCount: number;
  children: ZoteroCollectionNode[];
  itemKeys: string[];
}

export interface ZoteroItemRecord {
  key: string;
  itemType: ZoteroItemType;
  title: string;
  authors: ZoteroCreator[];
  translators?: ZoteroCreator[];
  year?: string;
  publication?: string;
  conferenceName?: string;
  publisher?: string;
  place?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  doi?: string;
  url?: string;
  accessDate?: string;
  abstractNote?: string;
  language?: string;
  collectionKeys: string[];
  attachments: ZoteroAttachmentSummary[];
  indexedChunkCount: number;
  hasNotes: boolean;
  hasAnnotations: boolean;
}

export type ZoteroChunkSourceType =
  | 'pdf'
  | 'note'
  | 'annotation'
  | 'abstract'
  | 'metadata';

export interface ZoteroEvidenceChunk {
  chunkId: string;
  evidenceId?: string;
  itemKey: string;
  attachmentKey?: string;
  sourceType: ZoteroChunkSourceType;
  pageNumber?: number;
  pageLabel?: string;
  charOffset?: number;
  text: string;
  score?: number;
  annotationComment?: string;
  itemTitle?: string;
  authorsLabel?: string;
  year?: string;
  doi?: string;
}

export interface ZoteroStatus {
  found: boolean;
  dataDir: string | null;
  detectedSource: 'override' | 'prefs' | 'default' | 'none';
  baseAttachmentPath?: string | null;
  collectionCount: number;
  itemCount: number;
  indexedItemCount: number;
  indexedChunkCount: number;
  lastSyncedAt: string | null;
  error?: string;
  candidateDirs?: string[];
}

export interface DiscourseMarkerStat {
  word: string;
  count: number;
}

export interface PunctuationProfile {
  commaPer100: number;
  semicolonPer100: number;
  colonPer100: number;
  dashPer100: number;
  parenPer100: number;
}

export type VoiceSignature =
  | 'impersonal'
  | 'benwen'
  | 'benyanjiu'
  | 'bizhe'
  | 'mixed';

export type StyleExemplarRole =
  | 'intro'
  | 'literature'
  | 'theory'
  | 'empirical'
  | 'conclusion'
  | 'general';

export interface StyleExemplarParagraph {
  id: string;
  text: string;
  role: StyleExemplarRole;
  charCount: number;
  sentenceCount: number;
  sourceLabel: string;
}

export interface StyleFidelityReport {
  score: number;
  passed: boolean;
  aiClicheHits: string[];
  lengthDeltaChars: number;
  cadenceDelta: number;
  deParticleDelta: number;
  driftedSentences: string[];
  calibrated: boolean;
  summary: string;
}

export interface CadenceStats {
  sentenceCount: number;
  clauseCount: number;
  charCount: number;
  paragraphCount: number;
  meanSentenceLen: number;
  medianSentenceLen: number;
  p90SentenceLen: number;
  meanClauseLen: number;
  shortRatio: number; // < 15 chars
  mediumRatio: number; // 15–35 chars
  longRatio: number; // > 35 chars
  alternationScore: number; // adjacent sentence bucket change rate (0..1)
  discourseMarkers: DiscourseMarkerStat[];
  perspectiveStats: {
    firstPersonSingular: number;
    firstPersonPluralOrPaper: number;
    impersonalRatio: number;
  };
  // Deep stylometry extensions (optional for backwards compatibility)
  sentenceLengthStdDev?: number;
  shortToLongTransitionRate?: number;
  avgSentencesPerParagraph?: number;
  deParticlePer100Chars?: number;
  punctuationProfile?: PunctuationProfile;
  hedgingMarkers?: string[];
  voiceSignature?: VoiceSignature;
  aiClicheBlacklist?: string[];
}

export type StyleMetrics = CadenceStats;

export interface StyleSampleRef {
  id: string;
  source: 'zotero' | 'upload';
  label: string;
  itemKey?: string;
  filePath?: string;
  charCount: number;
  addedAt: string;
}

export interface StyleDNA {
  id: string;
  name: string;
  scope: 'global' | 'project';
  projectId?: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
  samples: StyleSampleRef[];
  stats: CadenceStats;
  lexicalPreferences: string[];
  lexicalAvoidances: string[];
  rhythmRules: string[];
  reasoningChain: string[];
  rawSummary?: string;
  // Deep stylometry & anti-drift fields (optional for backwards compatibility)
  exemplars?: StyleExemplarParagraph[];
  sentenceOpeners?: string[];
  antiPatterns?: string[];
}

export type SegmentRelation = 'direct_quote' | 'paraphrase' | 'manuscript_only';

export interface GroundedSegment {
  text: string;
  relation: SegmentRelation;
  evidenceIds: string[];
  verified: boolean;
  warning?: string;
  invalidEvidenceIds?: string[];
}

export interface ResolvedCitation {
  evidenceId: string;
  chunkId: string;
  itemKey: string;
  title: string;
  authorsLabel: string;
  year?: string;
  pageLabel?: string;
  sourceType: ZoteroChunkSourceType;
  excerpt: string;
  inlineLabel: string;
  bibliographyEntry: string;
  item: ZoteroItemRecord;
}

export interface AiStructuredPayload {
  grounded: boolean;
  segments: GroundedSegment[];
  missingEvidenceReason?: string;
  closestEvidenceIds?: string[];
  closestEvidence?: ZoteroEvidenceChunk[];
  repairedOnce?: boolean;
  hasUnverifiedSegments?: boolean;
  citations?: ResolvedCitation[];
  styleFidelity?: StyleFidelityReport;
  plainText: string;
}

export type AiResultPayload = AiStructuredPayload;

export type AiJobPhase =
  | 'queued'
  | 'draining_previous'
  | 'compacting'
  | 'running'
  | 'validating'
  | 'retrying'
  | 'done'
  | 'cancelled'
  | 'error';

export interface AiJobRequest {
  projectId: string;
  taskKind: AiTaskKind;
  mode: GroundingMode;
  instruction: string;
  selectedText?: string;
  contextBefore?: string;
  contextAfter?: string;
  outline?: OutlineItem[];
  cursorContext?: string;
  documentExcerpt?: string;
  model?: string;
  activeStyleId?: string | null;
  styleEnabled?: boolean;
  styleStrength?: StyleStrength;
  selectedZoteroItemKeys?: string[];
  conversationId?: string | null;
}

export interface AiJobStatus {
  jobId: string;
  projectId: string;
  conversationId?: string | null;
  status: AiJobPhase;
  elapsedMs: number;
  modelRequested: string;
  modelUsed?: string;
  retryCount?: number;
  queueNote?: string;
  result?: AiStructuredPayload;
  error?: string;
  warnings?: string[];
  compactWarning?: string;
  createdAt: string;
  updatedAt: string;
  turnsSinceLastCompact?: number;
}

export interface StyleExtractJobStatus {
  jobId: string;
  status: AiJobPhase;
  elapsedMs: number;
  style?: StyleDNA;
  error?: string;
  modelUsed?: string;
  conversationId?: string | null;
}

export interface ChatViewEntry {
  id: string;
  createdAt: string;
  mode: GroundingMode;
  prompt: string;
  result?: AiStructuredPayload;
  rawText?: string;
  modelUsed?: string;
  cancelled?: boolean;
  error?: string;
  citations?: ResolvedCitation[];
}

/* -------------------------------------------------------------------------- */
/* Sidecar Bridge HTTP Contract                                               */
/* -------------------------------------------------------------------------- */

export interface BridgeFileInfo {
  port: number;
  token: string;
  pid: number;
  startedAt: string;
}

export const SIDECAR_ENDPOINTS = {
  health: '/health',
  sessionAsk: '/session/ask',
  sessionCompact: '/session/compact',
  jobStatus: '/jobs/:jobId',
  jobCancel: '/jobs/:jobId/cancel',
} as const;

export type SidecarBridgeEndpoints = typeof SIDECAR_ENDPOINTS;

export interface SidecarHealthResponse {
  ok: true;
  pid: number;
  startedAt: string;
  agentapiAvailable: boolean;
  agentapiPath: string | null;
  activeJobCount: number;
  uptimeMs: number;
}

export interface SidecarAskRequest {
  conversationId?: string | null;
  title?: string;
  model: string;
  prompt: string;
}

export interface SidecarAskResponse {
  jobId: string;
  conversationId: string | null;
  status: 'queued' | 'draining_previous' | 'running';
  queueNote?: string;
}

export interface SidecarCompactRequest {
  conversationId: string;
}

export interface SidecarCompactResponse {
  jobId: string;
  conversationId: string;
  status: 'queued' | 'draining_previous' | 'compacting';
}

export type SidecarJobState =
  | 'queued'
  | 'draining_previous'
  | 'compacting'
  | 'running'
  | 'done'
  | 'cancelled'
  | 'error';

export interface SidecarJobResponse {
  jobId: string;
  conversationId: string | null;
  kind: 'ask' | 'compact';
  status: SidecarJobState;
  elapsedMs: number;
  content?: string;
  modelUsed?: string;
  stepIndex?: number;
  error?: string;
  compactWarning?: string;
  queueNote?: string;
}

export interface SidecarCancelResponse {
  jobId: string;
  status: 'cancelled';
  draining: boolean;
}

/* -------------------------------------------------------------------------- */
/* MCP Tool Names & Argument / Result Contracts                               */
/* -------------------------------------------------------------------------- */

export const MCP_TOOL_NAMES = {
  // Entrypoint tool (model + app, global sidebar entrypoint)
  openPaperWorkbench: 'open_paper_workbench',

  // Project lifecycle (app-only)
  projectList: 'project_list',
  projectCreate: 'project_create',
  projectUpdate: 'project_update',
  projectDelete: 'project_delete',
  projectSwitch: 'project_switch',

  // Global settings (app-only)
  settingsGet: 'settings_get',
  settingsUpdate: 'settings_update',

  // Document & chat view persistence (app-only)
  docLoad: 'doc_load',
  docSave: 'doc_save',
  docSnapshotsList: 'doc_snapshots_list',
  docSnapshotRestore: 'doc_snapshot_restore',
  chatViewLoad: 'chat_view_load',
  chatViewSave: 'chat_view_save',

  // Citation & GB/T 7714 helpers (app-only)
  citationResolve: 'citation_resolve',
  bibliographyFormat: 'bibliography_format',

  // Zotero local library & FTS5 engine (app-only)
  zoteroStatus: 'zotero_status',
  zoteroSync: 'zotero_sync',
  zoteroTree: 'zotero_tree',
  zoteroItemsList: 'zotero_items_list',
  zoteroSearch: 'zotero_search',
  zoteroItemDetail: 'zotero_item_detail',
  zoteroSetDir: 'zotero_set_dir',

  // Style DNA engine (app-only)
  styleList: 'style_list',
  styleSave: 'style_save',
  styleDelete: 'style_delete',
  styleUploadChunk: 'style_upload_chunk',
  styleExtractStart: 'style_extract_start',
  styleExtractPoll: 'style_extract_poll',

  // Sidecar bridge & AI orchestration (app-only)
  sidecarHealth: 'sidecar_health',
  aiStartTask: 'ai_start_task',
  aiPollJob: 'ai_poll_job',
  aiCancelJob: 'ai_cancel_job',
  aiCompactNow: 'ai_compact_now',

  // DOCX import/export & native OS dialog helpers (app-only)
  docxImport: 'docx_import',
  docxImportChunk: 'docx_import_chunk',
  docxExport: 'docx_export',
  osPickPath: 'os_pick_path',
  osRevealPath: 'os_reveal_path',
} as const;

export type McpToolName = (typeof MCP_TOOL_NAMES)[keyof typeof MCP_TOOL_NAMES];

/** Keep `open_paper_workbench` response compact (< 50 KB). */
export interface OpenWorkbenchResult {
  activeProject: ProjectMeta;
  projects: ProjectMeta[];
  settings: GlobalSettings;
  modelCatalog: ModelOption[];
  zoteroStatus: ZoteroStatus;
  sidecarReady: boolean;
  sidecarMessage?: string;
  compactTriggered: boolean;
  compactJobId?: string | null;
  documentWordCount: number;
}

export interface ProjectListResult {
  projects: ProjectMeta[];
  lastProjectId: string | null;
}

export interface ProjectCreateArgs {
  name: string;
  citationStyle?: CitationStyle;
  selectedModel?: string;
  template?: 'blank' | 'chinese-paper';
}

export interface ProjectUpdateArgs {
  projectId: string;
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
  >;
}

export interface ProjectSwitchResult {
  project: ProjectMeta;
  compactTriggered: boolean;
  compactJobId?: string | null;
  documentWordCount: number;
}

export interface DocLoadResult {
  document: DocumentState;
  snapshots: ProjectSnapshotMeta[];
}

export interface DocSaveArgs {
  projectId: string;
  content: DocumentJson;
  version?: number;
  createSnapshot?: boolean;
  snapshotReason?: string;
}

export interface DocSaveResult {
  projectId: string;
  updatedAt: string;
  wordCount: number;
  version: number;
  snapshotId?: string;
}

export interface CitationResolveArgs {
  itemKeys: string[];
  citationStyle: CitationStyle;
  pageLabels?: Record<string, string>;
}

export interface CitationResolveResult {
  items: ZoteroItemRecord[];
  evidence: Record<string, ZoteroEvidenceChunk[]>;
  missingItemKeys: string[];
}

export interface BibliographyFormatArgs {
  itemKeys: string[];
  citationStyle: CitationStyle;
  pageLabels?: Record<string, string>;
}

export interface BibliographyFormatResult {
  style: CitationStyle;
  inlineLabels: Record<string, string>;
  entries: Array<{
    itemKey: string;
    index: number;
    marker: string;
    text: string;
  }>;
}

export interface ZoteroTreeResult {
  status: ZoteroStatus;
  collections: ZoteroCollectionNode[];
  unfiledItemKeys: string[];
}

export interface ZoteroItemsListArgs {
  collectionKey?: string;
  query?: string;
  offset?: number;
  limit?: number;
}

export interface ZoteroItemsListResult {
  items: ZoteroItemRecord[];
  total: number;
  offset: number;
  limit: number;
}

export interface ZoteroSearchArgs {
  query: string;
  itemKeys?: string[];
  topK?: number;
}

export interface ZoteroSearchResult {
  query: string;
  chunks: ZoteroEvidenceChunk[];
  totalScannedItems: number;
}

export interface ZoteroItemDetailResult {
  item: ZoteroItemRecord | null;
  chunks: ZoteroEvidenceChunk[];
}

export interface StyleListResult {
  globalStyles: StyleDNA[];
  projectStyles: StyleDNA[];
}

export interface StyleUploadChunkArgs {
  uploadId: string;
  fileName: string;
  chunkIndex: number;
  totalChunks: number;
  base64Data: string;
  scope: 'global' | 'project';
  projectId?: string;
}

export interface StyleUploadChunkResult {
  uploadId: string;
  completed: boolean;
  filePath?: string;
  fileName?: string;
  charCount?: number;
  extractedPreview?: string;
}

export interface StyleExtractStartArgs {
  name: string;
  scope: 'global' | 'project';
  projectId?: string;
  zoteroItemKeys?: string[];
  uploadedFilePaths?: string[];
  model?: string;
}

export interface StyleExtractStartResult {
  jobId: string;
  stats: CadenceStats;
  sampleCount: number;
}

export interface SidecarHealthCheckResult {
  ready: boolean;
  message?: string;
  health?: SidecarHealthResponse;
}

export interface DocxImportArgs {
  projectId: string;
  filePath: string;
  replaceDocument?: boolean;
}

export interface DocxImportChunkArgs {
  projectId: string;
  uploadId: string;
  fileName: string;
  chunkIndex: number;
  totalChunks: number;
  base64Data: string;
  replaceDocument?: boolean;
}

export interface DocxImportResult {
  completed: boolean;
  uploadId?: string;
  content?: DocumentJson;
  wordCount?: number;
  warnings?: string[];
}

export interface DocxExportArgs {
  projectId: string;
  outputPath?: string;
  includeBibliography?: boolean;
  citationStyle?: CitationStyle;
}

export interface DocxExportResult {
  filePath: string;
  byteSize: number;
  formulaCount: number;
  ommlConvertedCount: number;
  ommlFallbackCount: number;
  citationCount: number;
  warnings: string[];
}

export interface OsPickPathArgs {
  kind: 'folder' | 'open_file' | 'save_file';
  title?: string;
  defaultPath?: string;
  defaultFileName?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface OsPickPathResult {
  cancelled: boolean;
  path: string | null;
  fallbackRequired?: boolean;
  error?: string;
}

export interface OsRevealPathArgs {
  path: string;
}

export interface OsRevealPathResult {
  ok: boolean;
  error?: string;
}
