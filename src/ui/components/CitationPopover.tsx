import React, { useEffect, useRef } from 'react';
import { AlertTriangle, BookOpen, Copy, FileText, X } from 'lucide-react';
import type { ZoteroEvidenceChunk, ZoteroItemRecord } from '../../shared/types';
import { formatAuthorsLabel, formatBibliographyEntry } from '../../shared/gbt7714';
import {
  makeFloatingDialogGlassOpts,
  useGlassSurface,
  type GlassTone,
} from '../lib/qyin-glass-bridge';

export interface ActiveCitationPopover {
  itemKey: string;
  inlineLabel?: string;
  pageLabel?: string;
  excerpt?: string;
  unverified?: boolean;
  rect: DOMRect;
  item?: ZoteroItemRecord | null;
  chunks?: ZoteroEvidenceChunk[];
}

interface CitationPopoverProps {
  data: ActiveCitationPopover;
  glassTone: GlassTone;
  onClose: () => void;
  onCopy: (text: string) => void;
}

const SOURCE_LABELS: Record<string, string> = {
  pdf: 'PDF 原文',
  annotation: 'PDF 批注',
  note: 'Zotero 笔记',
  abstract: '摘要',
  metadata: '书目信息',
};

export const CitationPopover: React.FC<CitationPopoverProps> = ({
  data,
  glassTone,
  onClose,
  onCopy,
}) => {
  const glassRef = useGlassSurface<HTMLDivElement>(makeFloatingDialogGlassOpts(glassTone));
  const innerRef = useRef<HTMLDivElement | null>(null);

  const setRef = (node: HTMLDivElement | null) => {
    glassRef.current = node;
    innerRef.current = node;
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onMouseDown = (e: MouseEvent) => {
      if (innerRef.current && !innerRef.current.contains(e.target as Node)) onClose();
    };
    const timer = window.setTimeout(() => {
      window.addEventListener('mousedown', onMouseDown);
    }, 0);
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onMouseDown);
    };
  }, [onClose]);

  const width = Math.min(372, window.innerWidth - 24);
  const approxHeight = 264;
  const left = Math.max(12, Math.min(window.innerWidth - width - 12, data.rect.left - 40));
  const showAbove = data.rect.bottom + approxHeight > window.innerHeight - 16;
  const top = showAbove
    ? Math.max(56, data.rect.top - approxHeight - 8)
    : Math.min(window.innerHeight - 120, data.rect.bottom + 8);

  const primaryChunk = data.chunks?.[0];
  const excerptText =
    data.excerpt ||
    primaryChunk?.text ||
    data.item?.abstractNote ||
    '暂未抽取到原文摘录，请在右侧「文献库藏」刷新索引。';
  const sourceType = primaryChunk?.sourceType ?? 'pdf';
  const pageLabel = data.pageLabel || primaryChunk?.pageLabel;
  const bibText = data.item ? formatBibliographyEntry(data.item) : '';

  return (
    <div
      ref={setRef}
      className={`pw-citation-popover liquid-glass-dialog ${
        showAbove ? 'animate-float-in origin-bottom' : 'animate-float-in-up origin-top'
      }`}
      data-glass-tone={glassTone}
      style={{ top, left, width }}
      role="dialog"
      aria-label="引文原文溯源"
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span className="pw-badge pw-badge-accent">
              <BookOpen size={10} />
              {data.inlineLabel || `[${data.itemKey}]`}
            </span>
            <span className="pw-badge pw-badge-success">
              {SOURCE_LABELS[sourceType] || '原文'}
            </span>
            {pageLabel && (
              <span style={{ fontSize: 11, color: 'var(--pw-text-tertiary)' }}>{pageLabel}</span>
            )}
          </div>
          <div style={{ fontSize: 12.5, fontWeight: 600, lineHeight: 1.4, color: 'var(--pw-text-primary)' }}>
            {data.item?.title || `文献条目 ${data.itemKey}`}
          </div>
          {data.item && (
            <div style={{ fontSize: 11, color: 'var(--pw-text-secondary)' }}>
              {formatAuthorsLabel(data.item)} · {data.item.year || 'n.d.'}
              {data.item.publication ? ` · 《${data.item.publication}》` : ''}
            </div>
          )}
        </div>
        <button
          type="button"
          className="pw-close-btn"
          onClick={onClose}
          aria-label="关闭引文溯源卡片"
          title="关闭"
        >
          <X size={13.5} aria-hidden="true" />
        </button>
      </div>

      {data.unverified && (
        <div className="pw-warning-callout" style={{ padding: '5px 8px', fontSize: 11 }}>
          <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>该引用未被确定性后校验完全匹配，请人工核对下方原文摘录。</span>
        </div>
      )}

      <div className="pw-quote-box">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            fontSize: 10.5,
            color: 'var(--pw-text-tertiary)',
            marginBottom: 4,
            fontFamily: 'var(--pw-font-ui)',
          }}
        >
          <FileText size={11} />
          <span>Zotero 逐字原文摘录</span>
        </div>
        <div>“{excerptText}”</div>
        {primaryChunk?.annotationComment && (
          <div
            style={{
              marginTop: 5,
              fontSize: 11,
              color: 'var(--pw-warning)',
              fontFamily: 'var(--pw-font-ui)',
            }}
          >
            批注：{primaryChunk.annotationComment}
          </div>
        )}
      </div>

      {bibText && (
        <div style={{ fontSize: 10.5, color: 'var(--pw-text-tertiary)', lineHeight: 1.42 }}>
          {bibText}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
        <button
          type="button"
          className="glass-btn"
          style={{ padding: '4px 10px', fontSize: 11.5 }}
          onClick={() => onCopy(excerptText)}
        >
          <Copy size={11.5} />
          <span>复制原文</span>
        </button>
        {bibText && (
          <button
            type="button"
            className="glass-btn"
            style={{ padding: '4px 10px', fontSize: 11.5 }}
            onClick={() => onCopy(bibText)}
          >
            <span>复制国标著录</span>
          </button>
        )}
      </div>
    </div>
  );
};
