import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Search, X } from 'lucide-react';
import type { ZoteroItemRecord } from '../../shared/types';
import { formatAuthorsLabel } from '../../shared/gbt7714';
import { isImeComposing, useDialogFocusTrap } from '../lib/a11y-utils';
import {
  makeFloatingDialogGlassOpts,
  useGlassSurface,
  type GlassTone,
} from '../lib/qyin-glass-bridge';

interface InsertCitationModalProps {
  items: ZoteroItemRecord[];
  glassTone: GlassTone;
  onInsert: (item: ZoteroItemRecord) => void;
  onClose: () => void;
}

export const InsertCitationModal: React.FC<InsertCitationModalProps> = ({
  items,
  glassTone,
  onInsert,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const glassRef = useGlassSurface<HTMLDivElement>(makeFloatingDialogGlassOpts(glassTone));
  const modalRef = useRef<HTMLDivElement | null>(null);

  useDialogFocusTrap(modalRef, true);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        i.title.toLowerCase().includes(q) ||
        formatAuthorsLabel(i).toLowerCase().includes(q) ||
        (i.publication || '').toLowerCase().includes(q) ||
        (i.year || '').includes(q)
    );
  }, [items, query]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e) || filtered.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIdx((i) => (i + 1) % filtered.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIdx((i) => (i - 1 + filtered.length) % filtered.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = filtered[selectedIdx];
      if (chosen) {
        onInsert(chosen);
        onClose();
      }
    }
  };

  return (
    <div className="pw-modal-backdrop" onClick={onClose}>
      <div
        ref={(node) => {
          glassRef.current = node;
          modalRef.current = node;
        }}
        className="pw-modal liquid-glass-dialog animate-pop-in"
        data-glass-tone={glassTone}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="手动插入 Zotero 引文"
        tabIndex={-1}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13.5, fontWeight: 600 }}>
            <BookOpen size={15} color="var(--pw-accent)" aria-hidden="true" />
            <span>手动插入 Zotero 引文 (GB/T 7714)</span>
          </div>
          <button
            type="button"
            className="pw-close-btn"
            onClick={onClose}
            aria-label="关闭插入引文窗口"
            title="关闭 (Esc)"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        <div className="pw-search-box">
          <Search size={13.5} color="var(--pw-text-tertiary)" aria-hidden="true" />
          <input
            autoFocus
            aria-label="搜索文献标题、作者、期刊或年份"
            placeholder="搜索标题、作者、期刊或年份（↑/↓ 选择，Enter 插入）…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
          />
          {query && (
            <button
              type="button"
              className="pw-search-clear"
              onClick={() => setQuery('')}
              aria-label="清空搜索词"
              title="清空"
            >
              <X size={11} aria-hidden="true" />
            </button>
          )}
        </div>

        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            maxHeight: 340,
          }}
        >
          {filtered.length === 0 ? (
            <div
              style={{
                textAlign: 'center',
                padding: 24,
                color: 'var(--pw-text-tertiary)',
                fontSize: 12,
              }}
            >
              未找到匹配文献，请先在右侧「文献库藏」同步本地 Zotero 库。
            </div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.key}
                type="button"
                className={`pw-menu-item${idx === selectedIdx ? ' pw-modal-item-selected' : ''}`}
                style={{
                  alignItems: 'flex-start',
                  padding: '8px 10px',
                  flexDirection: 'column',
                  gap: 2.5,
                }}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => {
                  onInsert(item);
                  onClose();
                }}
              >
                <span style={{ fontWeight: 600, fontSize: 12.5, lineHeight: 1.38 }}>
                  {item.title}
                </span>
                <span
                  style={{
                    fontSize: 11,
                    color: 'var(--pw-text-secondary)',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {formatAuthorsLabel(item)} · {item.year || 'n.d.'}
                  {item.publication ? ` · 《${item.publication}》` : ''}
                  {item.indexedChunkCount > 0 ? ` · ${item.indexedChunkCount} 块原文` : ''}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
