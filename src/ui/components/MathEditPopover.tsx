import React, { useEffect, useMemo, useRef, useState } from 'react';
import katex from 'katex';
import { Check, X } from 'lucide-react';
import { isImeComposing } from '../lib/a11y-utils';
import {
  makeFloatingDialogGlassOpts,
  useGlassSurface,
  type GlassTone,
} from '../lib/qyin-glass-bridge';

interface MathEditPopoverProps {
  kind: 'inline' | 'block';
  initialLatex: string;
  rect: DOMRect;
  glassTone: GlassTone;
  onSave: (latex: string) => void;
  onClose: () => void;
}

export const MathEditPopover: React.FC<MathEditPopoverProps> = ({
  kind,
  initialLatex,
  rect,
  glassTone,
  onSave,
  onClose,
}) => {
  const [latex, setLatex] = useState(initialLatex);
  const glassRef = useGlassSurface<HTMLDivElement>(makeFloatingDialogGlassOpts(glassTone));
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onMouseDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onMouseDown);
    };
  }, [onClose]);

  const previewHtml = useMemo(() => {
    try {
      return katex.renderToString(latex || 'x', {
        displayMode: kind === 'block',
        throwOnError: false,
        strict: false,
      });
    } catch {
      return latex;
    }
  }, [latex, kind]);

  const width = Math.min(460, window.innerWidth - 24);
  const approxHeight = 248;
  const left = Math.max(
    12,
    Math.min(window.innerWidth - width - 12, rect.left + rect.width / 2 - width / 2)
  );
  const showAbove = rect.bottom + approxHeight > window.innerHeight - 16;
  const top = showAbove
    ? Math.max(54, rect.top - approxHeight - 10)
    : Math.min(window.innerHeight - approxHeight - 12, rect.bottom + 10);

  return (
    <div
      ref={(node) => {
        glassRef.current = node;
        ref.current = node;
      }}
      className={`pw-citation-popover liquid-glass-dialog ${
        showAbove ? 'animate-float-in origin-bottom' : 'animate-float-in-up origin-top'
      }`}
      data-glass-tone={glassTone}
      style={{ top, left, width }}
      role="dialog"
      aria-label={`编辑${kind === 'block' ? '块级' : '行内'} LaTeX 公式`}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontSize: 12.5, fontWeight: 600 }}>
          编辑{kind === 'block' ? '块级' : '行内'} LaTeX 公式
        </span>
        <button
          type="button"
          className="pw-close-btn"
          onClick={onClose}
          aria-label="关闭公式编辑"
          title="关闭 (Esc)"
        >
          <X size={13.5} aria-hidden="true" />
        </button>
      </div>

      <div className="pw-math-preview-box" aria-label="KaTeX 实时预览">
        <div
          className="pw-math-preview-inner"
          dangerouslySetInnerHTML={{ __html: previewHtml }}
        />
      </div>

      <textarea
        className="pw-input"
        style={{
          height: 74,
          padding: '8px 10px',
          fontFamily: 'var(--pw-font-mono)',
          fontSize: 12,
          lineHeight: 1.5,
          resize: 'vertical',
        }}
        aria-label="LaTeX 公式源码"
        autoFocus
        value={latex}
        onChange={(e) => setLatex(e.target.value)}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return;
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            onSave(latex);
          }
        }}
      />

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 10.5, color: 'var(--pw-text-muted)' }}>
          Ctrl / ⌘ + Enter 快捷应用
        </span>
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="glass-btn glass-btn-ghost" onClick={onClose}>
            取消
          </button>
          <button type="button" className="glass-btn glass-btn-primary" onClick={() => onSave(latex)}>
            <Check size={12.5} aria-hidden="true" />
            <span>应用公式</span>
          </button>
        </div>
      </div>
    </div>
  );
};
