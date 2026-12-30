import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  BookOpen,
  Check,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import type {
  AiJobStatus,
  AiTaskKind,
  GroundedSegment,
  GroundingMode,
  ModelOption,
  ResolvedCitation,
} from '../../shared/types';
import { isImeComposing } from '../lib/a11y-utils';
import { computeAcademicDiff } from '../lib/diff-utils';
import { stripEvidenceTags } from '../lib/doc-helpers';
import {
  makeFloatingBarGlassOpts,
  useGlassButton,
  useGlassSurface,
  useGlassTabs,
  type GlassTone,
} from '../lib/qyin-glass-bridge';
import { LuminousRingCard } from './LuminousRing';

interface SelectionAiBarProps {
  selectedText: string;
  selectionRect: DOMRect;
  job: AiJobStatus | null;
  glassTone: GlassTone;
  modelCatalog: ModelOption[];
  activeZoteroCount: number;
  activeStyleName?: string;
  onTrigger: (taskKind: AiTaskKind, mode: GroundingMode, instruction: string) => void;
  onCancelJob: () => void;
  onReplace: (
    text: string,
    citations: ResolvedCitation[],
    hasUnverified: boolean,
    segments?: GroundedSegment[]
  ) => void;
  onInsertBelow: (
    text: string,
    citations: ResolvedCitation[],
    hasUnverified: boolean,
    segments?: GroundedSegment[]
  ) => void;
  onRetry: () => void;
  onClose: () => void;
  onInspectCitation: (cite: ResolvedCitation, rect: DOMRect) => void;
}

const QUICK_CHIPS: Array<{
  kind: AiTaskKind;
  label: string;
  defaultMode: GroundingMode;
  prompt: string;
}> = [
  {
    kind: 'selection_cited_rewrite',
    label: '文献支撑改写',
    defaultMode: 'library',
    prompt: '结合所选 Zotero 文献原文改写并强化实证或理论支撑，严格标注来源。',
  },
  {
    kind: 'selection_style',
    label: '文风重塑',
    defaultMode: 'manuscript',
    prompt: '按当前文风基因卡重塑中文学术表达与长短句节奏，不引入原稿外新事实。',
  },
  {
    kind: 'selection_logic',
    label: '强化逻辑链',
    defaultMode: 'manuscript',
    prompt: '理顺段落因果衔接与论证过渡，保持既有观点和数据不变。',
  },
  {
    kind: 'selection_condense',
    label: '精简凝练',
    defaultMode: 'manuscript',
    prompt: '删除冗余修饰与套话，凝练表达核心论断，保留关键信息。',
  },
  {
    kind: 'selection_expand',
    label: '扩写论证',
    defaultMode: 'library',
    prompt: '仅基于所选文献中的直接或间接依据适当扩写论证，严禁编造库外内容。',
  },
];

export const SelectionAiBar: React.FC<SelectionAiBarProps> = ({
  selectedText,
  selectionRect,
  job,
  glassTone,
  modelCatalog,
  activeZoteroCount,
  activeStyleName,
  onTrigger,
  onCancelJob,
  onReplace,
  onInsertBelow,
  onRetry,
  onClose,
  onInspectCitation,
}) => {
  const [mode, setMode] = useState<GroundingMode>('library');
  const [instruction, setInstruction] = useState('');

  const isRunning =
    !!job &&
    ['queued', 'draining_previous', 'compacting', 'running', 'validating', 'retrying'].includes(
      job.status
    );
  const isDone = job?.status === 'done' && !!job.result;
  const isError = job?.status === 'error';

  const barRef = useGlassSurface<HTMLDivElement>(makeFloatingBarGlassOpts(glassTone));
  const modeTabsRef = useGlassTabs<HTMLDivElement>(
    mode,
    {
      nesting: 'through',
      inset: 2,
      reflection: 'soft',
      tabTextScale: 1.0,
      accent: mode === 'library' ? 'var(--pw-accent)' : 'var(--pw-text-primary)',
      theme: glassTone,
      darkInk: glassTone === 'light',
    },
    !isRunning && !isDone
  );
  const replaceBtnRef = useGlassButton<HTMLButtonElement>(
    { keepHostPaint: true, reflection: 'soft', theme: glassTone },
    isDone
  );

  // Re-measure QyinGlass.tabs once the 180ms entrance scale(0.96->1) completes so fit metrics are exact
  useEffect(() => {
    if (isRunning || isDone) return;
    const timer = window.setTimeout(() => {
      const el = modeTabsRef.current;
      if (el) window.QyinGlass?.get(el)?.refresh?.();
    }, 210);
    return () => window.clearTimeout(timer);
  }, [isRunning, isDone, modeTabsRef]);

  const modelDisplayName = useMemo(() => {
    const used = job?.modelUsed;
    if (!used) return '';
    const found = modelCatalog.find((m) => m.id === used);
    return found ? found.shortLabel || found.label : used;
  }, [job?.modelUsed, modelCatalog]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (
          job &&
          ['queued', 'draining_previous', 'compacting', 'running', 'validating', 'retrying'].includes(
            job.status
          )
        ) {
          onCancelJob();
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [job, onCancelJob, onClose]);

  const barWidth = Math.min(isDone ? 548 : 516, window.innerWidth - 20);
  const approxHeight = isDone ? 350 : isRunning ? 84 : 116;
  const left = Math.max(
    10,
    Math.min(
      window.innerWidth - barWidth - 10,
      selectionRect.left + selectionRect.width / 2 - barWidth / 2
    )
  );
  const showAbove = selectionRect.bottom + approxHeight > window.innerHeight - 18;
  const top = showAbove
    ? Math.max(56, selectionRect.top - approxHeight - 10)
    : Math.min(window.innerHeight - approxHeight - 16, selectionRect.bottom + 10);

  const cleanResultText = useMemo(() => {
    if (!isDone || !job?.result) return '';
    return stripEvidenceTags(job.result.plainText);
  }, [isDone, job?.result]);

  const diffSpans = useMemo(() => {
    if (!isDone || !job?.result) return [];
    return computeAcademicDiff(selectedText, cleanResultText);
  }, [isDone, job?.result, selectedText, cleanResultText]);

  const handleSubmitCustom = (e: React.FormEvent) => {
    e.preventDefault();
    const q = instruction.trim();
    if (!q) return;
    onTrigger('selection_custom', mode, q);
  };

  const statusLabel = (() => {
    if (!job) return '';
    switch (job.status) {
      case 'draining_previous':
        return '等待上一轮后台收尾…';
      case 'compacting':
        return '正在保活压缩上下文…';
      case 'validating':
        return '正在核对 Zotero 文献原文…';
      case 'retrying':
        return '检测到未验证引用，正在严格重写纠偏…';
      default:
        return mode === 'library' ? '正在研读所选文献并生成…' : '正在基于本稿优化表达…';
    }
  })();

  const citations = job?.result?.citations ?? [];
  const hasUnverified = Boolean(job?.result?.hasUnverifiedSegments);

  return (
    <div
      ref={barRef}
      className={`pw-selection-bar liquid-glass ${
        showAbove ? 'animate-float-in origin-bottom' : 'animate-float-in-up origin-top'
      }`}
      data-glass-tone={glassTone}
      style={{ top, left, width: barWidth }}
      onMouseDown={(e) => e.stopPropagation()}
      role="dialog"
      aria-label="选区 AI 优化条"
    >
      {isRunning ? (
        <LuminousRingCard
          size={24}
          thickness={2.6}
          label={statusLabel}
          sublabel={activeStyleName ? `文风：${activeStyleName}` : undefined}
          startedAt={job?.createdAt ? Date.parse(job.createdAt) : Date.now()}
          onCancel={onCancelJob}
        />
      ) : isDone && job?.result ? (
        <>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span
                className={`pw-badge ${hasUnverified ? 'pw-badge-danger' : 'pw-badge-success'}`}
              >
                {hasUnverified
                  ? '含未验证段落'
                  : job.result.grounded
                    ? '原文核验通过'
                    : '证据不足提示'}
              </span>
              {job.result.styleFidelity && (
                <span
                  className={`pw-badge ${
                    job.result.styleFidelity.passed ? 'pw-badge-accent' : 'pw-badge-warning'
                  }`}
                  title={[
                    job.result.styleFidelity.summary,
                    `AI 套话命中：${job.result.styleFidelity.aiClicheHits.length} 处${
                      job.result.styleFidelity.aiClicheHits.length > 0
                        ? `（${job.result.styleFidelity.aiClicheHits.join('、')}）`
                        : ''
                    }`,
                    `句长偏差：${job.result.styleFidelity.lengthDeltaChars > 0 ? '+' : ''}${job.result.styleFidelity.lengthDeltaChars.toFixed(1)} 字`,
                    `节奏偏差：${Math.round(job.result.styleFidelity.cadenceDelta * 100)}%`,
                    `「的」字偏差：${job.result.styleFidelity.deParticleDelta > 0 ? '+' : ''}${job.result.styleFidelity.deParticleDelta.toFixed(2)}/百字`,
                  ].join('\n')}
                >
                  文风贴合 {Math.round(job.result.styleFidelity.score)}%
                  {job.result.styleFidelity.calibrated ? ' · 已校准' : ''}
                </span>
              )}
              {job.retryCount ? (
                <span className="pw-badge pw-badge-warning">已自动纠偏 {job.retryCount} 次</span>
              ) : null}
              {modelDisplayName && (
                <span
                  style={{ fontSize: 10.5, color: 'var(--pw-text-tertiary)' }}
                  title={`执行模型：${job.modelUsed}`}
                >
                  {modelDisplayName}
                </span>
              )}
            </div>
            <button
              type="button"
              className="pw-close-btn"
              onClick={onClose}
              aria-label="关闭修订结果"
              title="关闭"
            >
              <X size={13.5} aria-hidden="true" />
            </button>
          </div>

          {!job.result.grounded && job.result.missingEvidenceReason && (
            <div className="pw-warning-callout">
              <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>{job.result.missingEvidenceReason}</span>
            </div>
          )}

          {hasUnverified && (
            <div className="pw-warning-callout">
              <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
              <div>
                <strong>未匹配所选文献原文：</strong>
                {job.result.segments
                  .filter((s) => !s.verified)
                  .map((s, idx) => (
                    <div key={idx} style={{ marginTop: 2 }}>
                      <span style={{ textDecoration: 'underline wavy var(--pw-danger)' }}>
                        {stripEvidenceTags(s.text).slice(0, 72)}
                        {stripEvidenceTags(s.text).length > 72 ? '…' : ''}
                      </span>
                      {s.warning ? `（${s.warning}）` : ''}
                    </div>
                  ))}
              </div>
            </div>
          )}

          <div className="pw-diff-box" aria-label="修订对比 Diff">
            {diffSpans.map((span, idx) => (
              <span
                key={idx}
                className={span.added ? 'pw-diff-add' : span.removed ? 'pw-diff-del' : undefined}
              >
                {span.value}
              </span>
            ))}
          </div>

          {citations.length > 0 && (
            <div className="pw-cite-card-strip">
              {citations.map((cite) => (
                <button
                  key={`${cite.evidenceId}-${cite.chunkId}`}
                  type="button"
                  className="pw-cite-mini-btn"
                  onClick={(e) => onInspectCitation(cite, e.currentTarget.getBoundingClientRect())}
                  title={`点击查看原文：${cite.title}`}
                >
                  <BookOpen size={11} />
                  <span>
                    {cite.authorsLabel} ({cite.year || 'n.d.'})
                    {cite.pageLabel ? ` ${cite.pageLabel}` : ''}
                  </span>
                </button>
              ))}
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
            <button type="button" className="glass-btn glass-btn-ghost" onClick={onClose}>
              取消
            </button>
            <button type="button" className="glass-btn" onClick={onRetry}>
              <RefreshCw size={12} />
              <span>重试</span>
            </button>
            <button
              type="button"
              className="glass-btn"
              onClick={() =>
                onInsertBelow(cleanResultText, citations, hasUnverified, job.result!.segments)
              }
            >
              <ArrowDownToLine size={12} />
              <span>插入下方</span>
            </button>
            <button
              ref={replaceBtnRef}
              type="button"
              className="glass-btn glass-btn-primary"
              onClick={() =>
                onReplace(cleanResultText, citations, hasUnverified, job.result!.segments)
              }
            >
              <Check size={12.5} />
              <span data-qg-glyph="">替换选区</span>
            </button>
          </div>
        </>
      ) : (
        <>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <div className="pw-selection-chips">
              {QUICK_CHIPS.map((chip) => (
                <button
                  key={chip.kind}
                  type="button"
                  className="pw-action-chip"
                  onClick={() => onTrigger(chip.kind, chip.defaultMode, chip.prompt)}
                  title={chip.prompt}
                >
                  {chip.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="pw-close-btn"
              onClick={onClose}
              aria-label="关闭选区优化条"
              title="关闭 (Esc)"
            >
              <X size={13.5} aria-hidden="true" />
            </button>
          </div>

          {isError && job?.error && (
            <div className="pw-warning-callout" style={{ padding: '6px 9px' }}>
              <AlertTriangle size={13} aria-hidden="true" style={{ flexShrink: 0 }} />
              <span>{job.error}</span>
            </div>
          )}

          <form onSubmit={handleSubmitCustom} className="pw-ai-input-row">
            <input
              type="text"
              aria-label="输入自定义 AI 优化指令"
              placeholder={
                mode === 'library'
                  ? `自定义指令（核对已选 ${activeZoteroCount} 篇文献）…`
                  : '仅基于本稿优化指令（回车发送）…'
              }
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault();
              }}
            />
            <div
              ref={modeTabsRef}
              className="mode-toggle-pill mode-toggle-compact"
              role="tablist"
              aria-label="依据模式"
            >
              <button
                type="button"
                role="tab"
                data-qg-tab=""
                aria-selected={mode === 'library'}
                className={`mode-toggle-btn${mode === 'library' ? ' active' : ''}`}
                onClick={() => setMode('library')}
                title="严格锚定已勾选 Zotero 文献原文"
              >
                <span data-qg-text="">文献库藏</span>
              </button>
              <button
                type="button"
                role="tab"
                data-qg-tab=""
                aria-selected={mode === 'manuscript'}
                className={`mode-toggle-btn${mode === 'manuscript' ? ' active-manuscript' : ''}`}
                onClick={() => setMode('manuscript')}
                title="仅基于本稿既有内容润色"
              >
                <span data-qg-text="">仅基于本稿</span>
              </button>
            </div>
            <button
              type="submit"
              className="glass-btn glass-btn-primary pw-ai-send-btn"
              disabled={!instruction.trim()}
              aria-label="发送自定义指令"
              title="发送"
            >
              <Send size={13} aria-hidden="true" />
            </button>
          </form>
        </>
      )}
    </div>
  );
};
