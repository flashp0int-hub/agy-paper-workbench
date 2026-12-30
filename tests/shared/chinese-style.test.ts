import { describe, expect, it } from 'vitest';
import {
  analyzeChineseStyle,
  buildStyleExtractionPrompt,
  cleanAcademicText,
  computeCadenceStats,
  extractStyleExemplars,
  extractTailSentences,
  inferSectionRole,
  scoreStyleFidelity,
  splitClauses,
  splitLongSelectionIntoChunks,
  splitSentences,
} from '../../src/shared/chinese-style';
import type { StyleDNA } from '../../src/shared/types';

describe('chinese-style analyzer', () => {
  it('cleans page numbers, captions, URLs, and trailing references section', () => {
    const raw = [
      '第 1 页',
      '本研究旨在探讨数字治理的传导机制。',
      '图 1 技术路径示意图',
      '详情见 https://example.com/data 页面。',
      '- 2 -',
      '然而，既有文献仍亟待深入验证。',
      '参考文献',
      '[1] 张三. 测试论文[J]. 某期刊, 2024.',
    ].join('\n');

    const cleaned = cleanAcademicText(raw);
    expect(cleaned).not.toContain('第 1 页');
    expect(cleaned).not.toContain('图 1');
    expect(cleaned).not.toContain('https://example.com');
    expect(cleaned).not.toContain('- 2 -');
    expect(cleaned).not.toContain('参考文献');
    expect(cleaned).not.toContain('[1] 张三');
    expect(cleaned).toContain('本研究旨在探讨数字治理的传导机制。');
    expect(cleaned).toContain('然而，既有文献仍亟待深入验证。');
  });

  it('splits Chinese sentences while protecting English decimals and abbreviations', () => {
    const text =
      '结果显示 p=0.05 具有显著性（详见 Fig. 2 及 e.g. Smith et al. 2023）。然而，长期效应仍有待检验！你是否认同这一推论？';
    const sentences = splitSentences(text);
    expect(sentences).toHaveLength(3);
    expect(sentences[0]).toContain('0.05');
    expect(sentences[0]).toContain('Fig. 2');
    expect(sentences[0]).toContain('et al.');
    expect(sentences[1]).toBe('然而，长期效应仍有待检验！');
    expect(sentences[2]).toBe('你是否认同这一推论？');
  });

  it('splits clauses on Chinese/English delimiters without breaking thousands separators or times', () => {
    const sentence = '样本规模为 1,000 家企业，观测时间为 12:30；据此，模型得分较高。';
    const clauses = splitClauses(sentence);
    expect(clauses).toEqual([
      '样本规模为 1,000 家企业',
      '观测时间为 12:30',
      '据此',
      '模型得分较高。',
    ]);
  });

  it('computes accurate cadence stats, short/medium/long ratios, alternation, and discourse markers', () => {
    const sample = [
      '本文旨在验证该假说。', // short (<15 chars: 9)
      '通过构建面板固定效应模型，本研究在控制企业规模与行业异质性后，进一步表明数字基础设施建设显著提升了地区全要素生产率。', // long (>35 chars)
      '据此，政策设计应兼顾效率与公平，避免区域数字鸿沟扩大。', // medium (15-35 chars)
      '结论稳健。', // short (<15 chars: 4)
    ].join('\n');

    const stats = computeCadenceStats(sample);
    expect(stats.sentenceCount).toBe(4);
    expect(stats.paragraphCount).toBe(4);
    expect(stats.shortRatio).toBe(0.5);
    expect(stats.mediumRatio).toBe(0.25);
    expect(stats.longRatio).toBe(0.25);
    expect(stats.alternationScore).toBe(1); // short -> long -> medium -> short
    expect(stats.medianSentenceLen).toBeGreaterThan(0);
    expect(stats.p90SentenceLen).toBeGreaterThanOrEqual(stats.medianSentenceLen);
    expect(stats.meanClauseLen).toBeGreaterThan(0);

    const markerNames = stats.discourseMarkers.map((m) => m.word);
    expect(markerNames).toContain('旨在');
    expect(markerNames).toContain('据此');
    expect(markerNames).toContain('进一步表明');
    expect(stats.perspectiveStats.firstPersonPluralOrPaper).toBeGreaterThanOrEqual(2);

    const prompt = buildStyleExtractionPrompt('经济研究范式', [sample], stats);
    expect(prompt).toContain('经济研究范式');
    expect(prompt).toContain('"sentenceCount": 4');
  });

  it('returns zeroed stats safely for empty input', () => {
    const stats = computeCadenceStats('   \n\n  ');
    expect(stats.sentenceCount).toBe(0);
    expect(stats.clauseCount).toBe(0);
    expect(stats.meanSentenceLen).toBe(0);
    expect(stats.shortRatio).toBe(0);
    expect(stats.sentenceLengthStdDev).toBe(0);
    expect(stats.deParticlePer100Chars).toBe(0);
  });

  it('computes deep stylometry metrics and exempts clichés frequently used by the author', () => {
    const corpus = [
      '一、引言',
      '数字要素重组了区域分工格局。综上所述，既有研究忽略了制度成本的非线性约束，本文拟就此展开系统考察。综上所述，这一缺口亟待填补。',
      '短期看，政策冲击可能带来一定程度上的调整摩擦；长期看，市场效率趋于收敛。本文通过准自然实验加以验证（详见下文）：其结果较为稳健。',
    ].join('\n');

    const stats = analyzeChineseStyle(corpus);
    expect(stats.sentenceLengthStdDev).toBeGreaterThan(0);
    expect(stats.shortToLongTransitionRate).toBeGreaterThanOrEqual(0);
    expect(stats.avgSentencesPerParagraph).toBeGreaterThan(1);
    expect(stats.deParticlePer100Chars).toBeGreaterThan(0);
    expect(stats.punctuationProfile?.commaPer100).toBeGreaterThan(0);
    expect(stats.punctuationProfile?.semicolonPer100).toBeGreaterThan(0);
    expect(stats.punctuationProfile?.colonPer100).toBeGreaterThan(0);
    expect(stats.punctuationProfile?.parenPer100).toBeGreaterThan(0);
    expect(stats.hedgingMarkers).toContain('可能');
    expect(stats.hedgingMarkers).toContain('较为');
    expect(stats.voiceSignature).toBe('benwen');
    // Author uses 综上所述 twice -> must NOT be blacklisted!
    expect(stats.aiClicheBlacklist).not.toContain('综上所述');
    // Unused cliché remains blacklisted
    expect(stats.aiClicheBlacklist).toContain('赋能');
    expect(stats.aiClicheBlacklist).toContain('值得注意的是');
  });

  it('classifies section roles and extracts balanced exemplar paragraphs', () => {
    expect(inferSectionRole('一、引言与问题提出')).toBe('intro');
    expect(inferSectionRole('2.1 文献综述')).toBe('literature');
    expect(inferSectionRole('三、理论分析与假说')).toBe('theory');
    expect(inferSectionRole('4.2 实证结果与稳健性检验')).toBe('empirical');
    expect(inferSectionRole('五、结论与政策建议')).toBe('conclusion');

    const doc = [
      '一、引言',
      '近年来，区域要素流动格局发生显著变化，但制度性壁垒依然约束市场整合进程。本文围绕要素错配的形成机理展开系统考察，力求在理论上厘清政策干预与市场自发调节的边界条件，为后续分析奠定基础。',
      '二、文献综述',
      '既有文献围绕市场一体化测度提出了价格法与贸易流量法两类路径。既有研究普遍肯定了交通基础设施的正向效应，但学者们对制度摩擦的动态演化仍存在较大分歧，尚需结合微观数据进一步检验。',
      '四、实证结果',
      '基准回归结果显示，核心解释变量系数为 0.142，且在 1% 水平上显著为正。更换工具变量并剔除特殊样本期间后，稳健性检验结论保持一致，说明主要发现并非由遗漏变量所驱动。',
    ].join('\n');

    const exemplars = extractStyleExemplars([doc], ['范文A'], 10);
    expect(exemplars.length).toBe(3);
    const roles = new Set(exemplars.map((e) => e.role));
    expect(roles.has('intro')).toBe(true);
    expect(roles.has('literature')).toBe(true);
    expect(roles.has('empirical')).toBe(true);
  });

  it('scores AI-slop low and author-like prose high with driftedSentences pinpoint', () => {
    const authorText = [
      '政策调整未必即时奏效。要素重配通常伴随着阶段性摩擦，短期产出的波动并不能直接否定长期效率改善。据此，评估改革效应须拉长观测窗口，剔除周期性扰动。',
      '微观证据亦印证了这一点。样本企业在前两年表现平平，第三年起研发产出方才显著抬升。由此可见，制度红利具有明显的滞后特征。',
    ].join('\n');

    const stats = analyzeChineseStyle(authorText);
    const dna: StyleDNA = {
      id: 's1',
      name: '克制实证风',
      scope: 'global',
      createdAt: '2026-12-29T00:00:00Z',
      updatedAt: '2026-12-29T00:00:00Z',
      samples: [],
      stats,
      lexicalPreferences: ['据此', '由此可见', '阶段性'],
      lexicalAvoidances: ['闭环', '抓手'],
      rhythmRules: ['短句点题后接中长句阐释'],
      reasoningChain: ['现象判断 → 机制限定 → 证据落点'],
      antiPatterns: ['避免长篇的字定语链'],
    };

    const authorLike =
      '信用扩张未必带来同比例投资。中小企业往往面临抵押品约束，短期现金流紧张难以支撑长期研发活动。据此，评估金融政策效果须区分企业规模异质性，避免均值掩盖结构差异。';
    const likeReport = scoreStyleFidelity(authorLike, dna, 'standard');
    expect(likeReport.score).toBeGreaterThanOrEqual(75);
    expect(likeReport.aiClicheHits).toEqual([]);
    expect(likeReport.passed).toBe(true);

    const aiSlop =
      '值得注意的是，在数字化浪潮下，金融赋能对于企业创新具有至关重要的意义，不仅如此，它还是打通产业链闭环的重要抓手，全方位助力企业行稳致远。';
    const slopReport = scoreStyleFidelity(aiSlop, dna, 'standard');
    expect(slopReport.passed).toBe(false);
    expect(slopReport.score).toBeLessThan(60);
    expect(slopReport.aiClicheHits.length).toBeGreaterThanOrEqual(4);
    expect(slopReport.driftedSentences.length).toBeGreaterThanOrEqual(1);
  });

  it('splits long selections at clean boundaries and extracts tail cadence anchors', () => {
    const shortText = '这是一段短文本，无需切分。';
    expect(splitLongSelectionIntoChunks(shortText)).toEqual([shortText]);

    const sent = '数字基础设施建设改善了区域信息对称性，并降低了跨地区交易摩擦。';
    const longText = Array.from({ length: 30 }, () => sent).join('');
    expect(longText.length).toBeGreaterThan(700);
    const chunks = splitLongSelectionIntoChunks(longText, 300);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks.every((c) => c.endsWith('。'))).toBe(true);
    expect(chunks.join('')).toBe(longText);

    const tail = extractTailSentences('第一句。第二句！第三句？', 2);
    expect(tail).toBe('第二句！第三句？');
  });
});
