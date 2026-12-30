/**
 * Dual-source Deep Style DNA engine:
 * - Source 1: Selected Zotero library items (indexed chunks / abstracts / PDFs)
 * - Source 2: Local `.docx`/`.pdf`/`.txt`/`.md` via path or chunked base64 upload
 * Stage 1: Deterministic Chinese quantitative stylometry (`analyzeChineseStyle`)
 *          + role-classified exemplar paragraph extraction (`extractStyleExemplars`, max 30)
 *          + `style_exemplars` / `style_exemplars_fts` (`tokenize='trigram'`) in `index.sqlite`
 * Stage 2: Sidecar call on the dedicated permanent `[论文工作台 · 文风分析]` session
 *          extracting `sentenceOpeners`, `antiPatterns`, and rhetorical arc.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  analyzeChineseStyle,
  buildStyleExtractionPrompt,
  cleanAcademicText,
  countEffectiveChars,
  extractStyleExemplars,
  inferSectionRole,
} from '../shared/chinese-style';
import {
  DEFAULT_MODEL_ID,
  type AiJobPhase,
  type StyleDNA,
  type StyleExemplarParagraph,
  type StyleExemplarRole,
  type StyleExtractJobStatus,
  type StyleExtractStartArgs,
  type StyleExtractStartResult,
  type StyleSampleRef,
  type StyleUploadChunkArgs,
  type StyleUploadChunkResult,
} from '../shared/types';
import { extractTextFromLocalFile } from './pdf-extractor';
import { ProjectStore } from './project-store';
import { SidecarClient } from './sidecar-client';
import { extractSearchTerms, ZoteroEngine } from './zotero-engine';

const STYLE_CONVERSATION_TITLE = '[论文工作台 · 文风分析]';
const MAX_STYLE_EXEMPLARS = 30;

interface ActiveStyleJob {
  jobId: string;
  name: string;
  scope: 'global' | 'project';
  projectId?: string;
  samples: StyleSampleRef[];
  exemplars: StyleExemplarParagraph[];
  stats: StyleDNA['stats'];
  sidecarJobId?: string;
  compactSidecarJobId?: string;
  prompt: string;
  model: string;
  startedAtMs: number;
  status: AiJobPhase;
  style?: StyleDNA;
  error?: string;
  modelUsed?: string;
  conversationId?: string | null;
  turnCounted: boolean;
}

function sanitizeFtsToken(term: string): string {
  return `"${term.replaceAll('"', '""')}"`;
}

function parseStyleJson(rawText: string): {
  description?: string;
  lexicalPreferences: string[];
  lexicalAvoidances: string[];
  sentenceOpeners: string[];
  antiPatterns: string[];
  rhythmRules: string[];
  reasoningChain: string[];
  rawSummary?: string;
} {
  const candidates: string[] = [];
  const fenceMatches = rawText.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi);
  for (const m of fenceMatches) {
    if (m[1]?.trim()) candidates.push(m[1].trim());
  }
  const first = rawText.indexOf('{');
  const last = rawText.lastIndexOf('}');
  if (first !== -1 && last > first) {
    candidates.push(rawText.slice(first, last + 1).trim());
  }

  for (const c of candidates) {
    try {
      const obj = JSON.parse(c) as Record<string, unknown>;
      const toStrArr = (v: unknown): string[] =>
        Array.isArray(v)
          ? v.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean)
          : [];
      return {
        ...(typeof obj.description === 'string' ? { description: obj.description.trim() } : {}),
        lexicalPreferences: toStrArr(obj.lexicalPreferences),
        lexicalAvoidances: toStrArr(obj.lexicalAvoidances),
        sentenceOpeners: toStrArr(obj.sentenceOpeners),
        antiPatterns: toStrArr(obj.antiPatterns),
        rhythmRules: toStrArr(obj.rhythmRules),
        reasoningChain: toStrArr(obj.reasoningChain),
        ...(typeof obj.rawSummary === 'string' ? { rawSummary: obj.rawSummary.trim() } : {}),
      };
    } catch {
      // try next
    }
  }

  return {
    description: '基于样本定量指纹自动生成（模型定性 JSON 未完整解析）',
    lexicalPreferences: [],
    lexicalAvoidances: ['值得注意的是总而言之（请按需手动补充）'],
    sentenceOpeners: [],
    antiPatterns: [],
    rhythmRules: ['参照定量指纹保持长短句自然交替'],
    reasoningChain: ['问题引入', '文献脉络梳理', '机制推演', '结论与边界'],
    rawSummary: rawText.trim().slice(0, 500),
  };
}

export class StyleEngine {
  private readonly store: ProjectStore;
  private readonly zotero: ZoteroEngine;
  private readonly sidecar: SidecarClient;
  private readonly pluginRoot?: string;
  private jobs = new Map<string, ActiveStyleJob>();

  constructor(options: {
    store: ProjectStore;
    zotero: ZoteroEngine;
    sidecar: SidecarClient;
    pluginRoot?: string;
  }) {
    this.store = options.store;
    this.zotero = options.zotero;
    this.sidecar = options.sidecar;
    this.pluginRoot = options.pluginRoot;
    this.ensureExemplarSchema();
  }

  private getDb(): DatabaseSync {
    return this.zotero.getIndexDb();
  }

  private ensureExemplarSchema(): void {
    const db = this.getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS style_exemplars (
        styleId TEXT NOT NULL,
        exemplarId TEXT NOT NULL,
        role TEXT NOT NULL,
        charCount INTEGER NOT NULL,
        sentenceCount INTEGER NOT NULL,
        sourceLabel TEXT NOT NULL,
        text TEXT NOT NULL,
        PRIMARY KEY (styleId, exemplarId)
      );

      CREATE INDEX IF NOT EXISTS idx_style_exemplars_styleId ON style_exemplars(styleId);

      CREATE VIRTUAL TABLE IF NOT EXISTS style_exemplars_fts USING fts5(
        styleId UNINDEXED,
        exemplarId UNINDEXED,
        role UNINDEXED,
        text,
        tokenize='trigram'
      );
    `);
  }

  /** Replace indexed author exemplar paragraphs for a Style DNA card inside `index.sqlite`. */
  indexStyleExemplars(style: StyleDNA): number {
    this.ensureExemplarSchema();
    const db = this.getDb();
    const exemplars = (style.exemplars ?? []).slice(0, MAX_STYLE_EXEMPLARS);

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM style_exemplars WHERE styleId = ?').run(style.id);
      db.prepare('DELETE FROM style_exemplars_fts WHERE styleId = ?').run(style.id);

      const insertRow = db.prepare(
        `INSERT OR REPLACE INTO style_exemplars(styleId, exemplarId, role, charCount, sentenceCount, sourceLabel, text)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      const insertFts = db.prepare(
        `INSERT INTO style_exemplars_fts(styleId, exemplarId, role, text)
         VALUES (?, ?, ?, ?)`
      );

      for (const ex of exemplars) {
        insertRow.run(
          style.id,
          ex.id,
          ex.role,
          ex.charCount,
          ex.sentenceCount,
          ex.sourceLabel,
          ex.text
        );
        insertFts.run(style.id, ex.id, ex.role, ex.text);
      }

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    return exemplars.length;
  }

  /** Remove all indexed exemplars for a deleted Style DNA card. */
  deleteStyleExemplars(styleId: string): void {
    this.ensureExemplarSchema();
    const db = this.getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM style_exemplars WHERE styleId = ?').run(styleId);
      db.prepare('DELETE FROM style_exemplars_fts WHERE styleId = ?').run(styleId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Retrieve top `limit` (default 4) author exemplar paragraphs strictly scoped
   * to `styleId`, prioritizing matching rhetorical role (`intro`/`literature`/
   * `theory`/`empirical`/`conclusion`) and FTS5 trigram lexical proximity.
   */
  retrieveStyleExemplars(
    styleId: string,
    queryText: string,
    sectionHeading?: string,
    limit = 4,
    projectId?: string
  ): StyleExemplarParagraph[] {
    this.ensureExemplarSchema();
    const db = this.getDb();
    const effectiveLimit = Math.max(1, Math.min(8, limit));

    let allRows = db
      .prepare(
        `SELECT exemplarId, role, charCount, sentenceCount, sourceLabel, text
         FROM style_exemplars WHERE styleId = ?`
      )
      .all(styleId) as unknown as Array<{
      exemplarId: string;
      role: StyleExemplarRole;
      charCount: number;
      sentenceCount: number;
      sourceLabel: string;
      text: string;
    }>;

    // Auto-backfill index if the StyleDNA card has exemplars on disk but wasn't indexed yet.
    if (allRows.length === 0) {
      const style = this.store.getStyleById(styleId, projectId);
      if (style?.exemplars && style.exemplars.length > 0) {
        this.indexStyleExemplars(style);
        allRows = style.exemplars.map((ex) => ({
          exemplarId: ex.id,
          role: ex.role,
          charCount: ex.charCount,
          sentenceCount: ex.sentenceCount,
          sourceLabel: ex.sourceLabel,
          text: ex.text,
        }));
      }
    }

    if (allRows.length === 0) return [];

    const targetRole = inferSectionRole(sectionHeading || queryText);
    const terms = extractSearchTerms(`${sectionHeading ?? ''} ${queryText ?? ''}`);
    const ftsTerms = terms.filter((t) => t.length >= 3);
    const shortTerms = terms.filter((t) => t.length > 0 && t.length < 3);

    const scoreById = new Map<string, number>();

    // 1. Rhetorical role alignment bonus
    for (const row of allRows) {
      let score = 0;
      if (targetRole !== 'general') {
        if (row.role === targetRole) score += 12;
        else if (row.role === 'general') score += 3;
      } else if (row.role === 'general') {
        score += 2;
      }
      // Prefer medium-sized well-structured paragraphs (~160–340 chars)
      const dist = Math.abs(row.charCount - 230);
      score += Math.max(0, 2 - dist / 200);
      scoreById.set(row.exemplarId, score);
    }

    // 2. FTS5 trigram lexical proximity strictly scoped to styleId
    if (ftsTerms.length > 0) {
      const matchQuery = ftsTerms.map(sanitizeFtsToken).join(' OR ');
      try {
        const ftsRows = db
          .prepare(
            `SELECT exemplarId, bm25(style_exemplars_fts) AS rank
             FROM style_exemplars_fts
             WHERE style_exemplars_fts MATCH ? AND styleId = ?
             ORDER BY rank ASC
             LIMIT ?`
          )
          .all(matchQuery, styleId, effectiveLimit * 4) as unknown as Array<{
          exemplarId: string;
          rank: number;
        }>;
        for (const r of ftsRows) {
          const boost = 8 + Math.max(0, -Number(r.rank ?? 0));
          scoreById.set(r.exemplarId, (scoreById.get(r.exemplarId) ?? 0) + boost);
        }
      } catch {
        // ignore FTS syntax edge case
      }
    }

    // 3. 2-char Chinese LIKE supplement strictly scoped to styleId
    for (const term of shortTerms.slice(0, 6)) {
      const likeRows = db
        .prepare(
          `SELECT exemplarId FROM style_exemplars
           WHERE styleId = ? AND text LIKE ?
           LIMIT ?`
        )
        .all(styleId, `%${term}%`, effectiveLimit * 3) as unknown as Array<{
        exemplarId: string;
      }>;
      for (const r of likeRows) {
        scoreById.set(r.exemplarId, (scoreById.get(r.exemplarId) ?? 0) + 3.5);
      }
    }

    return allRows
      .map((row) => ({
        item: {
          id: row.exemplarId,
          text: row.text,
          role: row.role,
          charCount: row.charCount,
          sentenceCount: row.sentenceCount,
          sourceLabel: row.sourceLabel,
        } satisfies StyleExemplarParagraph,
        score: scoreById.get(row.exemplarId) ?? 0,
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, effectiveLimit)
      .map((x) => x.item);
  }

  async uploadSampleChunk(args: StyleUploadChunkArgs): Promise<StyleUploadChunkResult> {
    const res = this.store.makeUploadChunkPath(args);
    if (!res.completed || !res.filePath) {
      return {
        uploadId: args.uploadId,
        completed: false,
        fileName: res.fileName,
      };
    }
    const text = await extractTextFromLocalFile(res.filePath, {
      pluginRoot: this.pluginRoot,
    });
    const cleaned = cleanAcademicText(text);
    return {
      uploadId: args.uploadId,
      completed: true,
      filePath: res.filePath,
      fileName: res.fileName,
      charCount: countEffectiveChars(cleaned),
      extractedPreview: cleaned.slice(0, 200),
    };
  }

  async startExtract(args: StyleExtractStartArgs): Promise<StyleExtractStartResult> {
    const zoteroKeys = args.zoteroItemKeys ?? [];
    const uploadedPaths = args.uploadedFilePaths ?? [];
    if (zoteroKeys.length === 0 && uploadedPaths.length === 0) {
      throw new Error('请至少选择 1 篇 Zotero 范文或上传 1 份本地范文（.docx / .pdf / .txt / .md）。');
    }

    const samples: StyleSampleRef[] = [];
    const corpusParts: string[] = [];
    const sourceLabels: string[] = [];
    const now = new Date().toISOString();

    if (zoteroKeys.length > 0) {
      await this.zotero.ensureItemsIndexed(zoteroKeys);
      for (const itemKey of zoteroKeys) {
        const detail = this.zotero.getItemDetail(itemKey);
        if (!detail.item) continue;
        const pdfChunks = detail.chunks.filter((c) => c.sourceType === 'pdf');
        const chosen =
          pdfChunks.length > 0
            ? pdfChunks.slice(0, 24)
            : detail.chunks.filter((c) => c.sourceType !== 'metadata').slice(0, 12);
        const text = chosen.map((c) => c.text).join('\n\n') || detail.item.abstractNote || '';
        const cleaned = cleanAcademicText(text);
        if (!cleaned) continue;
        corpusParts.push(cleaned);
        sourceLabels.push(detail.item.title);
        samples.push({
          id: `smp_${crypto.randomBytes(4).toString('hex')}`,
          source: 'zotero',
          label: detail.item.title,
          itemKey: detail.item.key,
          charCount: countEffectiveChars(cleaned),
          addedAt: now,
        });
      }
    }

    for (const filePath of uploadedPaths) {
      if (!fs.existsSync(filePath)) continue;
      const text = await extractTextFromLocalFile(filePath, {
        pluginRoot: this.pluginRoot,
      });
      const cleaned = cleanAcademicText(text);
      if (!cleaned) continue;
      const baseLabel = path.basename(filePath);
      corpusParts.push(cleaned);
      sourceLabels.push(baseLabel);
      samples.push({
        id: `smp_${crypto.randomBytes(4).toString('hex')}`,
        source: 'upload',
        label: baseLabel,
        filePath,
        charCount: countEffectiveChars(cleaned),
        addedAt: now,
      });
    }

    if (corpusParts.length === 0) {
      throw new Error('所选范文中未提取到有效中文/英文正文文本，请检查 PDF 或文档内容。');
    }

    // Stage 1: Deterministic Chinese deep stylometry + role-classified exemplar extraction
    const fullCorpus = corpusParts.join('\n\n');
    const stats = analyzeChineseStyle(fullCorpus);
    const exemplars = extractStyleExemplars(corpusParts, sourceLabels, MAX_STYLE_EXEMPLARS);
    const sampleExcerpts = corpusParts.map((part) => part.slice(0, 1200));
    const prompt = buildStyleExtractionPrompt(args.name.trim() || '自定义文风', sampleExcerpts, stats);

    const jobId = `stylejob_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const settings = this.store.getSettings();
    const model = args.model?.trim() || DEFAULT_MODEL_ID;

    const job: ActiveStyleJob = {
      jobId,
      name: args.name.trim() || '自定义文风',
      scope: args.scope,
      ...(args.projectId ? { projectId: args.projectId } : {}),
      samples,
      exemplars,
      stats,
      prompt,
      model,
      startedAtMs: Date.now(),
      status: 'running',
      conversationId: settings.styleAnalysisConversationId,
      turnCounted: false,
    };
    this.jobs.set(jobId, job);

    // Stage 2: Dispatch to dedicated permanent `[论文工作台 · 文风分析]` session.
    try {
      if (settings.styleAnalysisConversationId && settings.styleTurnsSinceLastCompact > 0) {
        try {
          const compactRes = await this.sidecar.compact({
            conversationId: settings.styleAnalysisConversationId,
          });
          job.compactSidecarJobId = compactRes.jobId;
        } catch {
          // Safe degradation: proceed without blocking style extraction.
        }
      }

      const askRes = await this.sidecar.ask({
        conversationId: settings.styleAnalysisConversationId,
        title: STYLE_CONVERSATION_TITLE,
        model,
        prompt,
      });
      job.sidecarJobId = askRes.jobId;
      job.conversationId = askRes.conversationId ?? settings.styleAnalysisConversationId;
      job.status = askRes.status === 'draining_previous' ? 'draining_previous' : 'running';
    } catch (err) {
      job.status = 'error';
      job.error = err instanceof Error ? err.message : 'Sidecar 未就绪，无法执行二阶段文风提炼。';
    }

    return {
      jobId,
      stats,
      sampleCount: samples.length,
    };
  }

  async pollExtract(jobId: string): Promise<StyleExtractJobStatus> {
    const job = this.jobs.get(jobId);
    if (!job) {
      return {
        jobId,
        status: 'error',
        elapsedMs: 0,
        error: `未找到文风提炼任务：${jobId}`,
      };
    }

    if (job.status === 'done' || job.status === 'error' || job.status === 'cancelled') {
      return {
        jobId,
        status: job.status,
        elapsedMs: Date.now() - job.startedAtMs,
        ...(job.style ? { style: job.style } : {}),
        ...(job.error ? { error: job.error } : {}),
        ...(job.modelUsed ? { modelUsed: job.modelUsed } : {}),
        ...(job.conversationId !== undefined ? { conversationId: job.conversationId } : {}),
      };
    }

    if (job.compactSidecarJobId) {
      try {
        const cJob = await this.sidecar.getJob(job.compactSidecarJobId);
        if (cJob.status === 'done') {
          job.compactSidecarJobId = undefined;
          this.store.updateSettings({
            styleTurnsSinceLastCompact: 0,
            styleLastCompactedAt: new Date().toISOString(),
          });
        } else if (cJob.status === 'error' || cJob.status === 'cancelled') {
          job.compactSidecarJobId = undefined;
        }
      } catch {
        job.compactSidecarJobId = undefined;
      }
    }

    if (!job.sidecarJobId) {
      job.status = 'error';
      job.error = job.error || '文风提炼任务尚未建立 Sidecar 作业。';
      return {
        jobId,
        status: 'error',
        elapsedMs: Date.now() - job.startedAtMs,
        error: job.error,
      };
    }

    try {
      const sJob = await this.sidecar.getJob(job.sidecarJobId);
      if (sJob.conversationId && sJob.conversationId !== this.store.getSettings().styleAnalysisConversationId) {
        this.store.updateSettings({ styleAnalysisConversationId: sJob.conversationId });
        job.conversationId = sJob.conversationId;
      }

      if (sJob.status === 'draining_previous') {
        job.status = 'draining_previous';
      } else if (sJob.status === 'queued') {
        job.status = 'queued';
      } else if (sJob.status === 'compacting') {
        job.status = 'compacting';
      } else if (sJob.status === 'running') {
        job.status = 'running';
      } else if (sJob.status === 'cancelled') {
        job.status = 'cancelled';
      } else if (sJob.status === 'error') {
        job.status = 'error';
        job.error = sJob.error || '文风提炼失败';
      } else if (sJob.status === 'done') {
        job.modelUsed = sJob.modelUsed;
        if (!job.turnCounted) {
          job.turnCounted = true;
          const settings = this.store.getSettings();
          this.store.updateSettings({
            styleTurnsSinceLastCompact: (settings.styleTurnsSinceLastCompact ?? 0) + 1,
          });
        }
        const qualitative = parseStyleJson(sJob.content ?? '');
        const now = new Date().toISOString();
        const dna: StyleDNA = {
          id: `style_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
          name: job.name,
          scope: job.scope,
          ...(job.scope === 'project' && job.projectId ? { projectId: job.projectId } : {}),
          ...(qualitative.description ? { description: qualitative.description } : {}),
          createdAt: now,
          updatedAt: now,
          samples: job.samples,
          stats: job.stats,
          exemplars: job.exemplars,
          lexicalPreferences:
            qualitative.lexicalPreferences.length > 0
              ? qualitative.lexicalPreferences
              : job.stats.discourseMarkers.map((m) => m.word).slice(0, 10),
          lexicalAvoidances: qualitative.lexicalAvoidances,
          ...(qualitative.sentenceOpeners.length > 0
            ? { sentenceOpeners: qualitative.sentenceOpeners }
            : {}),
          ...(qualitative.antiPatterns.length > 0
            ? { antiPatterns: qualitative.antiPatterns }
            : {}),
          rhythmRules: qualitative.rhythmRules,
          reasoningChain: qualitative.reasoningChain,
          ...(qualitative.rawSummary ? { rawSummary: qualitative.rawSummary } : {}),
        };
        const saved = this.store.saveStyle(dna);
        this.indexStyleExemplars(saved);
        job.style = saved;
        job.status = 'done';
      }
    } catch (err) {
      job.status = 'error';
      job.error = err instanceof Error ? err.message : '轮询文风提炼任务失败';
    }

    return {
      jobId,
      status: job.status,
      elapsedMs: Date.now() - job.startedAtMs,
      ...(job.style ? { style: job.style } : {}),
      ...(job.error ? { error: job.error } : {}),
      ...(job.modelUsed ? { modelUsed: job.modelUsed } : {}),
      ...(job.conversationId !== undefined ? { conversationId: job.conversationId } : {}),
    };
  }
}
