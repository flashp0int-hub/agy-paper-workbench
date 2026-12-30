import React, { useEffect, useState } from 'react';
import { EditorContent, type Editor } from '@tiptap/react';
import { Minus, Plus } from 'lucide-react';
import type { CitationStyle } from '../../shared/types';
import type { FormattedBibliographyEntry } from '../../shared/gbt7714';
import {
  A4_PAGE_GAP,
  A4_PAGE_HEIGHT,
  A4_PAGE_STRIDE,
  A4_PAGE_WIDTH,
  DEFAULT_ZOOM_PERCENT,
  MAX_ZOOM_PERCENT,
  MIN_ZOOM_PERCENT,
  normalizeZoomPercent,
} from '../lib/paper-pagination';
import {
  makeFloatingBarGlassOpts,
  useGlassSurface,
  type GlassTone,
} from '../lib/qyin-glass-bridge';

interface PaperCanvasProps {
  editor: Editor | null;
  projectName: string;
  pageCount: number;
  zoom: number;
  citationStyle: CitationStyle;
  zoomGlassTone: GlassTone;
  bibliography: FormattedBibliographyEntry[];
  scrollRef: React.RefObject<HTMLDivElement>;
  contentMeasureRef: React.RefObject<HTMLDivElement>;
  flowStyleRef: React.RefObject<HTMLStyleElement>;
  onZoomChange: (zoom: number) => void;
  onChangeCitationStyle: (style: CitationStyle) => void;
  onReferenceClick: (itemKey: string, rect: DOMRect) => void;
  onScroll: () => void;
  onContextMenuInEditor: (e: React.MouseEvent<HTMLDivElement>) => void;
}

export const PaperCanvas: React.FC<PaperCanvasProps> = ({
  editor,
  projectName,
  pageCount,
  zoom,
  citationStyle,
  zoomGlassTone,
  bibliography,
  scrollRef,
  contentMeasureRef,
  flowStyleRef,
  onZoomChange,
  onChangeCitationStyle,
  onReferenceClick,
  onScroll,
  onContextMenuInEditor,
}) => {
  const [fitScale, setFitScale] = useState(() => {
    if (typeof window === 'undefined') return 1;
    if (window.innerWidth <= 1120) {
      return Math.min(1, Math.max(0.38, (window.innerWidth - 24) / A4_PAGE_WIDTH));
    }
    return 1;
  });
  const zoomPillRef = useGlassSurface<HTMLDivElement>(makeFloatingBarGlassOpts(zoomGlassTone));

  // Auto-fit A4 paper gracefully when center column is narrower than 830px
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const pad = window.innerWidth <= 768 ? 24 : 64;
      const avail = Math.max(240, el.clientWidth - pad);
      setFitScale(avail < A4_PAGE_WIDTH ? Math.min(1, Math.max(0.38, avail / A4_PAGE_WIDTH)) : 1);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [scrollRef]);

  const totalHeight = pageCount * A4_PAGE_HEIGHT + Math.max(0, pageCount - 1) * A4_PAGE_GAP;
  const zoomPercent = normalizeZoomPercent(zoom);
  const userScale = zoomPercent / 100;
  const effectiveScale = userScale * fitScale;

  const handlePaperClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target || !editor) return;
    if (
      target.closest(
        '.pw-prosemirror, .paper-references-section, button, input, textarea, select, a, .pw-citation-chip, .pw-math-inline, .pw-math-block'
      )
    ) {
      return;
    }
    editor.commands.focus('end');
  };

  return (
    <div className="pw-center-column">
      <style ref={flowStyleRef} />
      <div ref={scrollRef} className="paper-canvas-scroll" onScroll={onScroll}>
        <div
          className="paper-zoom-frame"
          style={{
            width: Math.round(A4_PAGE_WIDTH * effectiveScale),
            height: Math.round(totalHeight * effectiveScale),
          }}
        >
          <div
            className="a4-sheet-wrapper"
            style={{
              minHeight: totalHeight,
              transform: `scale(${effectiveScale})`,
              transformOrigin: 'top left',
            }}
          >
            {/* Warm Museum-Gallery A4 Stacked Sheet Backdrops */}
            <div className="a4-page-backdrop-layer" aria-hidden="true">
              {Array.from({ length: pageCount }).map((_, idx) => (
                <React.Fragment key={idx}>
                  <div className="a4-page-card">
                    <div className="a4-page-header-line">
                      <span>{projectName}</span>
                      <span>论文工作台</span>
                    </div>
                    <div className="a4-page-footer">— {idx + 1} —</div>
                  </div>
                  {idx < pageCount - 1 && <div className="a4-page-gap" />}
                </React.Fragment>
              ))}
            </div>

            {/* Continuous TipTap Editable A4 Content Flow */}
            <div
              ref={contentMeasureRef}
              className="a4-content-overlay"
              style={{ minHeight: A4_PAGE_STRIDE - 40 }}
              onClick={handlePaperClick}
              onContextMenu={onContextMenuInEditor}
            >
              <EditorContent editor={editor} />

              {/* Auto-maintained GB/T 7714-2015 References Block */}
              <section className="paper-references-section" aria-label="参考文献">
                <div className="paper-references-header">
                  <h2 className="paper-references-title">参考文献</h2>
                  <div
                    className="paper-references-toggle"
                    role="tablist"
                    aria-label="引文体制"
                  >
                    <span
                      className={`paper-references-indicator${
                        citationStyle === 'author-year' ? ' right' : ''
                      }`}
                      aria-hidden="true"
                    />
                    <button
                      type="button"
                      role="tab"
                      aria-selected={citationStyle === 'sequential'}
                      className={citationStyle === 'sequential' ? 'active' : undefined}
                      onClick={() => onChangeCitationStyle('sequential')}
                    >
                      <span>顺序编码</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={citationStyle === 'author-year'}
                      className={citationStyle === 'author-year' ? 'active' : undefined}
                      onClick={() => onChangeCitationStyle('author-year')}
                    >
                      <span>著者-出版年</span>
                    </button>
                  </div>
                </div>

                {bibliography.length === 0 ? (
                  <div className="paper-references-empty">
                    在正文中插入或采纳 Zotero 引文后，此处将按 GB/T 7714-2015 自动生成并实时重排参考文献表。
                  </div>
                ) : (
                  <ul className="paper-references-list">
                    {bibliography.map((entry) => (
                      <li
                        key={entry.itemKey}
                        className="paper-references-item"
                        onClick={(e) =>
                          onReferenceClick(entry.itemKey, e.currentTarget.getBoundingClientRect())
                        }
                        title="点击查看 Zotero 文献详情与原文摘录"
                      >
                        {citationStyle === 'sequential' && (
                          <span className="paper-references-seq">{entry.marker}</span>
                        )}
                        <span className="paper-references-body">
                          {citationStyle === 'sequential'
                            ? entry.text.replace(/^\[\d+\]\s*/, '')
                            : entry.text}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom-Right Qyin Liquid Glass Zoom Pill (symmetrical chromeGlassTone with ModelCapsule) */}
      <div
        ref={zoomPillRef}
        className="pw-zoom-pill liquid-glass-pill"
        data-glass-tone={zoomGlassTone}
      >
        <button
          type="button"
          className="pw-zoom-btn"
          onClick={() => onZoomChange(Math.max(MIN_ZOOM_PERCENT, zoomPercent - 10))}
          title="缩小 (-10%)"
          aria-label="缩小"
        >
          <Minus size={12} />
        </button>
        <button
          type="button"
          onClick={() => onZoomChange(DEFAULT_ZOOM_PERCENT)}
          title="点击重置为 100%"
          aria-label="重置缩放为 100%"
          style={{
            border: 'none',
            background: 'transparent',
            padding: '0 4px',
            minWidth: 44,
            textAlign: 'center',
            fontWeight: 500,
            cursor: 'pointer',
            fontVariantNumeric: 'tabular-nums',
            color: 'inherit',
          }}
        >
          {zoomPercent}%
        </button>
        <button
          type="button"
          className="pw-zoom-btn"
          onClick={() => onZoomChange(Math.min(MAX_ZOOM_PERCENT, zoomPercent + 10))}
          title="放大 (+10%)"
          aria-label="放大"
        >
          <Plus size={12} />
        </button>
      </div>
    </div>
  );
};
