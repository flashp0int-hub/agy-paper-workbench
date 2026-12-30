import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer, NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import React, { useMemo, useSyncExternalStore } from 'react';
import katex from 'katex';
import type { CitationStyle } from '../../shared/types';

/* -------------------------------------------------------------------------- */
/* Reactive Citation Label Store (updates ALL TipTap NodeViews instantly)     */
/* -------------------------------------------------------------------------- */

interface CitationSnapshot {
  style: CitationStyle;
  inlineLabels: Record<string, string>;
  version: number;
}

let citationSnapshot: CitationSnapshot = {
  style: 'sequential',
  inlineLabels: {},
  version: 0,
};

const citationListeners = new Set<() => void>();

export function publishCitationSnapshot(
  style: CitationStyle,
  inlineLabels: Record<string, string>
): void {
  citationSnapshot = {
    style,
    inlineLabels,
    version: citationSnapshot.version + 1,
  };
  citationListeners.forEach((listener) => listener());
}

function subscribeCitations(listener: () => void): () => void {
  citationListeners.add(listener);
  return () => citationListeners.delete(listener);
}

function getCitationSnapshot(): CitationSnapshot {
  return citationSnapshot;
}

export interface EditorCallbacks {
  getCitationStyle: () => CitationStyle;
  getCitationLabel: (itemKey: string, pageLabel?: string) => string;
  onCitationClick: (attrs: {
    itemKey: string;
    evidenceId?: string;
    chunkId?: string;
    pageLabel?: string;
    excerpt?: string;
    unverified?: boolean;
    rect: DOMRect;
  }) => void;
  onMathClick: (attrs: {
    kind: 'inline' | 'block';
    latex: string;
    pos: number;
    rect: DOMRect;
  }) => void;
}

/* -------------------------------------------------------------------------- */
/* Paragraph extension with academic first-line indent (2em) & line-height    */
/* -------------------------------------------------------------------------- */

import Paragraph from '@tiptap/extension-paragraph';

export const AcademicParagraph = Paragraph.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      indent: {
        default: true,
        parseHTML: (el) => el.getAttribute('data-indent') !== 'false',
        renderHTML: (attrs) => ({
          'data-indent': attrs.indent === false ? 'false' : 'true',
        }),
      },
      lineHeight: {
        default: null,
        parseHTML: (el) => el.style.lineHeight || null,
        renderHTML: (attrs) =>
          attrs.lineHeight ? { style: `line-height: ${attrs.lineHeight}` } : {},
      },
    };
  },
});

/* -------------------------------------------------------------------------- */
/* Inline Clickable GB/T 7714 Citation Chip Node                              */
/* -------------------------------------------------------------------------- */

function createCitationView(callbacks: EditorCallbacks): React.FC<ReactNodeViewProps> {
  return ({ node }) => {
    const snap = useSyncExternalStore(subscribeCitations, getCitationSnapshot, getCitationSnapshot);
    const attrs = node.attrs as {
      itemKey: string;
      evidenceId?: string;
      chunkId?: string;
      pageLabel?: string;
      excerpt?: string;
      unverified?: boolean;
    };
    const style = snap.style;
    const rawLabel = snap.inlineLabels[attrs.itemKey];
    // Render crisp academic inline chips: `[1]` (sequential) or `(张三等, 2024)` (author-year).
    // Verbatim page labels are surfaced inside the Liquid Glass popover on click.
    const label = rawLabel || (style === 'sequential' ? '[?]' : `(${attrs.itemKey})`);

    const openPopover = (el: HTMLElement) => {
      callbacks.onCitationClick({
        ...attrs,
        rect: el.getBoundingClientRect(),
      });
    };

    const handleMouseDown = (e: React.MouseEvent<HTMLSpanElement>) => {
      // Stop ProseMirror atom node selection from swallowing or racing the click event
      e.preventDefault();
      e.stopPropagation();
    };

    const handleClick = (e: React.MouseEvent<HTMLSpanElement>) => {
      e.preventDefault();
      e.stopPropagation();
      openPopover(e.currentTarget);
    };

    return (
      <NodeViewWrapper
        as="span"
        className={`pw-citation-chip${style === 'author-year' ? ' author-year' : ''}${
          attrs.unverified ? ' unverified' : ''
        }`}
        contentEditable={false}
        role="button"
        tabIndex={0}
        onMouseDown={handleMouseDown}
        onClick={handleClick}
        onKeyDown={(e: React.KeyboardEvent<HTMLSpanElement>) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openPopover(e.currentTarget);
          }
        }}
        title={
          attrs.unverified
            ? '未匹配所选文献原文 — 点击核对'
            : `点击查看 Zotero 原文溯源${attrs.pageLabel ? ` (${attrs.pageLabel})` : ''}`
        }
        data-item-key={attrs.itemKey}
      >
        {label}
      </NodeViewWrapper>
    );
  };
}

export function createCitationExtension(callbacks: EditorCallbacks) {
  return Node.create({
    name: 'citation',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,

    addAttributes() {
      return {
        itemKey: { default: '' },
        evidenceId: { default: null },
        chunkId: { default: null },
        pageLabel: { default: null },
        excerpt: { default: null },
        unverified: { default: false },
      };
    },

    parseHTML() {
      return [{ tag: 'span[data-citation-item-key]' }];
    },

    renderHTML({ HTMLAttributes }) {
      return [
        'span',
        mergeAttributes(HTMLAttributes, {
          'data-citation-item-key': HTMLAttributes.itemKey,
          class: 'pw-citation-chip',
        }),
        `[${HTMLAttributes.itemKey}]`,
      ];
    },

    addNodeView() {
      return ReactNodeViewRenderer(createCitationView(callbacks));
    },
  });
}

/* -------------------------------------------------------------------------- */
/* KaTeX Math Inline & Block Nodes                                            */
/* -------------------------------------------------------------------------- */

function renderKatexHtml(latex: string, displayMode: boolean): { html: string; ok: boolean } {
  try {
    return {
      html: katex.renderToString(latex || 'x', {
        displayMode,
        throwOnError: false,
        strict: false,
        output: 'htmlAndMathml',
      }),
      ok: true,
    };
  } catch {
    return { html: latex, ok: false };
  }
}

function createMathInlineView(callbacks: EditorCallbacks): React.FC<ReactNodeViewProps> {
  return ({ node, getPos }) => {
    const latex = String(node.attrs.latex ?? '');
    const rendered = useMemo(() => renderKatexHtml(latex, false), [latex]);
    const handleClick = (e: React.MouseEvent<HTMLSpanElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const pos = typeof getPos === 'function' ? getPos() : -1;
      callbacks.onMathClick({
        kind: 'inline',
        latex,
        pos,
        rect: e.currentTarget.getBoundingClientRect(),
      });
    };
    return (
      <NodeViewWrapper
        as="span"
        className="pw-math-inline"
        contentEditable={false}
        onClick={handleClick}
        title="点击编辑 LaTeX 行内公式"
      >
        {rendered.ok ? (
          <span dangerouslySetInnerHTML={{ __html: rendered.html }} />
        ) : (
          <span className="pw-math-error">${latex}$</span>
        )}
      </NodeViewWrapper>
    );
  };
}

function createMathBlockView(callbacks: EditorCallbacks): React.FC<ReactNodeViewProps> {
  return ({ node, getPos }) => {
    const latex = String(node.attrs.latex ?? '');
    const eqNumber = node.attrs.equationNumber ? String(node.attrs.equationNumber) : '';
    const rendered = useMemo(() => renderKatexHtml(latex, true), [latex]);
    const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const pos = typeof getPos === 'function' ? getPos() : -1;
      callbacks.onMathClick({
        kind: 'block',
        latex,
        pos,
        rect: e.currentTarget.getBoundingClientRect(),
      });
    };
    return (
      <NodeViewWrapper
        as="div"
        className="pw-math-block"
        contentEditable={false}
        onClick={handleClick}
        title="点击编辑 LaTeX 块级公式"
      >
        {rendered.ok ? (
          <span dangerouslySetInnerHTML={{ __html: rendered.html }} />
        ) : (
          <span className="pw-math-error">$${latex}$$</span>
        )}
        {eqNumber && <span className="pw-math-block-number">({eqNumber})</span>}
      </NodeViewWrapper>
    );
  };
}

export function createMathInlineExtension(callbacks: EditorCallbacks) {
  return Node.create({
    name: 'mathInline',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,

    addAttributes() {
      return {
        latex: { default: 'x_i' },
      };
    },

    parseHTML() {
      return [{ tag: 'span[data-math-inline]' }];
    },

    renderHTML({ HTMLAttributes }) {
      return [
        'span',
        mergeAttributes(HTMLAttributes, { 'data-math-inline': HTMLAttributes.latex }),
        `$${HTMLAttributes.latex}$`,
      ];
    },

    addNodeView() {
      return ReactNodeViewRenderer(createMathInlineView(callbacks));
    },
  });
}

export function createMathBlockExtension(callbacks: EditorCallbacks) {
  return Node.create({
    name: 'mathBlock',
    group: 'block',
    atom: true,
    selectable: true,

    addAttributes() {
      return {
        latex: { default: 'y = f(x)' },
        equationNumber: { default: null },
      };
    },

    parseHTML() {
      return [{ tag: 'div[data-math-block]' }];
    },

    renderHTML({ HTMLAttributes }) {
      return [
        'div',
        mergeAttributes(HTMLAttributes, { 'data-math-block': HTMLAttributes.latex }),
        `$$${HTMLAttributes.latex}$$`,
      ];
    },

    addNodeView() {
      return ReactNodeViewRenderer(createMathBlockView(callbacks));
    },
  });
}
