import { describe, expect, it } from 'vitest';
import {
  buildGroundedPrompt,
  buildStrictRepairPrompt,
  buildStyleCalibrationPrompt,
  parseGroundedResponse,
  validateGrounding,
} from '../../src/shared/grounding';
import { analyzeChineseStyle, scoreStyleFidelity } from '../../src/shared/chinese-style';
import {
  GROUNDING_JSON_END,
  GROUNDING_JSON_START,
  type StyleDNA,
  type ZoteroEvidenceChunk,
} from '../../src/shared/types';

const sampleChunks: ZoteroEvidenceChunk[] = [
  {
    chunkId: 'c1',
    itemKey: 'ZH1',
    sourceType: 'pdf',
    pageNumber: 12,
    pageLabel: 'p.12',
    text: '数字金融发展显著缓解了中小企业的融资约束，并提升研发投入强度。',
    itemTitle: '数字金融与企业创新',
    authorsLabel: '张三等',
    year: '2024',
  },
  {
    chunkId: 'c2',
    itemKey: 'EN1',
    sourceType: 'pdf',
    pageNumber: 4,
    pageLabel: 'p.4',
    text: 'Institutional quality moderates the marginal effect of credit expansion on productivity.',
    itemTitle: 'Credit and Productivity',
    authorsLabel: 'Smith',
    year: '2023',
  },
];

describe('grounding prompt & post-validator', () => {
  it('packages Type A library prompt with numbered [E1..Ek] evidence and style DNA', () => {
    const built = buildGroundedPrompt({
      taskKind: 'selection_cited_rewrite',
      mode: 'library',
      instruction: '用学术语言改写并附依据',
      selectedText: '数字金融帮助中小企业更容易融资。',
      evidenceChunks: sampleChunks,
      outline: [{ id: 'h1', level: 1, text: '引言', charCount: 400, position: 0 }],
    });

    expect(built.allowedEvidenceIds).toEqual(['E1', 'E2']);
    expect(built.prompt).toContain('[E1]');
    expect(built.prompt).toContain('[E2]');
    expect(built.prompt).toContain('A 类「文献库藏」');
    expect(built.prompt).toContain(GROUNDING_JSON_START);
    expect(built.prompt).toContain(GROUNDING_JSON_END);
  });

  it('parses delimited JSON output and accepts fully grounded Type A segments', () => {
    const raw = `无关前缀\n${GROUNDING_JSON_START}\n${JSON.stringify({
      grounded: true,
      segments: [
        {
          text: '既有研究表明，数字金融可显著缓解中小企业融资约束。',
          relation: 'paraphrase',
          evidenceIds: ['E1'],
        },
      ],
      missingEvidenceReason: '',
      closestEvidenceIds: [],
    })}\n${GROUNDING_JSON_END}`;

    const { parsed, parseOk } = parseGroundedResponse(raw, 'library');
    expect(parseOk).toBe(true);
    const result = validateGrounding(parsed, ['E1', 'E2'], 'library');
    expect(result.valid).toBe(true);
    expect(result.needsRetry).toBe(false);
    expect(result.payload.segments[0]!.verified).toBe(true);
  });

  it('rejects invented [E99] IDs (both in evidenceIds and inline text) and requests 1-shot retry', () => {
    const { parsed } = parseGroundedResponse(
      JSON.stringify({
        grounded: true,
        segments: [
          {
            text: '数字金融使企业产值翻倍 [E99]。',
            relation: 'paraphrase',
            evidenceIds: ['E99'],
          },
          {
            text: '并且该效应在所有行业均无差异。',
            relation: 'paraphrase',
            evidenceIds: [],
          },
        ],
        closestEvidenceIds: ['E88'],
      }),
      'library'
    );

    const validation = validateGrounding(parsed, ['E1', 'E2'], 'library');
    expect(validation.valid).toBe(false);
    expect(validation.needsRetry).toBe(true);
    expect(validation.invalidIds).toContain('E99');
    expect(validation.invalidIds).toContain('E88');
    expect(validation.ungroundedSegmentIndices).toEqual([0, 1]);
    expect(validation.payload.hasUnverifiedSegments).toBe(true);
    expect(validation.payload.segments[0]!.verified).toBe(false);
    expect(validation.payload.segments[0]!.warning).toContain('E99');
    expect(validation.payload.segments[1]!.warning).toContain('未匹配所选文献原文');
    // Fake closestEvidenceIds must be stripped
    expect(validation.payload.closestEvidenceIds).toBeUndefined();

    const repairPrompt = buildStrictRepairPrompt('原始任务', validation, ['E1', 'E2']);
    expect(repairPrompt).toContain('E99');
    expect(repairPrompt).toContain('E1、E2');
    expect(repairPrompt).toContain('严格纠偏重写');
  });

  it('accepts honest grounded=false refusal when no invalid IDs exist', () => {
    const { parsed } = parseGroundedResponse(
      JSON.stringify({
        grounded: false,
        segments: [],
        missingEvidenceReason: '所选文献未报告碳税政策对农业出口的定量弹性。',
        closestEvidenceIds: ['E2'],
      }),
      'library'
    );
    const result = validateGrounding(parsed, ['E1', 'E2'], 'library');
    expect(result.valid).toBe(true);
    expect(result.needsRetry).toBe(false);
    expect(result.payload.closestEvidenceIds).toEqual(['E2']);
  });

  it('enforces Type B manuscript isolation and blocks external [E1] injection', () => {
    const ok = parseGroundedResponse(
      JSON.stringify({
        grounded: true,
        segments: [
          {
            text: '据此，本节首先界定核心概念，继而梳理变量测度口径。',
            relation: 'manuscript_only',
            evidenceIds: [],
          },
        ],
      }),
      'manuscript'
    );
    const okVal = validateGrounding(ok.parsed, [], 'manuscript');
    expect(okVal.valid).toBe(true);
    expect(okVal.payload.segments[0]!.verified).toBe(true);

    const bad = parseGroundedResponse(
      JSON.stringify({
        grounded: true,
        segments: [
          {
            text: '根据先前文献 [E1]，本文结论成立。',
            relation: 'paraphrase',
            evidenceIds: ['E1'],
          },
        ],
      }),
      'manuscript'
    );
    const badVal = validateGrounding(bad.parsed, [], 'manuscript');
    expect(badVal.valid).toBe(false);
    expect(badVal.invalidIds).toContain('E1');
    expect(badVal.payload.segments[0]!.verified).toBe(false);
    expect(badVal.payload.segments[0]!.evidenceIds).toEqual([]);
  });

  it('handles malformed non-JSON model replies gracefully without throwing', () => {
    const { parsed, parseOk } = parseGroundedResponse('这是一段没有JSON的自由文本。', 'library');
    expect(parseOk).toBe(false);
    expect(parsed.grounded).toBe(false);
    expect(parsed.segments[0]!.verified).toBe(false);
  });

  it('places recency-anchored style mirror block after evidence & before user instruction, and builds surgical calibration prompt', () => {
    const stats = analyzeChineseStyle(
      '政策冲击未必立即显现。短期内，市场调整伴随摩擦；长期看，效率逐步改善。据此，评估窗口须足够长。'
    );
    const dna: StyleDNA = {
      id: 'dna-1',
      name: '经济研究范式',
      scope: 'global',
      createdAt: '2026-12-29T00:00:00Z',
      updatedAt: '2026-12-29T00:00:00Z',
      samples: [],
      stats,
      lexicalPreferences: ['据此', '厘清'],
      lexicalAvoidances: ['赋能'],
      sentenceOpeners: ['据此，', '短期内，'],
      antiPatterns: ['禁止排比口号'],
      rhythmRules: ['短句定调，中句展开'],
      reasoningChain: ['现实判断 → 机制剖析 → 结论收束'],
    };

    const built = buildGroundedPrompt({
      taskKind: 'selection_cited_rewrite',
      mode: 'library',
      instruction: '按目标文风改写选区',
      selectedText: '数字金融让中小企业更容易贷款。',
      evidenceChunks: sampleChunks,
      styleDna: dna,
      styleEnabled: true,
      styleStrength: 'strict',
      dynamicExemplars: [
        {
          id: 'ex-1',
          role: 'empirical',
          text: '既有讨论多聚焦均值效应。然而，结构性约束往往掩盖尾部风险。',
          charCount: 28,
          sentenceCount: 2,
          sourceLabel: '导师代表作',
        },
      ],
      prevChunkAnchor: '上段收尾短句。',
    });

    const evidencePos = built.prompt.indexOf('【本轮唯一允许引用的文献原文切片】');
    const stylePos = built.prompt.indexOf('【高优先级文风镜像锚点：经济研究范式');
    const userPos = built.prompt.indexOf('【用户指令】');
    expect(evidencePos).toBeGreaterThan(0);
    expect(stylePos).toBeGreaterThan(evidencePos);
    expect(userPos).toBeGreaterThan(stylePos);
    expect(built.prompt).toContain('严禁借用其中任何研究对象、数据或事实');
    expect(built.prompt).toContain('【前序段落韵律衔接锚点');
    expect(built.prompt).toContain('上段收尾短句。');
    expect(built.prompt).toContain('赋能');

    const badDraft = '值得注意的是，数字金融赋能中小企业并具有重要意义。';
    const report = scoreStyleFidelity(badDraft, dna, 'strict');
    expect(report.passed).toBe(false);

    const calPrompt = buildStyleCalibrationPrompt({
      mode: 'library',
      originalDraft: badDraft,
      segments: [{ text: badDraft, relation: 'paraphrase', evidenceIds: ['E1'], verified: true }],
      styleDna: dna,
      fidelityReport: report,
      evidenceWithIds: built.evidenceWithIds,
      strength: 'strict',
    });
    expect(calPrompt).toContain('【文风校准微调');
    expect(calPrompt).toContain('【零造句铁律】');
    expect(calPrompt).toContain('E1');
    expect(calPrompt).toContain('值得注意的是');
    expect(calPrompt).toContain(GROUNDING_JSON_START);
  });
});
