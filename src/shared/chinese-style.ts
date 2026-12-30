/**
 * Chinese-first academic prose cleaner, sentence/clause splitter with English
 * decimal & abbreviation protection, deep stylometry analyzer, exemplar
 * classifier, deterministic style fidelity scorer, and long-text chunker.
 */

import type {
  CadenceStats,
  DiscourseMarkerStat,
  PunctuationProfile,
  StyleDNA,
  StyleExemplarParagraph,
  StyleExemplarRole,
  StyleFidelityReport,
  StyleStrength,
  VoiceSignature,
} from './types';

const ENGLISH_ABBREVIATIONS = new Set([
  'e.g',
  'i.e',
  'et al',
  'fig',
  'tab',
  'eq',
  'ref',
  'dr',
  'prof',
  'mr',
  'mrs',
  'ms',
  'vol',
  'no',
  'pp',
  'p',
  'vs',
  'cf',
  'ed',
  'eds',
  'al',
  'inc',
  'ltd',
  'co',
  'u.s',
  'u.k',
  'sec',
  'ch',
  'st',
]);

export const ACADEMIC_DISCOURSE_MARKERS: readonly string[] = [
  '旨在',
  '亟待',
  '据此',
  '由此观之',
  '由此可见',
  '进一步表明',
  '综上所述',
  '研究表明',
  '值得注意的是',
  '换言之',
  '与此同时',
  '相比之下',
  '然而',
  '因此',
  '从而',
  '进而',
  '此外',
  '同时',
  '首先',
  '其次',
  '最后',
  '基于',
  '通过',
  '揭示',
  '验证',
  '构建',
  '探讨',
  '阐明',
  '表明',
  '显著',
  '机制',
  '维度',
];

export const HEDGING_MARKERS: readonly string[] = [
  '可能',
  '或许',
  '倾向于',
  '一定程度上',
  '在某种程度上',
  '有待',
  '尚需',
  '初步',
  '较为',
  '相对',
  '往往',
  '通常',
  '似乎',
  '大致',
  '基本',
  '或将',
  '难以完全',
  '尚存',
  '有限',
];

export const DEFAULT_AI_CLICHE_PHRASES: readonly string[] = [
  '值得注意的是',
  '总而言之',
  '综上所述',
  '显而易见',
  '不可否认',
  '毋庸置疑',
  '不言而喻',
  '至关重要',
  '具有重要意义',
  '提供了新的视角',
  '赋能',
  '抓手',
  '闭环',
  '生态圈',
  '助力',
  '纵深推进',
  '行稳致远',
  '全方位',
  '多维度',
  '归根结底',
  '换句话说',
  '不仅如此',
  '扮演着重要角色',
  '发挥着重要作用',
  '开辟了新路径',
  '注入了新动能',
  '具有深远影响',
  '前所未有',
  '不难发现',
  '可以看到的是',
  '从某种意义上说',
  '在当今时代',
  '随着科技的飞速发展',
  '在数字化浪潮下',
];

const REFERENCE_SECTION_HEADING =
  /^\s*(?:参考文献|引用文献|References|REFERENCES|Bibliography|BIBLIOGRAPHY)\s*$/;

const PAGE_ARTIFACT_LINE =
  /^\s*(?:[-—·]\s*\d+\s*[-—·]|\d+\s*\/\s*\d+|第\s*\d+\s*页(?:\s*共\s*\d+\s*页)?|Page\s+\d+(?:\s+of\s+\d+)?|\d{1,4})\s*$/i;

const CAPTION_LINE =
  /^\s*(?:(?:图|表|公式|注)\s*\d+(?:[.\-]\d+)*\b.*|(?:Figure|Fig\.|Table|Tab\.)\s*\d+(?:[.\-]\d+)*\b.*)$/i;

/**
 * Strip headers/footers, page numbers, table/figure captions, URLs, and trailing
 * References sections to isolate clean academic body prose.
 */
export function cleanAcademicText(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const kept: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed) {
      if (kept.length > 0 && kept[kept.length - 1] !== '') {
        kept.push('');
      }
      continue;
    }
    if (REFERENCE_SECTION_HEADING.test(trimmed)) {
      break;
    }
    if (PAGE_ARTIFACT_LINE.test(trimmed)) continue;
    if (CAPTION_LINE.test(trimmed)) continue;
    // Drop standalone URL lines
    if (/^https?:\/\/\S+$/i.test(trimmed)) continue;

    kept.push(trimmed.replace(/https?:\/\/\S+/gi, '').trim());
  }

  return kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isSentenceBoundaryPeriod(text: string, index: number): boolean {
  const prev = index > 0 ? text[index - 1]! : '';
  const next = index + 1 < text.length ? text[index + 1]! : '';

  // Decimal numbers like 3.14 or 0.05
  if (/\d/.test(prev) && /\d/.test(next)) return false;

  // Ellipsis ...
  if (prev === '.' || next === '.') return false;

  // Mid-word dot (e.g. URL, filename, acronym without space)
  if (/[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next)) return false;

  // Trailing check for known abbreviations (case-insensitive)
  const before = text.slice(Math.max(0, index - 12), index).toLowerCase();
  const abbrevMatch = before.match(/([a-z]+(?:\.[a-z]+)*)$/);
  if (abbrevMatch) {
    const token = abbrevMatch[1]!;
    if (ENGLISH_ABBREVIATIONS.has(token)) return false;
    // Single-letter author initials like "J. Smith"
    if (token.length === 1 && /\s+[A-Z]/.test(text.slice(index + 1, index + 4))) {
      return false;
    }
  }
  // Check two-word abbreviation "et al."
  if (/et\s+al$/i.test(before)) return false;

  return true;
}

const CLOSING_PUNCT = new Set(['”', '’', '」', '』', '】', '）', '"', "'", ')']);

/**
 * Split Chinese/English mixed academic prose into整句 (sentences), protecting
 * decimals, ellipses, and common English abbreviations.
 */
export function splitSentences(text: string): string[] {
  const sentences: string[] = [];
  const paragraphs = text.replace(/\r\n?/g, '\n').split(/\n+/);

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;

    let start = 0;
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i]!;
      const isZhEnd = ch === '。' || ch === '！' || ch === '？';
      const isEnEnd =
        (ch === '!' || ch === '?') ||
        (ch === '.' && isSentenceBoundaryPeriod(trimmed, i));

      if (!isZhEnd && !isEnEnd) continue;

      let end = i + 1;
      while (
        end < trimmed.length &&
        (trimmed[end] === '。' ||
          trimmed[end] === '！' ||
          trimmed[end] === '？' ||
          CLOSING_PUNCT.has(trimmed[end]!))
      ) {
        end++;
      }

      const segment = trimmed.slice(start, end).trim();
      if (countEffectiveChars(segment) > 0) {
        sentences.push(segment);
      }
      start = end;
      i = end - 1;
    }

    const tail = trimmed.slice(start).trim();
    if (countEffectiveChars(tail) > 0) {
      sentences.push(tail);
    }
  }

  return sentences;
}

/**
 * Split a sentence into分句 (clauses) on `，；：` and English `,;:` while
 * protecting thousands separators (`1,000`), times (`12:30`), and ratios (`1:2`).
 */
export function splitClauses(sentence: string): string[] {
  const clauses: string[] = [];
  let start = 0;

  for (let i = 0; i < sentence.length; i++) {
    const ch = sentence[i]!;
    const isZhBreak = ch === '，' || ch === '；' || ch === '：';
    let isEnBreak = false;

    if (ch === ',' || ch === ';' || ch === ':') {
      const prev = i > 0 ? sentence[i - 1]! : '';
      const next = i + 1 < sentence.length ? sentence[i + 1]! : '';
      if ((ch === ',' || ch === ':') && /\d/.test(prev) && /\d/.test(next)) {
        isEnBreak = false;
      } else {
        isEnBreak = true;
      }
    }

    if (!isZhBreak && !isEnBreak) continue;
    const part = sentence.slice(start, i).trim();
    if (countEffectiveChars(part) > 0) {
      clauses.push(part);
    }
    start = i + 1;
  }

  const tail = sentence.slice(start).trim();
  if (countEffectiveChars(tail) > 0) {
    clauses.push(tail);
  }

  return clauses;
}

/** Count visible characters excluding whitespace and outer punctuation. */
export function countEffectiveChars(text: string): number {
  return text.replace(/[\s，。；：、！？,.!?;:"'“”‘’()（）\[\]【】《》—\-·]/g, '').length;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const rank = (p / 100) * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return sorted[low]!;
  return sorted[low]! + (sorted[high]! - sorted[low]!) * (rank - low);
}

function stdDev(values: number[], mean: number): number {
  if (values.length <= 1) return 0;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return Number(Math.sqrt(variance).toFixed(2));
}

function lengthBucket(len: number): 0 | 1 | 2 {
  if (len < 15) return 0; // short
  if (len <= 35) return 1; // medium
  return 2; // long
}

function countOccurrences(text: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while (pos < text.length) {
    const idx = text.indexOf(needle, pos);
    if (idx === -1) break;
    count++;
    pos = idx + needle.length;
  }
  return count;
}

function computePunctuationProfile(text: string, charCount: number): PunctuationProfile {
  if (charCount <= 0) {
    return {
      commaPer100: 0,
      semicolonPer100: 0,
      colonPer100: 0,
      dashPer100: 0,
      parenPer100: 0,
    };
  }
  const commaCount = (text.match(/，|(?<!\d),(?!\d)/g) ?? []).length;
  const semicolonCount = (text.match(/[；;]/g) ?? []).length;
  const colonCount = (text.match(/：|(?<!\d):(?!\d)/g) ?? []).length;
  const dashCount = (text.match(/——|—/g) ?? []).length;
  const parenCount = (text.match(/[（(]/g) ?? []).length;
  const scale = 100 / charCount;
  return {
    commaPer100: Number((commaCount * scale).toFixed(2)),
    semicolonPer100: Number((semicolonCount * scale).toFixed(2)),
    colonPer100: Number((colonCount * scale).toFixed(2)),
    dashPer100: Number((dashCount * scale).toFixed(2)),
    parenPer100: Number((parenCount * scale).toFixed(2)),
  };
}

function classifyVoiceSignature(
  cleaned: string,
  sentCount: number,
  impersonalRatio: number
): VoiceSignature {
  const benwenCount = countOccurrences(cleaned, '本文');
  const benyanjiuCount =
    countOccurrences(cleaned, '本研究') +
    countOccurrences(cleaned, '本论文') +
    countOccurrences(cleaned, '本课题');
  const bizheCount = countOccurrences(cleaned, '笔者') + countOccurrences(cleaned, '本人');
  const explicitTotal = benwenCount + benyanjiuCount + bizheCount;

  if (sentCount === 0) return 'impersonal';
  if (explicitTotal === 0 || (impersonalRatio >= 0.85 && explicitTotal <= 1)) {
    return 'impersonal';
  }
  if (benwenCount / explicitTotal >= 0.6) return 'benwen';
  if (benyanjiuCount / explicitTotal >= 0.6) return 'benyanjiu';
  if (bizheCount / explicitTotal >= 0.6) return 'bizhe';
  return 'mixed';
}

/**
 * Compute deterministic Stage-1 Chinese academic cadence & deep stylometry
 * fingerprint.
 */
export function computeCadenceStats(rawText: string): CadenceStats {
  const cleaned = cleanAcademicText(rawText);
  const paragraphs = cleaned
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => countEffectiveChars(p) > 0);
  const sentences = splitSentences(cleaned);
  const sentenceLengths = sentences.map(countEffectiveChars).filter((n) => n > 0);

  const clauses: string[] = [];
  for (const s of sentences) {
    clauses.push(...splitClauses(s));
  }
  const clauseLengths = clauses.map(countEffectiveChars).filter((n) => n > 0);

  const sortedSent = [...sentenceLengths].sort((a, b) => a - b);
  const sentCount = sentenceLengths.length;
  const totalSentLen = sentenceLengths.reduce((sum, n) => sum + n, 0);
  const totalClauseLen = clauseLengths.reduce((sum, n) => sum + n, 0);
  const charCount = countEffectiveChars(cleaned);
  const meanSentenceLen = sentCount > 0 ? totalSentLen / sentCount : 0;

  let shortCount = 0;
  let mediumCount = 0;
  let longCount = 0;
  for (const len of sentenceLengths) {
    const bucket = lengthBucket(len);
    if (bucket === 0) shortCount++;
    else if (bucket === 1) mediumCount++;
    else longCount++;
  }

  let transitions = 0;
  let shortToLongTransitions = 0;
  for (let i = 1; i < sentenceLengths.length; i++) {
    const prevB = lengthBucket(sentenceLengths[i - 1]!);
    const currB = lengthBucket(sentenceLengths[i]!);
    if (currB !== prevB) transitions++;
    if ((prevB === 0 && currB === 2) || (prevB === 2 && currB === 0)) {
      shortToLongTransitions++;
    }
  }
  const pairCount = Math.max(0, sentenceLengths.length - 1);
  const alternationScore = pairCount > 0 ? transitions / pairCount : 0;
  const shortToLongTransitionRate = pairCount > 0 ? shortToLongTransitions / pairCount : 0;

  const markerCounts: DiscourseMarkerStat[] = ACADEMIC_DISCOURSE_MARKERS.map((word) => ({
    word,
    count: countOccurrences(cleaned, word),
  }))
    .filter((m) => m.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);

  const hedgingMarkers = HEDGING_MARKERS.map((word) => ({
    word,
    count: countOccurrences(cleaned, word),
  }))
    .filter((m) => m.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)
    .map((m) => m.word);

  // Exclude clichés the author genuinely uses frequently (>= 2 occurrences).
  const aiClicheBlacklist = DEFAULT_AI_CLICHE_PHRASES.filter(
    (phrase) => countOccurrences(cleaned, phrase) < 2
  );

  // Perspective tracking
  const firstPersonSingular = (cleaned.match(/(?:我(?![们国])|本人|笔者)/g) ?? []).length;
  const firstPersonPluralOrPaper = (
    cleaned.match(/(?:我们|本文|本研究|本论文|本课题|该研究)/g) ?? []
  ).length;
  let impersonalSentences = 0;
  for (const s of sentences) {
    if (!/(?:我|本人|笔者|我们|本文|本研究|本论文)/.test(s)) {
      impersonalSentences++;
    }
  }
  const impersonalRatio =
    sentCount > 0 ? Number((impersonalSentences / sentCount).toFixed(4)) : 0;

  const deCount = countOccurrences(cleaned, '的');
  const deParticlePer100Chars =
    charCount > 0 ? Number(((deCount / charCount) * 100).toFixed(2)) : 0;

  return {
    sentenceCount: sentCount,
    clauseCount: clauseLengths.length,
    charCount,
    paragraphCount: paragraphs.length,
    meanSentenceLen: Number(meanSentenceLen.toFixed(2)),
    medianSentenceLen: Number(percentile(sortedSent, 50).toFixed(2)),
    p90SentenceLen: Number(percentile(sortedSent, 90).toFixed(2)),
    meanClauseLen:
      clauseLengths.length > 0 ? Number((totalClauseLen / clauseLengths.length).toFixed(2)) : 0,
    shortRatio: sentCount > 0 ? Number((shortCount / sentCount).toFixed(4)) : 0,
    mediumRatio: sentCount > 0 ? Number((mediumCount / sentCount).toFixed(4)) : 0,
    longRatio: sentCount > 0 ? Number((longCount / sentCount).toFixed(4)) : 0,
    alternationScore: Number(alternationScore.toFixed(4)),
    discourseMarkers: markerCounts,
    perspectiveStats: {
      firstPersonSingular,
      firstPersonPluralOrPaper,
      impersonalRatio,
    },
    sentenceLengthStdDev: stdDev(sentenceLengths, meanSentenceLen),
    shortToLongTransitionRate: Number(shortToLongTransitionRate.toFixed(4)),
    avgSentencesPerParagraph:
      paragraphs.length > 0 ? Number((sentCount / paragraphs.length).toFixed(2)) : 0,
    deParticlePer100Chars,
    punctuationProfile: computePunctuationProfile(cleaned, charCount),
    hedgingMarkers,
    voiceSignature: classifyVoiceSignature(cleaned, sentCount, impersonalRatio),
    aiClicheBlacklist,
  };
}

/** Alias kept for clarity with deep stylometry engine callers. */
export const analyzeChineseStyle = computeCadenceStats;

/**
 * Infer academic rhetorical section role from a heading or surrounding text.
 */
export function inferSectionRole(headingOrContext?: string): StyleExemplarRole {
  const s = (headingOrContext ?? '').trim();
  if (!s) return 'general';
  if (/(?:文献综述|研究综述|既有研究|相关研究|文献回顾|literature\s*review|related\s*work)/i.test(s)) {
    return 'literature';
  }
  if (/(?:引言|导论|绪论|问题提出|研究背景|研究意义|introduction|background)/i.test(s)) {
    return 'intro';
  }
  if (/(?:结论|结语|总结|启示|政策建议|讨论|展望|不足|局限|conclusion|discussion|implication)/i.test(s)) {
    return 'conclusion';
  }
  if (/(?:实证|回归|结果|检验|稳健性|异质性|案例|数据分析|变量描述|empirical|result|robustness|analysis)/i.test(s)) {
    return 'empirical';
  }
  if (/(?:理论|概念|假说|分析框架|研究设计|机制|模型构建|方法|methodology|theory|framework|hypothesis|method)/i.test(s)) {
    return 'theory';
  }
  return 'general';
}

function inferParagraphRoleFromBody(text: string): StyleExemplarRole {
  if (/(?:回归结果|系数为|显著性|稳健性检验|异质性|表\s*\d|样本期间|工具变量|t值|p\s*<|p\s*=)/i.test(text)) {
    return 'empirical';
  }
  if (/(?:既有文献|既有研究|已有学者|现有研究|文献指出|学者们|研究认为|等人研究|相比之下.*研究)/.test(text)) {
    return 'literature';
  }
  if (/(?:研究结论|综上|政策建议|管理启示|未来研究|研究局限|有待进一步)/.test(text)) {
    return 'conclusion';
  }
  if (/(?:假说|理论框架|理论机制|传导机制|界定为|概念边界|推演|作用机理|模型设定)/.test(text)) {
    return 'theory';
  }
  if (/(?:现实背景|近年来|亟待|痛点|面临.*挑战|核心问题|引出|研究问题)/.test(text)) {
    return 'intro';
  }
  return 'general';
}

function looksLikeHeading(line: string): boolean {
  const len = countEffectiveChars(line);
  if (len === 0 || len > 32) return false;
  if (/[。！？；]$/.test(line)) return false;
  if (/^(?:[一二三四五六七八九十]+[、.．]|\d+(?:\.\d+)*\s+|第[一二三四五六七八九十]+[章节部分]|#+\s+)/.test(line)) {
    return true;
  }
  return inferSectionRole(line) !== 'general' && len <= 16;
}

function clampParagraphText(para: string, maxChars = 460): string {
  if (countEffectiveChars(para) <= maxChars) return para;
  const sents = splitSentences(para);
  let acc = '';
  for (const s of sents) {
    if (acc && countEffectiveChars(acc + s) > maxChars) break;
    acc += s;
  }
  return acc.trim() || para.slice(0, maxChars).trim();
}

/**
 * Extract up to `maxCount` clean, role-classified exemplar paragraphs from raw
 * author texts for dynamic recency-anchored few-shot style mirroring.
 */
export function extractStyleExemplars(
  texts: string[],
  sourceLabels: string[],
  maxCount = 30
): StyleExemplarParagraph[] {
  const candidates: Array<Omit<StyleExemplarParagraph, 'id'> & { distance: number }> = [];
  const seenPrefixes = new Set<string>();

  texts.forEach((rawText, fileIdx) => {
    const label = sourceLabels[fileIdx] ?? `范文 ${fileIdx + 1}`;
    const cleaned = cleanAcademicText(rawText);
    const lines = cleaned.split(/\n+/);
    let currentHeadingRole: StyleExemplarRole = 'general';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (looksLikeHeading(line)) {
        const inferred = inferSectionRole(line);
        if (inferred !== 'general') currentHeadingRole = inferred;
        continue;
      }

      const trimmed = clampParagraphText(line, 460);
      const charCount = countEffectiveChars(trimmed);
      if (charCount < 65) continue;
      const sentences = splitSentences(trimmed);
      if (sentences.length < 2) continue;

      const sig = trimmed.replace(/\s+/g, '').slice(0, 32);
      if (seenPrefixes.has(sig)) continue;
      seenPrefixes.add(sig);

      const bodyRole = inferParagraphRoleFromBody(trimmed);
      const role = bodyRole !== 'general' ? bodyRole : currentHeadingRole;
      candidates.push({
        text: trimmed,
        role,
        charCount,
        sentenceCount: sentences.length,
        sourceLabel: label,
        distance: Math.abs(charCount - 230),
      });
    }
  });

  // Group by role and pick round-robin (preferring paragraphs near ~230 chars)
  const roleOrder: StyleExemplarRole[] = [
    'intro',
    'literature',
    'theory',
    'empirical',
    'conclusion',
    'general',
  ];
  const buckets = new Map<StyleExemplarRole, typeof candidates>();
  for (const r of roleOrder) buckets.set(r, []);
  for (const c of candidates) {
    buckets.get(c.role)!.push(c);
  }
  for (const list of buckets.values()) {
    list.sort((a, b) => a.distance - b.distance);
  }

  const picked: StyleExemplarParagraph[] = [];
  let cursor = 0;
  let madeProgress = true;
  while (picked.length < maxCount && madeProgress) {
    madeProgress = false;
    for (const role of roleOrder) {
      if (picked.length >= maxCount) break;
      const list = buckets.get(role)!;
      if (cursor < list.length) {
        const item = list[cursor]!;
        picked.push({
          id: `ex-${picked.length + 1}`,
          text: item.text,
          role: item.role,
          charCount: item.charCount,
          sentenceCount: item.sentenceCount,
          sourceLabel: item.sourceLabel,
        });
        madeProgress = true;
      }
    }
    cursor++;
  }

  return picked;
}

/**
 * Deterministic style fidelity evaluator (0–100) comparing generated prose
 * against the author's StyleDNA fingerprint. Highlights exact drifted sentences
 * and AI-cliché hits for surgical calibration without touching factual anchors.
 */
export function scoreStyleFidelity(
  generatedText: string,
  styleDna: StyleDNA,
  strength: StyleStrength = 'standard'
): StyleFidelityReport {
  const genStats = computeCadenceStats(generatedText);
  const refStats = styleDna.stats;

  if (genStats.sentenceCount === 0 || genStats.charCount === 0) {
    return {
      score: 100,
      passed: true,
      aiClicheHits: [],
      lengthDeltaChars: 0,
      cadenceDelta: 0,
      deParticleDelta: 0,
      driftedSentences: [],
      calibrated: false,
      summary: '无正文内容待校验',
    };
  }

  // Combine dynamic blacklist, user avoidances, and qualitative anti-patterns
  const bannedPool = Array.from(
    new Set(
      [
        ...(refStats.aiClicheBlacklist ?? DEFAULT_AI_CLICHE_PHRASES),
        ...styleDna.lexicalAvoidances,
        ...(styleDna.antiPatterns ?? []).filter((p) => p.length >= 2 && p.length <= 16),
      ]
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)
    )
  );

  const aiClicheHits = bannedPool.filter((phrase) => generatedText.includes(phrase));
  let score = 100;

  // Heavy penalty for LLM clichés / forbidden expressions
  const clichePenalty = Math.min(55, aiClicheHits.length * 14);
  score -= clichePenalty;

  // Sentence mean length drift
  const lengthDeltaChars = Number((genStats.meanSentenceLen - refStats.meanSentenceLen).toFixed(2));
  const absLenDelta = Math.abs(lengthDeltaChars);
  if (refStats.meanSentenceLen > 0 && absLenDelta > 6) {
    score -= Math.min(20, (absLenDelta - 6) * 0.9);
  }

  // Short/medium/long distribution total variation distance (0..1)
  const cadenceDelta = Number(
    (
      0.5 *
      (Math.abs(genStats.shortRatio - refStats.shortRatio) +
        Math.abs(genStats.mediumRatio - refStats.mediumRatio) +
        Math.abs(genStats.longRatio - refStats.longRatio))
    ).toFixed(3)
  );
  if (genStats.sentenceCount >= 2 && cadenceDelta > 0.15) {
    score -= Math.min(20, (cadenceDelta - 0.15) * 32);
  }

  // 「的」 particle density delta
  const refDe = refStats.deParticlePer100Chars ?? 4.5;
  const genDe = genStats.deParticlePer100Chars ?? 4.5;
  const deParticleDelta = Number(Math.abs(genDe - refDe).toFixed(2));
  if (deParticleDelta > 1.5) {
    score -= Math.min(12, (deParticleDelta - 1.5) * 2.5);
  }

  // Burstiness / monotone sentence-length check
  const refStd = refStats.sentenceLengthStdDev ?? 0;
  const genStd = genStats.sentenceLengthStdDev ?? 0;
  if (genStats.sentenceCount >= 3 && refStd >= 8 && genStd < refStd * 0.4) {
    score -= 8;
  }

  // Voice consistency check
  if (
    refStats.voiceSignature === 'impersonal' &&
    /(?:我们|本人|笔者|我(?![们国]))/.test(generatedText)
  ) {
    score -= 8;
  } else if (
    refStats.voiceSignature === 'benwen' &&
    genStats.voiceSignature === 'bizhe'
  ) {
    score -= 6;
  } else if (
    refStats.voiceSignature === 'bizhe' &&
    genStats.voiceSignature === 'benyanjiu'
  ) {
    score -= 6;
  }

  const finalScore = Math.max(0, Math.min(100, Math.round(score)));

  // Pinpoint drifted sentences for surgical 1-shot calibration
  const sentences = splitSentences(generatedText);
  const lengthTolerance = Math.max(22, refStd * 2.1);
  const driftedSentences: string[] = [];
  for (const sent of sentences) {
    const sentLen = countEffectiveChars(sent);
    const hasBanned = bannedPool.some((phrase) => sent.includes(phrase));
    const tooFarLen =
      refStats.meanSentenceLen > 0 && Math.abs(sentLen - refStats.meanSentenceLen) > lengthTolerance;
    const sentDe = countOccurrences(sent, '的');
    const tooHeavyDe =
      sentLen >= 12 && sentDe >= 4 && (sentDe / sentLen) * 100 > Math.max(9.5, refDe + 4.5);

    if ((hasBanned || tooFarLen || tooHeavyDe) && !driftedSentences.includes(sent)) {
      driftedSentences.push(sent);
    }
    if (driftedSentences.length >= 10) break;
  }

  let passed = false;
  if (strength === 'light') {
    passed = finalScore >= 60 && aiClicheHits.length <= 2;
  } else if (strength === 'strict') {
    passed = finalScore >= 85 && aiClicheHits.length === 0 && absLenDelta <= 8;
  } else {
    passed = finalScore >= 75 && aiClicheHits.length === 0;
  }

  const noteParts = [`贴合度 ${finalScore}%`];
  if (aiClicheHits.length > 0) {
    noteParts.push(`命中套话 ${aiClicheHits.length} 处（${aiClicheHits.slice(0, 3).join('、')}）`);
  }
  if (absLenDelta > 8) {
    noteParts.push(
      `句长偏差 ${lengthDeltaChars > 0 ? '+' : ''}${lengthDeltaChars.toFixed(1)} 字`
    );
  }
  if (deParticleDelta > 2) {
    noteParts.push(`「的」密度差 ${deParticleDelta.toFixed(1)}/百字`);
  }
  if (passed) {
    noteParts.push('符合目标文风');
  }

  return {
    score: finalScore,
    passed,
    aiClicheHits,
    lengthDeltaChars,
    cadenceDelta,
    deParticleDelta,
    driftedSentences,
    calibrated: false,
    summary: noteParts.join(' · '),
  };
}

/**
 * Split long selections (> 650 chars) at paragraph / sentence boundaries so
 * each sliding-window rewrite stays inside high-attention style coherence.
 */
export function splitLongSelectionIntoChunks(text: string, targetChars = 520): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= 650) return [trimmed];

  const softMax = Math.round(targetChars * 1.25);
  const paragraphs = trimmed
    .replace(/\r\n?/g, '\n')
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const atomicUnits: string[] = [];
  for (const para of paragraphs) {
    if (para.length <= softMax) {
      atomicUnits.push(para);
    } else {
      const sents = splitSentences(para);
      if (sents.length > 0) {
        atomicUnits.push(...sents);
      } else {
        atomicUnits.push(para);
      }
    }
  }

  const chunks: string[] = [];
  let current = '';
  for (const unit of atomicUnits) {
    if (!current) {
      current = unit;
      continue;
    }
    const separator = unit.endsWith('。') || unit.endsWith('！') || unit.endsWith('？') ? '' : '\n';
    if (current.length + separator.length + unit.length <= targetChars) {
      current = `${current}${separator}${unit}`;
    } else if (current.length < targetChars * 0.4 && current.length + unit.length <= softMax) {
      current = `${current}${separator}${unit}`;
    } else {
      chunks.push(current.trim());
      current = unit;
    }
  }
  if (current.trim()) {
    chunks.push(current.trim());
  }
  return chunks;
}

/** Extract the final `count` sentences for sliding-window cadence carryover. */
export function extractTailSentences(text: string, count = 2): string {
  if (!text.trim() || count <= 0) return '';
  const sentences = splitSentences(text);
  if (sentences.length === 0) return '';
  return sentences.slice(-count).join('').trim();
}

/** Build Stage-2 style DNA qualitative extraction prompt for the dedicated style session. */
export function buildStyleExtractionPrompt(
  name: string,
  sampleExcerpts: string[],
  stats: CadenceStats
): string {
  const excerptBlock = sampleExcerpts
    .slice(0, 8)
    .map((ex, idx) => `--- 样段 ${idx + 1} ---\n${ex.slice(0, 1200)}`)
    .join('\n\n');

  return [
    '你是中文学术文风分析专家。请结合以下深度计量统计指纹与范文样段，提炼一份可执行、去“AI 味”、能让生成文本接近原作者亲笔的「文风基因卡」。',
    `目标文风名称：${name}`,
    '',
    '【阶段一深度计量统计指纹（本地程序精确计算，勿修改数字）】',
    JSON.stringify(stats, null, 2),
    '',
    '【代表性范文样段】',
    excerptBlock,
    '',
    '请仅返回如下 JSON（不要输出思考过程或额外文字）：',
    '```json',
    JSON.stringify(
      {
        description: '一句话概括该文风气质',
        lexicalPreferences: ['偏好学术动词或连接词（8-15个）'],
        lexicalAvoidances: ['应避讳的口语或典型AI套话（6-12个）'],
        sentenceOpeners: ['原作者惯用的典型句首起笔结构（6-10个，如"据此，""从…维度看，""既有讨论多聚焦于…"）'],
        antiPatterns: ['与该作者笔法严重冲突的 LLM 习惯（5-10条，如"滥用首先/其次/最后并列""高频使用的字定语链"）'],
        rhythmRules: ['4-6条基于句长均值、波动率、长短交替率与标点密度的可执行韵律纪律'],
        reasoningChain: ['4-6步抽象的段落/章节论证逻辑骨架'],
        rawSummary: '2-3句凝练文风要点总结',
      },
      null,
      2
    ),
    '```',
  ].join('\n');
}
