/**
 * Layered zero-fabrication grounding prompt builder, recency-anchored deep
 * style mirror injection, JSON delimiter parser, deterministic [E1..Ek]
 * post-validator, 1-shot strict repair prompt builder, and surgical style
 * calibration prompt builder.
 */

import { DEFAULT_AI_CLICHE_PHRASES } from './chinese-style';
import {
  GROUNDING_JSON_END,
  GROUNDING_JSON_START,
  type AiStructuredPayload,
  type AiTaskKind,
  type GroundedSegment,
  type GroundingMode,
  type OutlineItem,
  type SegmentRelation,
  type StyleDNA,
  type StyleExemplarParagraph,
  type StyleFidelityReport,
  type StyleStrength,
  type VoiceSignature,
  type ZoteroEvidenceChunk,
} from './types';

export interface GroundedPromptInput {
  taskKind: AiTaskKind;
  mode: GroundingMode;
  instruction: string;
  selectedText?: string;
  contextBefore?: string;
  contextAfter?: string;
  outline?: OutlineItem[];
  evidenceChunks?: ZoteroEvidenceChunk[];
  styleDna?: StyleDNA | null;
  styleEnabled?: boolean;
  styleStrength?: StyleStrength;
  dynamicExemplars?: StyleExemplarParagraph[];
  prevChunkAnchor?: string;
}

export interface StyleCalibrationPromptInput {
  mode: GroundingMode;
  originalDraft: string;
  segments?: GroundedSegment[];
  styleDna: StyleDNA;
  fidelityReport: StyleFidelityReport;
  dynamicExemplars?: StyleExemplarParagraph[];
  evidenceWithIds?: ZoteroEvidenceChunk[];
  strength?: StyleStrength;
}

const TASK_LABELS: Record<AiTaskKind, string> = {
  selection_cited_rewrite: '文献支撑改写（严格锚定所选 Zotero 原文）',
  selection_style: '文风重塑（保持原意，按文风基因卡调整中文韵律与用词）',
  selection_logic: '强化逻辑链（梳理既有论述的因果与衔接，严禁新增事实）',
  selection_condense: '精简凝练（压缩冗余，保留全部核心信息与原有限定条件）',
  selection_expand: '扩写论证（严格依据所选文献证据补强论证）',
  selection_custom: '选中文本自定义指令',
  caret_chat: '光标处学术问答与撰写',
  style_extract: '文风基因卡提炼',
};

const STRENGTH_LABELS: Record<StyleStrength, string> = {
  light: '轻度借鉴（适度参考句长节奏与书面语质感）',
  standard: '标准复刻（贴合平均句长、波动率、长短句比例与常用学术表达）',
  strict: '高度贴合（严格复刻句式韵律、「的」字密度、起笔方式、避讳表与论证骨架）',
};

const VOICE_LABELS: Record<VoiceSignature, string> = {
  impersonal: '无主句/第三人称客观叙述（禁用「我们」「笔者」「我」）',
  benwen: '以「本文」为主的学术视角',
  benyanjiu: '以「本研究/本论文」为主的学术视角',
  bizhe: '以「笔者/本人」为主的学者视角',
  mixed: '混合视角（客观陈述为主，适度使用「本文/本研究」）',
};

export function assignEvidenceIds(chunks: ZoteroEvidenceChunk[]): ZoteroEvidenceChunk[] {
  return chunks.map((chunk, idx) => ({
    ...chunk,
    evidenceId: `E${idx + 1}`,
  }));
}

function formatOutlineBlock(outline?: OutlineItem[]): string {
  if (!outline || outline.length === 0) return '（当前文档尚无标题大纲）';
  return outline
    .map((item) => {
      const indent = '  '.repeat(Math.max(0, item.level - 1));
      return `${indent}- H${item.level} ${item.text}（约${item.charCount}字）`;
    })
    .join('\n');
}

function formatStyleMirrorBlock(
  styleDna?: StyleDNA | null,
  enabled?: boolean,
  strength?: StyleStrength,
  dynamicExemplars?: StyleExemplarParagraph[],
  prevChunkAnchor?: string
): string {
  if (!styleDna || !enabled) return '';
  const s = styleDna.stats;
  const effStrength = strength ?? 'standard';
  const parts: string[] = [
    `【高优先级文风镜像锚点：${styleDna.name} | 贴合强度：${STRENGTH_LABELS[effStrength]}】`,
    `- 句长与波动目标：整句均长 ${s.meanSentenceLen.toFixed(1)} 字（中位数 ${s.medianSentenceLen.toFixed(1)}，P90 ${s.p90SentenceLen.toFixed(1)}${s.sentenceLengthStdDev !== undefined ? `，标准差 ${s.sentenceLengthStdDev.toFixed(1)} 字` : ''}），分句均长 ${s.meanClauseLen.toFixed(1)} 字。`,
    `- 长短句节奏配比：短句(<15字) ${Math.round(s.shortRatio * 100)}% / 中句(15-35字) ${Math.round(s.mediumRatio * 100)}% / 长句(>35字) ${Math.round(s.longRatio * 100)}%${s.alternationScore > 0 ? `，交替率 ${Math.round(s.alternationScore * 100)}%` : ''}${s.shortToLongTransitionRate !== undefined ? `，短长跳变率 ${Math.round(s.shortToLongTransitionRate * 100)}%` : ''}。`,
  ];

  if (s.deParticlePer100Chars !== undefined) {
    parts.push(`- 虚词密度目标：「的」字密度控制在约 ${s.deParticlePer100Chars.toFixed(1)} 个/百字（避免长定语堆叠）。`);
  }
  if (s.punctuationProfile) {
    const p = s.punctuationProfile;
    parts.push(
      `- 标点节律/百字：逗号 ${p.commaPer100.toFixed(1)}、分号 ${p.semicolonPer100.toFixed(1)}、冒号 ${p.colonPer100.toFixed(1)}、破折号 ${p.dashPer100.toFixed(1)}、括号 ${p.parenPer100.toFixed(1)}。`
    );
  }
  if (s.voiceSignature) {
    parts.push(`- 叙述视角约束：${VOICE_LABELS[s.voiceSignature]}。`);
  }
  if (s.hedgingMarkers && s.hedgingMarkers.length > 0) {
    parts.push(`- 慎用/缓和语气词偏好：${s.hedgingMarkers.join('、')}。`);
  }
  if (styleDna.sentenceOpeners && styleDna.sentenceOpeners.length > 0) {
    parts.push(`- 常用句首起笔：${styleDna.sentenceOpeners.join(' / ')}`);
  }
  if (styleDna.lexicalPreferences.length > 0) {
    parts.push(`- 偏好学术表达：${styleDna.lexicalPreferences.join('、')}`);
  }

  const clicheBlacklist = s.aiClicheBlacklist ?? DEFAULT_AI_CLICHE_PHRASES;
  const avoidList = Array.from(
    new Set([...styleDna.lexicalAvoidances, ...clicheBlacklist])
  ).slice(0, 32);
  if (avoidList.length > 0) {
    parts.push(`- 严禁出现的 AI 套话与避讳表达：${avoidList.join('、')}`);
  }
  if (styleDna.antiPatterns && styleDna.antiPatterns.length > 0) {
    parts.push(`- 禁用 LLM 惯性写法：${styleDna.antiPatterns.join('；')}`);
  }
  if (styleDna.rhythmRules.length > 0) {
    parts.push(`- 韵律执行纪律：${styleDna.rhythmRules.join('；')}`);
  }
  if (styleDna.reasoningChain.length > 0) {
    parts.push(`- 论证逻辑骨架：${styleDna.reasoningChain.join(' → ')}`);
  }

  const exemplars =
    dynamicExemplars && dynamicExemplars.length > 0
      ? dynamicExemplars.slice(0, 4)
      : (styleDna.exemplars ?? []).slice(0, 3);
  if (exemplars.length > 0) {
    parts.push('');
    parts.push(
      '【原作者真实语段范例（仅模仿笔法/句法/韵律/论证推进，严禁借用其中任何研究对象、数据或事实！）】'
    );
    exemplars.forEach((ex, idx) => {
      parts.push(`范例 ${idx + 1}（${ex.role} | ${ex.sourceLabel}）：\n${ex.text}`);
    });
  }

  if (prevChunkAnchor?.trim()) {
    parts.push('');
    parts.push(
      `【前序段落韵律衔接锚点（仅保持句法与语气连贯，勿重复前文内容）】\n${prevChunkAnchor.trim()}`
    );
  }

  return parts.join('\n');
}

function formatEvidenceBlock(chunks: ZoteroEvidenceChunk[]): string {
  if (chunks.length === 0) return '（无可用文献原文切片）';
  return chunks
    .map((chunk, idx) => {
      const eid = chunk.evidenceId ?? `E${idx + 1}`;
      const meta = [
        chunk.authorsLabel,
        chunk.year,
        chunk.itemTitle ? `《${chunk.itemTitle}》` : undefined,
        chunk.pageLabel ? `${chunk.pageLabel}` : undefined,
        chunk.sourceType !== 'pdf' ? `[${chunk.sourceType}]` : undefined,
      ]
        .filter(Boolean)
        .join(' · ');
      const body = chunk.annotationComment
        ? `${chunk.text}\n  [批注] ${chunk.annotationComment}`
        : chunk.text;
      return `[${eid}] ${meta || chunk.itemKey}\n原文：${body}`;
    })
    .join('\n\n');
}

/** Package a Type A (`library`) or Type B (`manuscript`) task prompt with strict JSON contract. */
export function buildGroundedPrompt(input: GroundedPromptInput): {
  prompt: string;
  evidenceWithIds: ZoteroEvidenceChunk[];
  allowedEvidenceIds: string[];
} {
  const isLibrary = input.mode === 'library';
  const evidenceWithIds = isLibrary ? assignEvidenceIds(input.evidenceChunks ?? []) : [];
  const allowedEvidenceIds = evidenceWithIds.map((c) => c.evidenceId!);

  const sections: string[] = [];
  sections.push(
    [
      '你是「论文工作台」的严谨中文学术写作助手。',
      `当前任务：${TASK_LABELS[input.taskKind]}`,
      `约束模式：${isLibrary ? 'A 类「文献库藏」（严格零造句防线）' : 'B 类「仅基于本稿」（仅限原句与本稿既有内容）'}`,
    ].join('\n')
  );

  if (isLibrary) {
    sections.push(
      [
        '【A 类硬约束 — 文献库藏零造句防线】',
        '1. 你只能基于下方提供的 [E1]…[Ek] 真实原文切片进行直接引用（direct_quote）或忠实改写（paraphrase）。',
        '2. 严禁造句：禁止补充任何原文切片中未出现的事实、数据、推论、过渡判断或外部文献，禁止虚构 [E...] 编号。',
        '3. 每一条输出 segment 都必须在 evidenceIds 数组中绑定至少一个真实存在且直接支撑该句的编号（如 ["E1"]）。',
        '4. 若所选文献切片不足以支撑用户要求或问题，必须返回 grounded: false，在 missingEvidenceReason 中明确说明缺失证据点，并在 closestEvidenceIds 中列出最接近的 1–3 个真实编号；segments 可留空或仅写有明确依据的片段。',
        '5. 不要在 text 中自行手写参考文献列表或编造作者年份，正文引文角标由系统后端依据 evidenceIds 自动生成。',
      ].join('\n')
    );
  } else {
    sections.push(
      [
        '【B 类硬约束 — 仅基于本稿】',
        '1. 仅允许基于下方用户选中原句与当前论文上下文进行语病修正、文风重塑、逻辑衔接优化、精简或既有内容梳理。',
        '2. 绝对禁止引入原稿中不存在的新事实、新数据、新观点或新引文。',
        '3. 所有输出 segment 的 relation 设为 "manuscript_only"，evidenceIds 设为 []，grounded 设为 true。',
      ].join('\n')
    );
  }

  sections.push(`【当前论文大纲】\n${formatOutlineBlock(input.outline)}`);

  const before = (input.contextBefore ?? '').slice(-1500);
  const after = (input.contextAfter ?? '').slice(0, 1500);
  if (before || after) {
    sections.push(
      [
        '【当前光标/选区周边正文窗口】',
        before ? `前文：\n${before}` : '',
        after ? `后文：\n${after}` : '',
      ]
        .filter(Boolean)
        .join('\n\n')
    );
  }

  if (input.selectedText?.trim()) {
    sections.push(`【用户选中文本】\n${input.selectedText.trim()}`);
  }

  if (isLibrary) {
    sections.push(`【本轮唯一允许引用的文献原文切片】\n${formatEvidenceBlock(evidenceWithIds)}`);
  }

  // Recency-anchored tail placement: maximizes style adherence across long chats & /compact!
  const styleMirrorBlock = formatStyleMirrorBlock(
    input.styleDna,
    input.styleEnabled,
    input.styleStrength,
    input.dynamicExemplars,
    input.prevChunkAnchor
  );
  if (styleMirrorBlock) {
    sections.push(styleMirrorBlock);
  }

  sections.push(`【用户指令】\n${input.instruction.trim()}`);

  sections.push(
    [
      '【输出格式要求（必须严格遵守）】',
      `请只输出被 ${GROUNDING_JSON_START} 和 ${GROUNDING_JSON_END} 包裹的合法 JSON 对象，不要输出多余说明或思考过程：`,
      GROUNDING_JSON_START,
      JSON.stringify(
        {
          grounded: true,
          segments: [
            {
              text: isLibrary ? '忠实改写或直接引用的学术陈述句。' : '优化后的学术表达。',
              relation: isLibrary ? 'paraphrase' : 'manuscript_only',
              evidenceIds: isLibrary ? ['E1'] : [],
            },
          ],
          missingEvidenceReason: '',
          closestEvidenceIds: [],
        },
        null,
        2
      ),
      GROUNDING_JSON_END,
    ].join('\n')
  );

  return {
    prompt: sections.join('\n\n'),
    evidenceWithIds,
    allowedEvidenceIds,
  };
}

/**
 * Build a surgical 1-shot style calibration prompt rewriting ONLY drifted or
 * AI-cliché sentences while strictly preserving every `[E1..Ek]` binding.
 */
export function buildStyleCalibrationPrompt(input: StyleCalibrationPromptInput): string {
  const isLibrary = input.mode === 'library';
  const evidenceWithIds = input.evidenceWithIds ?? [];
  const allowedIds = evidenceWithIds.map((e) => e.evidenceId).filter(Boolean).join('、');

  const issues: string[] = [];
  if (input.fidelityReport.aiClicheHits.length > 0) {
    issues.push(`1. 必须剔除的 AI 套话/避讳词：${input.fidelityReport.aiClicheHits.join('、')}`);
  }
  if (Math.abs(input.fidelityReport.lengthDeltaChars) > 8) {
    issues.push(
      `2. 句长偏离目标 ${input.fidelityReport.lengthDeltaChars > 0 ? '+' : ''}${input.fidelityReport.lengthDeltaChars.toFixed(1)} 字（目标均长 ${input.styleDna.stats.meanSentenceLen.toFixed(1)} 字，请拆分过长句或合并过碎句）。`
    );
  }
  if (input.fidelityReport.deParticleDelta > 1.5) {
    issues.push(
      `3. 「的」字密度偏差 ${input.fidelityReport.deParticleDelta.toFixed(1)}/百字（目标约 ${(input.styleDna.stats.deParticlePer100Chars ?? 4.5).toFixed(1)} 个/百字，请精简冗长定语链）。`
    );
  }
  if (input.fidelityReport.driftedSentences.length > 0) {
    issues.push('4. 需重点微调的漂移句：\n' + input.fidelityReport.driftedSentences.map((s) => `   - ${s}`).join('\n'));
  }

  const mirror = formatStyleMirrorBlock(
    input.styleDna,
    true,
    input.strength ?? 'standard',
    input.dynamicExemplars
  );

  const sections = [
    '【文风校准微调（最后一次手术式改写）】',
    `上轮草稿文风贴合度仅 ${input.fidelityReport.score}%（未达目标）。请你**只改写下列漂移句与套话**，让行文自然贴合目标作者笔法，其余已贴合的句子尽量保持不动。`,
    isLibrary
      ? `【零造句铁律】绝对不得增删、篡改任何事实判断、数字或文献绑定；每个 segment 必须完整保留合法 evidenceIds（仅限 [${allowedIds || '无'}]）！`
      : '【仅基于本稿铁律】绝对不得新增任何事实、数据或外部引文；所有 segment 保持 relation="manuscript_only"、evidenceIds=[]。',
    issues.length > 0 ? `【具体待校准项】\n${issues.join('\n')}` : '',
    `【待校准草稿】\n${
      input.segments && input.segments.length > 0
        ? JSON.stringify(
            {
              grounded: true,
              segments: input.segments.map((s) => ({
                text: s.text,
                relation: s.relation,
                evidenceIds: s.evidenceIds,
              })),
            },
            null,
            2
          )
        : input.originalDraft
    }`,
    isLibrary && evidenceWithIds.length > 0
      ? `【原文献切片核对基准】\n${formatEvidenceBlock(evidenceWithIds)}`
      : '',
    mirror,
    [
      '【输出格式要求】',
      `请只输出被 ${GROUNDING_JSON_START} 和 ${GROUNDING_JSON_END} 包裹的合法 JSON 对象：`,
      GROUNDING_JSON_START,
      JSON.stringify(
        {
          grounded: true,
          segments: [
            {
              text: '校准后的学术表达。',
              relation: isLibrary ? 'paraphrase' : 'manuscript_only',
              evidenceIds: isLibrary ? ['E1'] : [],
            },
          ],
          missingEvidenceReason: '',
          closestEvidenceIds: [],
        },
        null,
        2
      ),
      GROUNDING_JSON_END,
    ].join('\n'),
  ].filter(Boolean);

  return sections.join('\n\n');
}

interface RawParsedPayload {
  grounded?: unknown;
  segments?: unknown;
  missingEvidenceReason?: unknown;
  closestEvidenceIds?: unknown;
}

function normalizeRelation(raw: unknown, mode: GroundingMode): SegmentRelation {
  if (raw === 'direct_quote' || raw === 'paraphrase' || raw === 'manuscript_only') {
    return raw;
  }
  return mode === 'library' ? 'paraphrase' : 'manuscript_only';
}

function normalizeEvidenceId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^\[|\]$/g, '').toUpperCase();
  if (!/^E\d+$/.test(cleaned)) return null;
  return cleaned;
}

function extractCandidateJsonStrings(rawText: string): string[] {
  const candidates: string[] = [];
  const startIdx = rawText.indexOf(GROUNDING_JSON_START);
  const endIdx = rawText.indexOf(GROUNDING_JSON_END);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    candidates.push(rawText.slice(startIdx + GROUNDING_JSON_START.length, endIdx).trim());
  }
  const fenceMatches = rawText.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi);
  for (const m of fenceMatches) {
    if (m[1]?.trim()) candidates.push(m[1].trim());
  }
  const firstBrace = rawText.indexOf('{');
  const lastBrace = rawText.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(rawText.slice(firstBrace, lastBrace + 1).trim());
  }
  return candidates;
}

/**
 * Parse structured payload from delimited model output. Never throws;
 * falls back cleanly to a single unverified segment if JSON is malformed.
 */
export function parseGroundedResponse(
  rawText: string,
  mode: GroundingMode
): { parsed: AiStructuredPayload; parseOk: boolean; parseError?: string } {
  const trimmed = rawText.trim();
  const candidates = extractCandidateJsonStrings(trimmed);

  for (const candidate of candidates) {
    try {
      const obj = JSON.parse(candidate) as RawParsedPayload;
      if (obj && typeof obj === 'object') {
        const rawSegments = Array.isArray(obj.segments) ? obj.segments : [];
        const segments: GroundedSegment[] = [];
        for (const item of rawSegments) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          const text = typeof rec.text === 'string' ? rec.text.trim() : '';
          if (!text) continue;
          const rawIds = Array.isArray(rec.evidenceIds) ? rec.evidenceIds : [];
          const evidenceIds: string[] = [];
          for (const rawId of rawIds) {
            const norm = normalizeEvidenceId(rawId);
            if (norm) {
              if (!evidenceIds.includes(norm)) evidenceIds.push(norm);
            } else if (typeof rawId === 'string' && rawId.trim()) {
              evidenceIds.push(rawId.trim());
            }
          }
          segments.push({
            text,
            relation: normalizeRelation(rec.relation, mode),
            evidenceIds,
            verified: mode === 'manuscript',
          });
        }
        const closestIds = Array.isArray(obj.closestEvidenceIds)
          ? obj.closestEvidenceIds
              .map((v) => normalizeEvidenceId(v))
              .filter((v): v is string => Boolean(v))
          : [];
        const grounded =
          typeof obj.grounded === 'boolean'
            ? obj.grounded
            : mode === 'manuscript' || segments.length > 0;
        const missingEvidenceReason =
          typeof obj.missingEvidenceReason === 'string' && obj.missingEvidenceReason.trim()
            ? obj.missingEvidenceReason.trim()
            : undefined;
        const plainText = segments.map((s) => s.text).join('');

        return {
          parseOk: true,
          parsed: {
            grounded,
            segments,
            ...(missingEvidenceReason ? { missingEvidenceReason } : {}),
            ...(closestIds.length > 0 ? { closestEvidenceIds: Array.from(new Set(closestIds)) } : {}),
            plainText,
          },
        };
      }
    } catch {
      // Try next candidate.
    }
  }

  const fallbackText = trimmed
    .replaceAll(GROUNDING_JSON_START, '')
    .replaceAll(GROUNDING_JSON_END, '')
    .trim();

  return {
    parseOk: false,
    parseError: '模型未返回可解析的 JSON 结构化载荷',
    parsed: {
      grounded: mode === 'manuscript',
      segments: fallbackText
        ? [
            {
              text: fallbackText,
              relation: mode === 'manuscript' ? 'manuscript_only' : 'paraphrase',
              evidenceIds: [],
              verified: mode === 'manuscript',
              ...(mode === 'library' ? { warning: '返回格式异常，未能自动校验文献来源' } : {}),
            },
          ]
        : [],
      plainText: fallbackText,
    },
  };
}

export interface GroundingValidationResult {
  valid: boolean;
  needsRetry: boolean;
  mode: GroundingMode;
  payload: AiStructuredPayload;
  issues: string[];
  invalidIds: string[];
  ungroundedSegmentIndices: number[];
}

const INLINE_E_TAG_REGEX = /\[E(\d+)\]/gi;

function isSubstantiveText(text: string): boolean {
  const stripped = text.replace(/[\s，。；：、！？,.!?;:"'“”‘’()（）\[\]【】—\-]/g, '');
  return stripped.length >= 2;
}

/**
 * Deterministic post-validator enforcing Type A `[E1..Ek]` anchoring and
 * Type B `manuscript_only` isolation.
 */
export function validateGrounding(
  payload: AiStructuredPayload,
  allowedEvidenceIds: string[],
  mode: GroundingMode
): GroundingValidationResult {
  const allowedSet = new Set(allowedEvidenceIds.map((id) => id.trim().toUpperCase()));
  const issues: string[] = [];
  const invalidIds = new Set<string>();
  const ungroundedSegmentIndices: number[] = [];

  if (mode === 'manuscript') {
    const cleanedSegments: GroundedSegment[] = payload.segments.map((seg, idx) => {
      const badIds: string[] = [];
      for (const m of seg.text.matchAll(INLINE_E_TAG_REGEX)) {
        badIds.push(`E${m[1]}`);
      }
      if (seg.evidenceIds.length > 0) {
        for (const eid of seg.evidenceIds) {
          badIds.push(eid);
        }
      }
      if (badIds.length > 0) {
        badIds.forEach((id) => invalidIds.add(id));
        issues.push(`第 ${idx + 1} 段在「仅基于本稿」模式下混入了外部文献编号：${badIds.join(', ')}`);
        return {
          ...seg,
          relation: 'manuscript_only',
          evidenceIds: [],
          verified: false,
          invalidEvidenceIds: Array.from(new Set(badIds)),
          warning: '仅基于本稿模式不允许引入外部文献编号',
        };
      }
      return {
        ...seg,
        relation: 'manuscript_only',
        evidenceIds: [],
        verified: true,
        warning: undefined,
        invalidEvidenceIds: undefined,
      };
    });

    const hasUnverified = cleanedSegments.some((s) => !s.verified);
    return {
      valid: !hasUnverified,
      needsRetry: false,
      mode,
      payload: {
        ...payload,
        grounded: true,
        segments: cleanedSegments,
        closestEvidenceIds: [],
        hasUnverifiedSegments: hasUnverified,
        plainText: cleanedSegments.map((s) => s.text).join(''),
      },
      issues,
      invalidIds: Array.from(invalidIds),
      ungroundedSegmentIndices,
    };
  }

  const validatedClosest = (payload.closestEvidenceIds ?? []).filter((id) => {
    const ok = allowedSet.has(id.toUpperCase());
    if (!ok) {
      invalidIds.add(id);
      issues.push(`closestEvidenceIds 包含不存在的证据编号：${id}`);
    }
    return ok;
  });

  const validatedSegments: GroundedSegment[] = payload.segments.map((seg, idx) => {
    const segmentInvalid = new Set<string>();
    const validIds: string[] = [];

    for (const rawId of seg.evidenceIds) {
      const normalized = rawId.trim().toUpperCase();
      if (allowedSet.has(normalized)) {
        if (!validIds.includes(normalized)) validIds.push(normalized);
      } else {
        segmentInvalid.add(rawId);
        invalidIds.add(rawId);
      }
    }

    for (const m of seg.text.matchAll(INLINE_E_TAG_REGEX)) {
      const tagId = `E${m[1]}`;
      if (!allowedSet.has(tagId)) {
        segmentInvalid.add(tagId);
        invalidIds.add(tagId);
      }
    }

    const substantive = isSubstantiveText(seg.text);
    const missingBinding = substantive && validIds.length === 0;
    const hasInvalid = segmentInvalid.size > 0;

    if (hasInvalid) {
      issues.push(
        `第 ${idx + 1} 段引用了不存在或越界的文献编号：${Array.from(segmentInvalid).join(', ')}`
      );
    }
    if (missingBinding) {
      ungroundedSegmentIndices.push(idx);
      issues.push(`第 ${idx + 1} 段为实质性论述，但未绑定任何有效 [E1..Ek] 证据编号`);
    }

    if (hasInvalid || missingBinding) {
      const warningParts: string[] = [];
      if (hasInvalid) warningParts.push(`无效证据编号 ${Array.from(segmentInvalid).join('/')}`);
      if (missingBinding) warningParts.push('未匹配所选文献原文');
      return {
        ...seg,
        evidenceIds: validIds,
        verified: false,
        ...(hasInvalid ? { invalidEvidenceIds: Array.from(segmentInvalid) } : {}),
        warning: warningParts.join('；'),
      };
    }

    return {
      ...seg,
      evidenceIds: validIds,
      verified: true,
      warning: undefined,
      invalidEvidenceIds: undefined,
    };
  });

  const honestRefusal =
    payload.grounded === false &&
    invalidIds.size === 0 &&
    ungroundedSegmentIndices.length === 0;

  const hasUnverifiedSegments = validatedSegments.some((s) => !s.verified);
  const emptyWhenClaimingGrounded =
    payload.grounded === true && validatedSegments.length === 0;
  if (emptyWhenClaimingGrounded) {
    issues.push('模型声称 grounded=true，但未返回任何有效论述段落');
  }

  const valid =
    honestRefusal ||
    (!hasUnverifiedSegments && invalidIds.size === 0 && !emptyWhenClaimingGrounded);

  const needsRetry = !valid && allowedEvidenceIds.length > 0;

  const { closestEvidenceIds: _rawClosest, ...restPayload } = payload;

  return {
    valid,
    needsRetry,
    mode,
    payload: {
      ...restPayload,
      segments: validatedSegments,
      ...(validatedClosest.length > 0 ? { closestEvidenceIds: validatedClosest } : {}),
      hasUnverifiedSegments,
      plainText: validatedSegments.map((s) => s.text).join(''),
    },
    issues,
    invalidIds: Array.from(invalidIds),
    ungroundedSegmentIndices,
  };
}

/**
 * Build a strict 1-shot rewrite prompt when Type A post-validation fails.
 */
export function buildStrictRepairPrompt(
  originalPrompt: string,
  validation: GroundingValidationResult,
  allowedEvidenceIds: string[]
): string {
  const allowedList =
    allowedEvidenceIds.length > 0 ? allowedEvidenceIds.join('、') : '（无）';

  const violationLines = validation.issues.map((issue, idx) => `${idx + 1}. ${issue}`);

  return [
    '【系统自动校验未通过 — 严格纠偏重写（最后一次尝试）】',
    '你上一轮的输出未通过程序化零造句核验，具体违规项如下：',
    ...violationLines,
    '',
    `本轮唯一合法的证据编号集合为：[${allowedList}]。`,
    '请严格按以下要求重新输出：',
    '1. 严禁引用上述集合以外的任何编号，严禁保留没有原文依据的判断或过渡造句。',
    '2. 每条实质性论述 segment 都必须直接对应上述某个真实切片并填入 evidenceIds。',
    '3. 若确实无法由上述切片直接支撑，请坦诚返回 grounded: false，在 missingEvidenceReason 中说明证据缺口，并将最接近的合法编号填入 closestEvidenceIds。',
    `4. 仅输出 ${GROUNDING_JSON_START} ... ${GROUNDING_JSON_END} 包裹的合法 JSON。`,
    '',
    '【上一轮待纠偏内容】',
    JSON.stringify(
      {
        grounded: validation.payload.grounded,
        segments: validation.payload.segments.map((s) => ({
          text: s.text,
          relation: s.relation,
          evidenceIds: s.evidenceIds,
        })),
        missingEvidenceReason: validation.payload.missingEvidenceReason ?? '',
        closestEvidenceIds: validation.payload.closestEvidenceIds ?? [],
      },
      null,
      2
    ),
    '',
    '【原始任务与唯一原文切片参考】',
    originalPrompt,
  ].join('\n');
}
