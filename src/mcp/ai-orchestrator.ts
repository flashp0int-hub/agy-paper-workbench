/**
 * AI Grounding Orchestrator:
 * - Permanent per-project Antigravity conversation reuse via Sidecar
 * - Auto `/compact` on open/switch when `turnsSinceLastCompact > 0`
 * - Live H1-H4 outline + ±1500 char window + top-K `[E1..Ek]` Zotero evidence
 * - Recency-anchored dynamic author exemplar injection (`retrieveStyleExemplars`)
 * - Long-text sliding-window anti-drift (`splitLongSelectionIntoChunks` > 650 chars
 *   with `extractTailSentences` cadence carryover across chunks)
 * - Type A `文献库藏` vs Type B `仅基于本稿` strict zero-fabrication post-validator
 *   with 1 automatic strict repair retry
 * - Deterministic Style Fidelity Gate (`scoreStyleFidelity`) + 1 surgical style
 *   calibration pass that strictly preserves `[E1..Ek]` grounding!
 * - SQLite-only GB/T 7714 citation resolution
 */

import crypto from 'node:crypto';
import {
  extractTailSentences,
  scoreStyleFidelity,
  splitLongSelectionIntoChunks,
} from '../shared/chinese-style';
import {
  formatAuthorsLabel,
  orderAndFormatBibliography,
} from '../shared/gbt7714';
import {
  buildGroundedPrompt,
  buildStrictRepairPrompt,
  buildStyleCalibrationPrompt,
  parseGroundedResponse,
  validateGrounding,
} from '../shared/grounding';
import {
  DEFAULT_MODEL_ID,
  type AiJobPhase,
  type AiJobRequest,
  type AiJobStatus,
  type AiStructuredPayload,
  type CitationStyle,
  type GroundedSegment,
  type OutlineItem,
  type ResolvedCitation,
  type StyleDNA,
  type StyleExemplarParagraph,
  type StyleFidelityReport,
  type StyleStrength,
  type ZoteroEvidenceChunk,
} from '../shared/types';
import { extractOutline, ProjectStore } from './project-store';
import { SidecarClient } from './sidecar-client';
import { ZoteroEngine } from './zotero-engine';

const DEFAULT_TOP_K = 8;
const LONG_SELECTION_THRESHOLD = 650;
const CHUNK_TARGET_CHARS = 520;

export type StyleExemplarRetriever = (
  styleId: string,
  queryText: string,
  sectionHeading?: string,
  limit?: number,
  projectId?: string
) => StyleExemplarParagraph[];

interface ChunkState {
  index: number;
  text: string;
  originalPrompt: string;
  evidenceWithIds: ZoteroEvidenceChunk[];
  allowedEvidenceIds: string[];
  dynamicExemplars: StyleExemplarParagraph[];
  sidecarJobId?: string;
  repairRetryCount: number;
  phase: 'ask' | 'calibration';
  preCalPayload?: AiStructuredPayload;
  preCalFidelity?: StyleFidelityReport;
  finalPayload?: AiStructuredPayload;
  calibrated?: boolean;
  repairedOnce?: boolean;
}

interface ActiveAiJob {
  jobId: string;
  projectId: string;
  request: AiJobRequest;
  modelRequested: string;
  modelUsed?: string;
  conversationId: string | null;
  status: AiJobPhase;
  createdAt: string;
  updatedAt: string;
  startedAtMs: number;
  compactJobId?: string;
  outline: OutlineItem[];
  sectionHeading: string;
  selectedKeys: string[];
  styleDna: StyleDNA | null;
  styleEnabled: boolean;
  styleStrength: StyleStrength;
  chunks: ChunkState[];
  currentChunkIdx: number;
  retryCount: number;
  warnings: string[];
  compactWarning?: string;
  queueNote?: string;
  result?: AiStructuredPayload;
  error?: string;
  cancelled: boolean;
  turnsIncremented: number;
  citationStyle: CitationStyle;
}

interface CompactTrackingJob {
  jobId: string;
  projectId: string;
  conversationId: string;
  sidecarJobId: string;
  status: AiJobPhase;
  startedAtMs: number;
  compactWarning?: string;
}

function buildRetrievalQuery(req: AiJobRequest, focusText?: string): string {
  const parts = [focusText ?? req.selectedText ?? '', req.instruction ?? ''].filter(Boolean);
  if (req.outline && req.outline.length > 0 && parts.join('').trim().length < 8) {
    parts.push(req.outline.slice(0, 4).map((o) => o.text).join(' '));
  }
  return parts.join(' ').trim();
}

function inferCurrentSectionHeading(outline: OutlineItem[], req: AiJobRequest): string {
  if (outline.length === 0) return '';
  const probe = `${req.contextBefore ?? ''} ${req.selectedText ?? ''}`;
  let matched = '';
  for (const item of outline) {
    if (item.text && probe.includes(item.text)) {
      matched = item.text;
    }
  }
  if (matched) return matched;
  // Fallback to the instruction if it mentions a section keyword, else the last heading.
  for (const item of outline) {
    if (item.text && (req.instruction ?? '').includes(item.text)) {
      return item.text;
    }
  }
  return outline[outline.length - 1]?.text ?? '';
}

function isSelectionRewriteTask(req: AiJobRequest): boolean {
  if (!req.selectedText || req.selectedText.trim().length <= LONG_SELECTION_THRESHOLD) {
    return false;
  }
  return req.taskKind !== 'caret_chat' && req.taskKind !== 'style_extract';
}

export class AiOrchestrator {
  private readonly store: ProjectStore;
  private readonly zotero: ZoteroEngine;
  private readonly sidecar: SidecarClient;
  private readonly retrieveExemplars?: StyleExemplarRetriever;
  private readonly jobs = new Map<string, ActiveAiJob>();
  private readonly compactJobs = new Map<string, CompactTrackingJob>();
  private readonly activeCompactByProject = new Map<string, string>();

  constructor(options: {
    store: ProjectStore;
    zotero: ZoteroEngine;
    sidecar: SidecarClient;
    retrieveExemplars?: StyleExemplarRetriever;
  }) {
    this.store = options.store;
    this.zotero = options.zotero;
    this.sidecar = options.sidecar;
    this.retrieveExemplars = options.retrieveExemplars;
  }

  private getDynamicExemplars(
    styleDna: StyleDNA | null,
    styleEnabled: boolean,
    queryText: string,
    sectionHeading: string,
    projectId: string
  ): StyleExemplarParagraph[] {
    if (!styleEnabled || !styleDna) return [];
    if (this.retrieveExemplars) {
      return this.retrieveExemplars(styleDna.id, queryText, sectionHeading, 4, projectId);
    }
    return (styleDna.exemplars ?? []).slice(0, 4);
  }

  /**
   * Trigger automatic `/compact` when opening/switching a project that has a
   * bound permanent conversation and `turnsSinceLastCompact > 0`.
   */
  async triggerAutoCompactIfNeeded(projectId: string): Promise<{
    compactTriggered: boolean;
    compactJobId: string | null;
    warning?: string;
  }> {
    const project = this.store.getProject(projectId);
    if (!project || !project.conversationId || project.turnsSinceLastCompact <= 0) {
      return { compactTriggered: false, compactJobId: null };
    }
    const existingCompactId = this.activeCompactByProject.get(projectId);
    if (existingCompactId) {
      const existing = this.compactJobs.get(existingCompactId);
      if (existing && (existing.status === 'compacting' || existing.status === 'queued')) {
        await this.pollCompactJob(existing);
        if (
          existing.status === 'compacting' ||
          existing.status === 'queued' ||
          existing.status === 'draining_previous'
        ) {
          return { compactTriggered: true, compactJobId: existingCompactId };
        }
        if (existing.status === 'error') {
          return {
            compactTriggered: false,
            compactJobId: null,
            ...(existing.compactWarning ? { warning: existing.compactWarning } : {}),
          };
        }
        const refreshed = this.store.getProject(projectId);
        if (!refreshed || !refreshed.conversationId || refreshed.turnsSinceLastCompact <= 0) {
          return {
            compactTriggered: false,
            compactJobId: null,
            ...(existing.compactWarning ? { warning: existing.compactWarning } : {}),
          };
        }
      }
    }
    return this.startCompact(projectId);
  }

  async startCompact(projectId: string): Promise<{
    compactTriggered: boolean;
    compactJobId: string | null;
    warning?: string;
  }> {
    const project = this.store.getProject(projectId);
    if (!project) {
      return { compactTriggered: false, compactJobId: null, warning: `未找到项目：${projectId}` };
    }
    if (!project.conversationId) {
      return {
        compactTriggered: false,
        compactJobId: null,
        warning: '该项目尚未绑定永久会话，首次提问后将自动创建并支持上下文压缩。',
      };
    }

    try {
      const res = await this.sidecar.compact({ conversationId: project.conversationId });
      const jobId = `cmp_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
      this.compactJobs.set(jobId, {
        jobId,
        projectId,
        conversationId: project.conversationId,
        sidecarJobId: res.jobId,
        status: 'compacting',
        startedAtMs: Date.now(),
      });
      this.activeCompactByProject.set(projectId, jobId);
      return { compactTriggered: true, compactJobId: jobId };
    } catch (err) {
      const warning =
        err instanceof Error ? err.message : '上下文保活压缩触发失败，已平滑降级继续当前会话。';
      return { compactTriggered: false, compactJobId: null, warning };
    }
  }

  private async prepareChunk(job: ActiveAiJob, chunkIndex: number, prevAnchor?: string): Promise<ChunkState | null> {
    const rawChunkText = job.chunks[chunkIndex]?.text ?? '';
    const isMulti = job.chunks.length > 1;
    let retrievedChunks: ZoteroEvidenceChunk[] = [];

    if (job.request.mode === 'library') {
      const query = buildRetrievalQuery(job.request, isMulti ? rawChunkText : undefined);
      const searchRes = this.zotero.searchChunks({
        query,
        itemKeys: job.selectedKeys,
        topK: DEFAULT_TOP_K,
        fallbackToSelectedRepresentative: true,
      });
      retrievedChunks = searchRes.chunks;
    }

    const styleQuery = isMulti
      ? rawChunkText
      : `${job.request.selectedText ?? ''} ${job.request.instruction ?? ''}`.trim();
    const dynamicExemplars = this.getDynamicExemplars(
      job.styleDna,
      job.styleEnabled,
      styleQuery,
      job.sectionHeading,
      job.projectId
    );

    const contextBefore =
      isMulti && chunkIndex > 0
        ? job.chunks[chunkIndex - 1]!.text.slice(-1200)
        : (job.request.contextBefore ?? job.request.cursorContext);
    const contextAfter =
      isMulti && chunkIndex + 1 < job.chunks.length
        ? job.chunks[chunkIndex + 1]!.text.slice(0, 1200)
        : job.request.contextAfter;

    const instruction = isMulti
      ? `${job.request.instruction}\n（长文本防漂移分段改写：第 ${chunkIndex + 1}/${job.chunks.length} 段，请保持与前序段落的语气及句法连贯。）`
      : job.request.instruction;

    const packaged = buildGroundedPrompt({
      taskKind: job.request.taskKind,
      mode: job.request.mode,
      instruction,
      selectedText: isMulti ? rawChunkText : job.request.selectedText,
      contextBefore,
      contextAfter,
      outline: job.outline,
      evidenceChunks: retrievedChunks,
      styleDna: job.styleDna,
      styleEnabled: job.styleEnabled,
      styleStrength: job.styleStrength,
      dynamicExemplars,
      ...(prevAnchor ? { prevChunkAnchor: prevAnchor } : {}),
    });

    const chunkState = job.chunks[chunkIndex]!;
    chunkState.originalPrompt = packaged.prompt;
    chunkState.evidenceWithIds = packaged.evidenceWithIds;
    chunkState.allowedEvidenceIds = packaged.allowedEvidenceIds;
    chunkState.dynamicExemplars = dynamicExemplars;
    chunkState.phase = 'ask';
    chunkState.repairRetryCount = 0;

    if (job.request.mode === 'library' && retrievedChunks.length === 0) {
      chunkState.finalPayload = {
        grounded: false,
        segments: [],
        missingEvidenceReason:
          '所选 Zotero 文献库中暂无可检索的原文切片（请先点击「刷新本地库」并确认附件 PDF 或摘要存在）。',
        closestEvidenceIds: [],
        closestEvidence: [],
        hasUnverifiedSegments: false,
        citations: [],
        plainText: '',
      };
      return chunkState;
    }

    const project = this.store.getProject(job.projectId);
    const askRes = await this.sidecar.ask({
      conversationId: job.conversationId,
      title: `[论文工作台] ${project?.name ?? job.projectId}`,
      model: job.modelRequested,
      prompt: packaged.prompt,
    });
    chunkState.sidecarJobId = askRes.jobId;
    if (askRes.conversationId && !job.conversationId) {
      this.persistConversationId(job.projectId, askRes.conversationId);
      job.conversationId = askRes.conversationId;
    }
    if (askRes.status === 'draining_previous') {
      job.status = 'draining_previous';
      job.queueNote = askRes.queueNote || '等待上一轮后台收尾…';
    } else if (!job.compactJobId) {
      job.status = askRes.status === 'queued' ? 'queued' : 'running';
      if (isMulti) {
        job.queueNote = `长文本分段防漂移处理中（${chunkIndex + 1}/${job.chunks.length}）…`;
      }
    }
    return chunkState;
  }

  async startTask(req: AiJobRequest): Promise<AiJobStatus> {
    const project = this.store.getProject(req.projectId);
    if (!project) {
      throw new Error(`未找到论文项目：${req.projectId}`);
    }

    const now = new Date().toISOString();
    const jobId = `ai_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const modelRequested = req.model?.trim() || project.selectedModel || DEFAULT_MODEL_ID;
    const selectedKeys = req.selectedZoteroItemKeys ?? project.selectedZoteroItemKeys ?? [];

    // Type A guard: reject immediately if zero Zotero items are selected.
    if (req.mode === 'library' && selectedKeys.length === 0) {
      return {
        jobId,
        projectId: req.projectId,
        conversationId: project.conversationId,
        status: 'error',
        elapsedMs: 0,
        modelRequested,
        error:
          '当前未勾选任何 Zotero 文献。请先在右侧「文献库藏」勾选文献后再使用「文献库藏」模式，或切换至「仅基于本稿」优化自写句。',
        createdAt: now,
        updatedAt: now,
        turnsSinceLastCompact: project.turnsSinceLastCompact,
      };
    }

    if (req.mode === 'library') {
      await this.zotero.ensureItemsIndexed(selectedKeys);
    }

    // Load live outline from request or persisted document.
    let outline = req.outline;
    if (!outline || outline.length === 0) {
      try {
        const doc = this.store.loadDocument(req.projectId);
        outline = doc.outline ?? extractOutline(doc.content);
      } catch {
        outline = [];
      }
    }

    // Load active Style DNA card if enabled.
    const activeStyleId =
      req.activeStyleId !== undefined ? req.activeStyleId : project.activeStyleId;
    const styleEnabledRaw =
      req.styleEnabled !== undefined ? req.styleEnabled : project.styleEnabled;
    const styleStrength = req.styleStrength ?? project.styleStrength ?? 'standard';
    const styleDna =
      styleEnabledRaw && activeStyleId
        ? this.store.getStyleById(activeStyleId, req.projectId)
        : null;
    const styleEnabled = Boolean(styleEnabledRaw && styleDna);

    // Split long selection (> 650 chars) into sliding-window chunks for anti-drift style coherence.
    const chunkTexts = isSelectionRewriteTask(req)
      ? splitLongSelectionIntoChunks(req.selectedText!, CHUNK_TARGET_CHARS)
      : [req.selectedText ?? ''];

    const chunks: ChunkState[] = chunkTexts.map((text, index) => ({
      index,
      text,
      originalPrompt: '',
      evidenceWithIds: [],
      allowedEvidenceIds: [],
      dynamicExemplars: [],
      repairRetryCount: 0,
      phase: 'ask',
    }));

    const job: ActiveAiJob = {
      jobId,
      projectId: req.projectId,
      request: req,
      modelRequested,
      conversationId: req.conversationId ?? project.conversationId,
      status: 'queued',
      createdAt: now,
      updatedAt: now,
      startedAtMs: Date.now(),
      outline,
      sectionHeading: inferCurrentSectionHeading(outline, req),
      selectedKeys,
      styleDna,
      styleEnabled,
      styleStrength,
      chunks,
      currentChunkIdx: 0,
      retryCount: 0,
      warnings: [],
      cancelled: false,
      turnsIncremented: 0,
      citationStyle: project.citationStyle ?? 'sequential',
    };
    this.jobs.set(jobId, job);

    // Attach pending auto-compact status if running for this project.
    const activeCmpId = this.activeCompactByProject.get(req.projectId);
    if (activeCmpId) {
      const cmp = this.compactJobs.get(activeCmpId);
      if (cmp && (cmp.status === 'compacting' || cmp.status === 'queued')) {
        job.compactJobId = activeCmpId;
        job.status = 'compacting';
        job.queueNote = '正在等待上下文保活压缩完成…';
      }
    }

    try {
      const firstChunk = await this.prepareChunk(job, 0);
      if (firstChunk?.finalPayload && chunks.length === 1) {
        job.result = firstChunk.finalPayload;
        job.status = 'done';
      }
    } catch (err) {
      job.status = 'error';
      job.error = err instanceof Error ? err.message : '无法连接 Sidecar AI 会话桥接';
    }

    job.updatedAt = new Date().toISOString();
    return this.toJobStatus(job);
  }

  private persistConversationId(projectId: string, conversationId: string): void {
    const project = this.store.getProject(projectId);
    if (!project) return;
    if (project.conversationId !== conversationId) {
      this.store.updateProject(projectId, { conversationId });
    }
  }

  private incrementTurns(projectId: string): number {
    const project = this.store.getProject(projectId);
    if (!project) return 0;
    const next = (project.turnsSinceLastCompact ?? 0) + 1;
    this.store.updateProject(projectId, { turnsSinceLastCompact: next });
    return next;
  }

  /**
   * Build `ResolvedCitation[]` and `closestEvidence` strictly from local SQLite
   * metadata — NEVER trusting model-authored bibliography fields!
   */
  private resolvePayloadMetadata(
    payload: AiStructuredPayload,
    evidenceWithIds: ZoteroEvidenceChunk[],
    citationStyle: CitationStyle
  ): AiStructuredPayload {
    const chunkByEid = new Map<string, ZoteroEvidenceChunk>();
    for (const ch of evidenceWithIds) {
      if (ch.evidenceId) chunkByEid.set(ch.evidenceId.toUpperCase(), ch);
    }

    const usedEids: string[] = [];
    for (const seg of payload.segments) {
      for (const eid of seg.evidenceIds) {
        const up = eid.toUpperCase();
        if (chunkByEid.has(up) && !usedEids.includes(up)) {
          usedEids.push(up);
        }
      }
    }

    const itemOrderKeys: string[] = [];
    const pageLabelsByItem: Record<string, string> = {};
    for (const eid of usedEids) {
      const ch = chunkByEid.get(eid)!;
      if (!itemOrderKeys.includes(ch.itemKey)) {
        itemOrderKeys.push(ch.itemKey);
      }
      if (ch.pageLabel && !pageLabelsByItem[ch.itemKey]) {
        pageLabelsByItem[ch.itemKey] = ch.pageLabel;
      }
    }

    const resolvedItems = this.zotero.getItemsByKeys(itemOrderKeys);
    const itemByKey = new Map(resolvedItems.map((i) => [i.key, i]));
    const bib = orderAndFormatBibliography(resolvedItems, citationStyle, pageLabelsByItem);
    const bibByKey = new Map(bib.entries.map((e) => [e.itemKey, e]));

    const citations: ResolvedCitation[] = [];
    for (const eid of usedEids) {
      const ch = chunkByEid.get(eid)!;
      const item = itemByKey.get(ch.itemKey);
      if (!item) continue;
      const bibEntry = bibByKey.get(item.key);
      citations.push({
        evidenceId: eid,
        chunkId: ch.chunkId,
        itemKey: item.key,
        title: item.title,
        authorsLabel: formatAuthorsLabel(item),
        ...(item.year ? { year: item.year } : {}),
        ...(ch.pageLabel ? { pageLabel: ch.pageLabel } : {}),
        sourceType: ch.sourceType,
        excerpt: ch.text,
        inlineLabel: bibEntry?.inlineLabel ?? `[${citations.length + 1}]`,
        bibliographyEntry: bibEntry?.text ?? item.title,
        item,
      });
    }

    const closestEvidence: ZoteroEvidenceChunk[] = (payload.closestEvidenceIds ?? [])
      .map((eid) => chunkByEid.get(eid.toUpperCase()))
      .filter((c): c is ZoteroEvidenceChunk => Boolean(c));

    return {
      ...payload,
      citations,
      ...(closestEvidence.length > 0 ? { closestEvidence } : {}),
    };
  }

  /**
   * Merge one or more chunk payloads into a single unified result with global
   * deduplicated evidence IDs (`E1..En` keyed by `chunkId`) and holistic
   * `styleFidelity`.
   */
  private mergeChunkResults(job: ActiveAiJob): AiStructuredPayload {
    const mergedEvidence: ZoteroEvidenceChunk[] = [];
    const globalEidByChunkId = new Map<string, string>();
    const mergedSegments: GroundedSegment[] = [];
    const mergedClosestIds: string[] = [];
    const missingReasons: string[] = [];

    let repairedOnce = false;
    let anyCalibrated = false;
    let anyGrounded = false;

    for (const chunk of job.chunks) {
      const p = chunk.finalPayload;
      if (!p) continue;
      if (chunk.repairedOnce || p.repairedOnce) repairedOnce = true;
      if (chunk.calibrated) anyCalibrated = true;
      if (p.grounded) anyGrounded = true;
      if (p.missingEvidenceReason) missingReasons.push(p.missingEvidenceReason);

      const localToGlobal = new Map<string, string>();
      for (const ch of chunk.evidenceWithIds) {
        if (!ch.evidenceId) continue;
        let globalEid = globalEidByChunkId.get(ch.chunkId);
        if (!globalEid) {
          globalEid = `E${mergedEvidence.length + 1}`;
          globalEidByChunkId.set(ch.chunkId, globalEid);
          mergedEvidence.push({ ...ch, evidenceId: globalEid });
        }
        localToGlobal.set(ch.evidenceId.toUpperCase(), globalEid);
      }

      for (const seg of p.segments) {
        const remappedIds: string[] = [];
        for (const eid of seg.evidenceIds) {
          const g = localToGlobal.get(eid.toUpperCase()) ?? eid;
          if (!remappedIds.includes(g)) remappedIds.push(g);
        }
        mergedSegments.push({ ...seg, evidenceIds: remappedIds });
      }

      for (const cid of p.closestEvidenceIds ?? []) {
        const g = localToGlobal.get(cid.toUpperCase()) ?? cid;
        if (!mergedClosestIds.includes(g)) mergedClosestIds.push(g);
      }
    }

    const plainText = mergedSegments.map((s) => s.text).join('');
    const hasUnverifiedSegments = mergedSegments.some((s) => !s.verified);

    let styleFidelity: StyleFidelityReport | undefined;
    if (job.styleEnabled && job.styleDna && anyGrounded && plainText.trim()) {
      const rawFidelity = scoreStyleFidelity(plainText, job.styleDna, job.styleStrength);
      // Preserve single-chunk calibration summary warning if grounding rejected the calibrated draft.
      const singleCal =
        job.chunks.length === 1 ? job.chunks[0]?.finalPayload?.styleFidelity : undefined;
      styleFidelity = singleCal
        ? { ...singleCal, calibrated: anyCalibrated }
        : { ...rawFidelity, calibrated: anyCalibrated };
    }

    const base: AiStructuredPayload = {
      grounded: anyGrounded,
      segments: mergedSegments,
      ...(missingReasons.length > 0
        ? { missingEvidenceReason: Array.from(new Set(missingReasons)).join('；') }
        : {}),
      ...(mergedClosestIds.length > 0 ? { closestEvidenceIds: mergedClosestIds } : {}),
      repairedOnce,
      hasUnverifiedSegments,
      ...(styleFidelity ? { styleFidelity } : {}),
      plainText,
    };

    return this.resolvePayloadMetadata(base, mergedEvidence, job.citationStyle);
  }

  private async finalizeChunkAndAdvance(
    job: ActiveAiJob,
    chunk: ChunkState,
    payload: AiStructuredPayload
  ): Promise<AiJobStatus> {
    chunk.finalPayload = payload;
    const nextIdx = chunk.index + 1;

    if (nextIdx < job.chunks.length && !job.cancelled) {
      job.currentChunkIdx = nextIdx;
      const prevText = payload.plainText || payload.segments.map((s) => s.text).join('');
      const anchor = extractTailSentences(prevText, 2);
      job.queueNote = `长文本分段防漂移处理中（${nextIdx + 1}/${job.chunks.length}）…`;
      const nextChunk = await this.prepareChunk(job, nextIdx, anchor);
      if (nextChunk?.finalPayload) {
        return this.finalizeChunkAndAdvance(job, nextChunk, nextChunk.finalPayload);
      }
      job.updatedAt = new Date().toISOString();
      return this.toJobStatus(job);
    }

    job.result = this.mergeChunkResults(job);
    job.queueNote = undefined;
    job.status = 'done';
    job.updatedAt = new Date().toISOString();
    return this.toJobStatus(job);
  }

  async pollJob(jobId: string): Promise<AiJobStatus> {
    const cmpJob = this.compactJobs.get(jobId);
    if (cmpJob) {
      return this.pollCompactJob(cmpJob);
    }

    const job = this.jobs.get(jobId);
    if (!job) {
      return {
        jobId,
        projectId: '',
        status: 'error',
        elapsedMs: 0,
        modelRequested: '',
        error: `未找到 AI 任务：${jobId}`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }

    if (
      job.cancelled ||
      job.status === 'done' ||
      job.status === 'cancelled' ||
      job.status === 'error'
    ) {
      return this.toJobStatus(job);
    }

    if (job.compactJobId) {
      const attached = this.compactJobs.get(job.compactJobId);
      if (attached) {
        await this.pollCompactJob(attached);
        if (
          attached.status === 'done' ||
          attached.status === 'error' ||
          attached.status === 'cancelled'
        ) {
          if (attached.compactWarning) job.compactWarning = attached.compactWarning;
          job.compactJobId = undefined;
          job.queueNote = undefined;
        }
      } else {
        job.compactJobId = undefined;
      }
    }

    const chunk = job.chunks[job.currentChunkIdx];
    if (!chunk?.sidecarJobId) {
      job.status = 'error';
      job.error = job.error || '任务未能派发至 Sidecar';
      job.updatedAt = new Date().toISOString();
      return this.toJobStatus(job);
    }

    try {
      const sJob = await this.sidecar.getJob(chunk.sidecarJobId);
      if (sJob.conversationId && sJob.conversationId !== job.conversationId) {
        job.conversationId = sJob.conversationId;
        this.persistConversationId(job.projectId, sJob.conversationId);
      }

      if (sJob.modelUsed) job.modelUsed = sJob.modelUsed;
      if (sJob.compactWarning) job.compactWarning = sJob.compactWarning;
      if (sJob.queueNote) job.queueNote = sJob.queueNote;

      if (sJob.status === 'draining_previous') {
        job.status = 'draining_previous';
      } else if (sJob.status === 'compacting') {
        job.status = 'compacting';
      } else if (sJob.status === 'queued') {
        job.status = chunk.repairRetryCount > 0 || chunk.phase === 'calibration' ? 'retrying' : 'queued';
      } else if (sJob.status === 'running') {
        job.status = chunk.repairRetryCount > 0 || chunk.phase === 'calibration' ? 'retrying' : 'running';
      } else if (sJob.status === 'cancelled') {
        job.status = 'cancelled';
        job.cancelled = true;
      } else if (sJob.status === 'error') {
        // If style calibration itself errored, fall back gracefully to the strictly-grounded draft.
        if (chunk.phase === 'calibration' && chunk.preCalPayload && chunk.preCalFidelity) {
          chunk.calibrated = true;
          return this.finalizeChunkAndAdvance(job, chunk, {
            ...chunk.preCalPayload,
            styleFidelity: {
              ...chunk.preCalFidelity,
              calibrated: true,
              summary: `${chunk.preCalFidelity.summary}（文风校准请求失败，已保留严格锚定初稿）`,
            },
          });
        }
        job.status = 'error';
        job.error = sJob.error || '模型执行失败';
      } else if (sJob.status === 'done') {
        this.incrementTurns(job.projectId);
        job.turnsIncremented += 1;

        job.status = 'validating';
        const rawText = sJob.content ?? '';
        const { parsed, parseError } = parseGroundedResponse(rawText, job.request.mode);
        const validation = validateGrounding(
          parsed,
          chunk.allowedEvidenceIds,
          job.request.mode
        );

        // Handle returning surgical style calibration pass
        if (chunk.phase === 'calibration' && chunk.preCalPayload && chunk.preCalFidelity) {
          chunk.calibrated = true;
          const prevBound = new Set(
            chunk.preCalPayload.segments.flatMap((s) => s.evidenceIds.map((id) => id.toUpperCase()))
          );
          const nextBound = new Set(
            validation.payload.segments.flatMap((s) => s.evidenceIds.map((id) => id.toUpperCase()))
          );
          const droppedAnchor =
            job.request.mode === 'library' &&
            Array.from(prevBound).some((id) => !nextBound.has(id));
          if (!validation.valid || droppedAnchor) {
            // Zero-fabrication always wins over style calibration (never allow dropping or faking [E1..Ek])!
            job.warnings.push('文风校准稿未通过文献核验，已自动保留原严格锚定稿');
            return this.finalizeChunkAndAdvance(job, chunk, {
              ...chunk.preCalPayload,
              styleFidelity: {
                ...chunk.preCalFidelity,
                calibrated: true,
                summary: `${chunk.preCalFidelity.summary}（校准稿未通过文献核验，已保留原严格锚定稿）`,
              },
            });
          }
          const calText = validation.payload.plainText;
          const calFidelity = scoreStyleFidelity(calText, job.styleDna!, job.styleStrength);
          const pickCalibrated = calFidelity.score >= chunk.preCalFidelity.score;
          const winningPayload = pickCalibrated ? validation.payload : chunk.preCalPayload;
          const winningFidelity = pickCalibrated ? calFidelity : chunk.preCalFidelity;
          return this.finalizeChunkAndAdvance(job, chunk, {
            ...winningPayload,
            repairedOnce: Boolean(chunk.repairedOnce),
            styleFidelity: { ...winningFidelity, calibrated: true },
          });
        }

        if (parseError) job.warnings.push(parseError);
        if (validation.issues.length > 0) job.warnings.push(...validation.issues);

        // Type A automatic 1-shot strict repair retry on ungrounded/invalid citations!
        if (
          job.request.mode === 'library' &&
          validation.needsRetry &&
          chunk.repairRetryCount < 1 &&
          !job.cancelled
        ) {
          chunk.repairRetryCount += 1;
          chunk.repairedOnce = true;
          job.retryCount += 1;
          job.status = 'retrying';
          job.queueNote = '检测到未锚定或无效文献编号，正在自动严格纠偏重写（第 1/1 次）…';
          const repairPrompt = buildStrictRepairPrompt(
            chunk.originalPrompt,
            validation,
            chunk.allowedEvidenceIds
          );
          const retryAsk = await this.sidecar.ask({
            conversationId: job.conversationId,
            model: job.modelRequested,
            prompt: repairPrompt,
          });
          chunk.sidecarJobId = retryAsk.jobId;
          if (retryAsk.conversationId) {
            job.conversationId = retryAsk.conversationId;
            this.persistConversationId(job.projectId, retryAsk.conversationId);
          }
          job.updatedAt = new Date().toISOString();
          return this.toJobStatus(job);
        }

        // Deterministic Style Fidelity Gate + optional 1-shot surgical calibration
        const draftText = validation.payload.plainText;
        if (
          job.styleEnabled &&
          job.styleDna &&
          validation.payload.grounded &&
          validation.payload.segments.length > 0 &&
          validation.valid
        ) {
          const fidelity = scoreStyleFidelity(draftText, job.styleDna, job.styleStrength);
          if (job.styleStrength !== 'light' && !fidelity.passed && !chunk.calibrated && !job.cancelled) {
            chunk.phase = 'calibration';
            chunk.preCalPayload = {
              ...validation.payload,
              repairedOnce: Boolean(chunk.repairedOnce),
            };
            chunk.preCalFidelity = fidelity;
            job.status = 'retrying';
            job.queueNote = `文风贴合度 ${fidelity.score}%，正在手术式微调去 AI 味…`;
            const calPrompt = buildStyleCalibrationPrompt({
              mode: job.request.mode,
              originalDraft: draftText,
              segments: validation.payload.segments,
              styleDna: job.styleDna,
              fidelityReport: fidelity,
              dynamicExemplars: chunk.dynamicExemplars,
              evidenceWithIds: chunk.evidenceWithIds,
              strength: job.styleStrength,
            });
            const calAsk = await this.sidecar.ask({
              conversationId: job.conversationId,
              model: job.modelRequested,
              prompt: calPrompt,
            });
            chunk.sidecarJobId = calAsk.jobId;
            if (calAsk.conversationId) {
              job.conversationId = calAsk.conversationId;
              this.persistConversationId(job.projectId, calAsk.conversationId);
            }
            job.updatedAt = new Date().toISOString();
            return this.toJobStatus(job);
          }
          return this.finalizeChunkAndAdvance(job, chunk, {
            ...validation.payload,
            repairedOnce: Boolean(chunk.repairedOnce),
            styleFidelity: { ...fidelity, calibrated: false },
          });
        }

        return this.finalizeChunkAndAdvance(job, chunk, {
          ...validation.payload,
          repairedOnce: Boolean(chunk.repairedOnce),
        });
      }
    } catch (err) {
      job.status = 'error';
      job.error = err instanceof Error ? err.message : '轮询 Sidecar 状态失败';
    }

    job.updatedAt = new Date().toISOString();
    return this.toJobStatus(job);
  }

  private async pollCompactJob(cmp: CompactTrackingJob): Promise<AiJobStatus> {
    if (cmp.status !== 'done' && cmp.status !== 'error' && cmp.status !== 'cancelled') {
      try {
        const sJob = await this.sidecar.getJob(cmp.sidecarJobId);
        if (sJob.status === 'done') {
          cmp.status = 'done';
          if (sJob.compactWarning) {
            cmp.compactWarning = sJob.compactWarning;
          } else {
            this.store.updateProject(cmp.projectId, {
              turnsSinceLastCompact: 0,
              lastCompactedAt: new Date().toISOString(),
            });
          }
          this.activeCompactByProject.delete(cmp.projectId);
        } else if (sJob.status === 'error') {
          cmp.status = 'error';
          cmp.compactWarning = sJob.error || '上下文保活压缩失败，已继续保留原永久会话。';
          this.activeCompactByProject.delete(cmp.projectId);
        } else if (sJob.status === 'cancelled') {
          cmp.status = 'cancelled';
          this.activeCompactByProject.delete(cmp.projectId);
        } else {
          cmp.status = sJob.status === 'draining_previous' ? 'draining_previous' : 'compacting';
        }
      } catch (err) {
        cmp.status = 'error';
        cmp.compactWarning = err instanceof Error ? err.message : '压缩状态查询失败';
        this.activeCompactByProject.delete(cmp.projectId);
      }
    }

    const project = this.store.getProject(cmp.projectId);
    const now = new Date().toISOString();
    return {
      jobId: cmp.jobId,
      projectId: cmp.projectId,
      conversationId: cmp.conversationId,
      status: cmp.status,
      elapsedMs: Date.now() - cmp.startedAtMs,
      modelRequested: project?.selectedModel ?? DEFAULT_MODEL_ID,
      ...(cmp.compactWarning ? { compactWarning: cmp.compactWarning } : {}),
      createdAt: new Date(cmp.startedAtMs).toISOString(),
      updatedAt: now,
      turnsSinceLastCompact: project?.turnsSinceLastCompact ?? 0,
    };
  }

  async cancelJob(jobId: string): Promise<AiJobStatus> {
    const cmp = this.compactJobs.get(jobId);
    if (cmp) {
      cmp.status = 'cancelled';
      this.activeCompactByProject.delete(cmp.projectId);
      try {
        await this.sidecar.cancelJob(cmp.sidecarJobId);
      } catch {
        // ignore cancel error
      }
      return this.pollCompactJob(cmp);
    }

    const job = this.jobs.get(jobId);
    if (!job) {
      throw new Error(`未找到可取消的任务：${jobId}`);
    }
    job.cancelled = true;
    job.status = 'cancelled';
    job.queueNote = undefined;
    job.updatedAt = new Date().toISOString();
    const activeChunk = job.chunks[job.currentChunkIdx];
    if (activeChunk?.sidecarJobId) {
      try {
        await this.sidecar.cancelJob(activeChunk.sidecarJobId);
      } catch {
        // soft cancel still succeeds on MCP/UI side
      }
    }
    return this.toJobStatus(job);
  }

  private toJobStatus(job: ActiveAiJob): AiJobStatus {
    const project = this.store.getProject(job.projectId);
    return {
      jobId: job.jobId,
      projectId: job.projectId,
      conversationId: job.conversationId ?? project?.conversationId ?? null,
      status: job.status,
      elapsedMs: Date.now() - job.startedAtMs,
      modelRequested: job.modelRequested,
      ...(job.modelUsed ? { modelUsed: job.modelUsed } : {}),
      retryCount: job.retryCount,
      ...(job.queueNote ? { queueNote: job.queueNote } : {}),
      ...(job.result ? { result: job.result } : {}),
      ...(job.error ? { error: job.error } : {}),
      ...(job.warnings.length > 0 ? { warnings: job.warnings } : {}),
      ...(job.compactWarning ? { compactWarning: job.compactWarning } : {}),
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      turnsSinceLastCompact: project?.turnsSinceLastCompact ?? 0,
    };
  }
}
