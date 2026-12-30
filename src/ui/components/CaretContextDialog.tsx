import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  BookOpen,
  ClipboardPaste,
  Copy,
  Scissors,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AiJobStatus,
  ChatViewEntry,
  GroundedSegment,
  GroundingMode,
  ResolvedCitation,
} from '../../shared/types';
import { isImeComposing } from '../lib/a11y-utils';
import { stripEvidenceTags } from '../lib/doc-helpers';
import {
  makeFloatingDialogGlassOpts,
  useGlassSurface,
  useGlassTabs,
  type GlassTone,
} from '../lib/qyin-glass-bridge';
import { LuminousRingCard } from './LuminousRing';

interface CaretContextDialogProps {
  anchor: { x: number; y: number };
  entries: ChatViewEntry[];
  job: AiJobStatus | null;
  glassTone: GlassTone;
  activeZoteroCount: number;
  activeStyleName?: string;
  onCut: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onSend: (prompt: string, mode: GroundingMode) => void;
  onCancelJob: () => void;
  onInsertAtCursor: (
    text: string,
    citations: ResolvedCitation[],
    segments?: GroundedSegment[]
  ) => void;
  onCopyText: (text: string) => void;
  onInspectCitation: (cite: ResolvedCitation, rect: DOMRect) => void;
  onClose: () => void;
}

/**
 * Minimal Qyin Liquid Glass 3.0.1 floating dialog triggered by right-clicking at the caret.
 */
export const CaretContextDialog: React.FC<CaretContextDialogProps> = ({
  anchor,
  entries,
  job,
  glassTone,
  activeZoteroCount,
  activeStyleName,
  onCut,
  onCopy,
  onPaste,
  onSend,
  onCancelJob,
  onInsertAtCursor,
  onCopyText,
  onInspectCitation,
  onClose,
}) => {
  const [mode, setMode] = useState<GroundingMode>('library');
  const [draft, setDraft] = useState('');
  const glassRef = useGlassSurface<HTMLDivElement>(makeFloatingDialogGlassOpts(glassTone));
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const modeTabsRef = useGlassTabs<HTMLDivElement>(mode, {
    nesting: 'through',
    inset: 2,
    reflection: 'soft',
    tabTextScale: 1.0,
    accent: mode === 'library' ? 'var(--pw-accent)' : 'var(--pw-text-primary)',
    theme: glassTone,
    darkInk: glassTone === 'light',
  });
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Re-measure QyinGlass.tabs once the 180ms scale(0.96->1) pop-in settles so pill width & fit are exact
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const el = modeTabsRef.current;
      if (el) window.QyinGlass?.get(el)?.refresh?.();
    }, 210);
    return () => window.clearTimeout(timer);
  }, [modeTabsRef]);

  const setRef = (node: HTMLDivElement | null) => {
    glassRef.current = node;
    dialogRef.current = node;
  };

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if ((target as HTMLElement).closest?.('.pw-citation-popover')) return;
      if (dialogRef.current && !dialogRef.current.contains(target)) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onMouseDown);
    };
  }, [onClose]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [entries.length, job?.status]);

  const width = Math.min(400, window.innerWidth - 20);
  const maxHeight = 456;
  const left = Math.max(10, Math.min(window.innerWidth - width - 12, anchor.x + 8));
  const top = Math.max(56, Math.min(window.innerHeight - maxHeight - 16, anchor.y - 18));

  const isRunning =
    !!job &&
    ['queued', 'draining_previous', 'compacting', 'running', 'validating', 'retrying'].includes(
      job.status
    );

  const submit = () => {
    const q = draft.trim();
    if (!q || isRunning) return;
    setDraft('');
    onSend(q, mode);
  };

  return (
    <div
      ref={setRef}
      className="pw-caret-dialog liquid-glass-dialog animate-pop-in origin-top-left"
      data-glass-tone={glassTone}
      style={{ top, left, width }}
      role="dialog"
      aria-label="光标悬浮对话"
      onContextMenu={(e) => e.stopPropagation()}
    >
      <div className="pw-caret-topbar">
        <div className="pw-caret-edit-icons">
          <button
            type="button"
            className="pw-tb-btn"
            style={{ height: 26, minWidth: 26 }}
            onClick={onCut}
            aria-label="剪切"
            title="剪切"
          >
            <Scissors size={12.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="pw-tb-btn"
            style={{ height: 26, minWidth: 26 }}
            onClick={onCopy}
            aria-label="复制"
            title="复制"
          >
            <Copy size={12.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="pw-tb-btn"
            style={{ height: 26, minWidth: 26 }}
            onClick={onPaste}
            aria-label="粘贴"
            title="粘贴"
          >
            <ClipboardPaste size={12.5} aria-hidden="true" />
          </button>
        </div>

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
          >
            <span data-qg-text="">仅基于本稿</span>
          </button>
        </div>

        <button
          type="button"
          className="pw-close-btn"
          onClick={onClose}
          aria-label="收起光标悬浮对话"
          title="收起并保留会话 (Esc)"
        >
          <X size={13.5} aria-hidden="true" />
        </button>
      </div>

      <div className="pw-caret-context-bar">
        <span className="pw-badge pw-badge-accent">
          <BookOpen size={10} />
          已选文献 {activeZoteroCount} 篇
        </span>
        {activeStyleName && (
          <span className="pw-badge pw-badge-success">
            <Sparkles size={10} />
            {activeStyleName}
          </span>
        )}
        <span style={{ fontSize: 10.5, color: 'var(--pw-text-muted)', marginLeft: 'auto' }}>
          永久单会话
        </span>
      </div>

      <div ref={scrollRef} className="pw-caret-messages">
        {entries.length === 0 && !isRunning ? (
          <div
            style={{
              textAlign: 'center',
              padding: '22px 12px',
              fontSize: 12,
              color: 'var(--pw-text-tertiary)',
              lineHeight: 1.55,
            }}
          >
            在光标处直接提问，默认严格核对右侧勾选的 Zotero 文献原文；
            <br />
            不显示思考过程，结果可一键插入正文。
          </div>
        ) : (
          entries.slice(-10).map((entry) => {
            const cites = entry.citations ?? entry.result?.citations ?? [];
            const answerText = stripEvidenceTags(entry.result?.plainText || entry.rawText || '');
            const hasWarn = Boolean(entry.result?.hasUnverifiedSegments);
            return (
              <React.Fragment key={entry.id}>
                <div className="pw-turn-q">{entry.prompt}</div>
                <div className="pw-turn-a">
                  {entry.error ? (
                    <div className="pw-warning-callout" style={{ padding: '5px 8px' }}>
                      <AlertTriangle size={13} style={{ flexShrink: 0 }} />
                      <span>{entry.error}</span>
                    </div>
                  ) : entry.cancelled ? (
                    <div style={{ fontSize: 11.5, color: 'var(--pw-text-tertiary)' }}>
                      已取消本次提问
                    </div>
                  ) : (
                    <>
                      {hasWarn && (
                        <div className="pw-warning-callout" style={{ padding: '4px 7px', fontSize: 11 }}>
                          <AlertTriangle size={12} style={{ flexShrink: 0 }} />
                          <span>存在未匹配所选文献原文的段落，请人工核对。</span>
                        </div>
                      )}
                      {entry.result?.styleFidelity && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          <span
                            className={`pw-badge ${
                              entry.result.styleFidelity.passed
                                ? 'pw-badge-accent'
                                : 'pw-badge-warning'
                            }`}
                            style={{ fontSize: 10 }}
                            title={[
                              entry.result.styleFidelity.summary,
                              `AI 套话命中：${entry.result.styleFidelity.aiClicheHits.length} 处`,
                              `句长偏差：${entry.result.styleFidelity.lengthDeltaChars > 0 ? '+' : ''}${entry.result.styleFidelity.lengthDeltaChars.toFixed(1)} 字`,
                              `节奏偏差：${Math.round(entry.result.styleFidelity.cadenceDelta * 100)}%`,
                            ].join('\n')}
                          >
                            文风贴合 {Math.round(entry.result.styleFidelity.score)}%
                            {entry.result.styleFidelity.calibrated ? ' · 已校准' : ''}
                          </span>
                        </div>
                      )}
                      <div style={{ whiteSpace: 'pre-wrap' }}>{answerText}</div>
                      {cites.length > 0 && (
                        <div className="pw-cite-card-strip">
                          {cites.map((c) => (
                            <button
                              key={`${entry.id}-${c.chunkId}`}
                              type="button"
                              className="pw-cite-mini-btn"
                              onClick={(e) =>
                                onInspectCitation(c, e.currentTarget.getBoundingClientRect())
                              }
                            >
                              <BookOpen size={10} />
                              <span>
                                {c.authorsLabel} ({c.year || 'n.d.'})
                                {c.pageLabel ? ` ${c.pageLabel}` : ''}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="pw-turn-actions">
                        <button
                          type="button"
                          className="glass-btn glass-btn-primary"
                          style={{ padding: '3px 9px', fontSize: 11 }}
                          onClick={() =>
                            onInsertAtCursor(answerText, cites, entry.result?.segments)
                          }
                        >
                          <ArrowDownToLine size={11} />
                          <span>插入到光标处</span>
                        </button>
                        <button
                          type="button"
                          className="glass-btn"
                          style={{ padding: '3px 9px', fontSize: 11 }}
                          onClick={() => onCopyText(answerText)}
                        >
                          <Copy size={11} />
                          <span>复制</span>
                        </button>
                        {cites[0] && (
                          <button
                            type="button"
                            className="glass-btn glass-btn-ghost"
                            style={{ padding: '3px 7px', fontSize: 11 }}
                            onClick={(e) =>
                              onInspectCitation(cites[0]!, e.currentTarget.getBoundingClientRect())
                            }
                          >
                            <span>查原文</span>
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </React.Fragment>
            );
          })
        )}

        {isRunning && (
          <div className="pw-turn-a">
            <LuminousRingCard
              size={22}
              thickness={2.4}
              label={
                job?.status === 'draining_previous'
                  ? '等待上一轮后台收尾…'
                  : job?.status === 'retrying'
                    ? '未通过引文核对，严格重写中…'
                    : mode === 'library'
                      ? '检索 Zotero 文献并核对原文…'
                      : '基于本稿构思回答…'
              }
              startedAt={job?.createdAt ? Date.parse(job.createdAt) : Date.now()}
              onCancel={onCancelJob}
            />
          </div>
        )}
      </div>

      <div className="pw-caret-footer">
        <div className="pw-ai-input-row">
          <textarea
            ref={inputRef}
            rows={1}
            aria-label="在光标处向 AI 提问"
            placeholder="提问（Enter 发送，Shift+Enter 换行）…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            style={{ maxHeight: 72 }}
          />
          <button
            type="button"
            className="glass-btn glass-btn-primary pw-ai-send-btn"
            onClick={submit}
            disabled={!draft.trim() || isRunning}
            aria-label="发送提问"
            title="发送"
          >
            <Send size={13} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
};
