export const A4_PAGE_WIDTH = 794; // 210mm at 96dpi
export const A4_PAGE_HEIGHT = 1123; // 297mm at 96dpi
export const A4_PAGE_GAP = 28;
export const A4_PAGE_STRIDE = A4_PAGE_HEIGHT + A4_PAGE_GAP; // 1151
export const A4_CONTENT_TOP_PAD = 96;
export const A4_CONTENT_BOTTOM_PAD = 104;
export const A4_USABLE_HEIGHT = A4_PAGE_HEIGHT - A4_CONTENT_TOP_PAD - A4_CONTENT_BOTTOM_PAD; // 923

export const DEFAULT_ZOOM_PERCENT = 100;
export const MIN_ZOOM_PERCENT = 50;
export const MAX_ZOOM_PERCENT = 200;

/**
 * Normalize zoom to percentage (50..200, default 100).
 * Safely converts legacy decimal scales (e.g. 0.75..1.5) if ever encountered.
 */
export function normalizeZoomPercent(raw: number | null | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_ZOOM_PERCENT;
  }
  const pct = raw <= 3 ? raw * 100 : raw;
  return Math.min(MAX_ZOOM_PERCENT, Math.max(MIN_ZOOM_PERCENT, Math.round(pct)));
}

export interface PageThumbnailSnippet {
  pageNumber: number;
  lines: Array<{ text: string; isHeading: boolean; widthPct: number }>;
  empty: boolean;
}

/** Extract readable visible text while skipping hidden KaTeX MathML/TeX annotations. */
function extractVisibleBlockText(el: HTMLElement): string {
  if (el.classList.contains('pw-math-block')) {
    const eqNum = el.querySelector('.pw-math-block-number')?.textContent?.trim() ?? '';
    return eqNum ? `[公式 ${eqNum}]` : '[数学公式]';
  }
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent || '');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const child = node as HTMLElement;
    if (child.classList.contains('katex-mathml')) return;
    if (child.classList.contains('pw-math-inline')) {
      parts.push('[式]');
      return;
    }
    if (child.classList.contains('pw-math-block-number')) return;
    child.childNodes.forEach(walk);
  };
  el.childNodes.forEach(walk);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

interface MeasuredFlowItem {
  selector: string;
  top: number;
  height: number;
  baseMarginTop: number;
  isHeading: boolean;
  isRefSection: boolean;
}

/**
 * Computes ProseMirror-safe CSS pagination rules (injected into an external <style> tag
 * so we NEVER touch DOM attributes/styles inside contenteditable `.pw-prosemirror`).
 * Keeps every block, equation, table, heading (with Keep-with-Next), and reference item
 * strictly inside each A4 sheet's printable safe zone (top 96px .. bottom 1019px).
 */
function syncA4PageFlowCss(contentEl: HTMLElement, flowStyleEl: HTMLStyleElement | null): void {
  if (!flowStyleEl) return;

  // 1. Temporarily clear previous rules to measure natural un-pushed geometry cleanly
  const prevCss = flowStyleEl.textContent || '';
  if (prevCss) {
    flowStyleEl.textContent = '';
  }

  const contentRect = contentEl.getBoundingClientRect();
  const scale = contentEl.offsetWidth > 0 ? contentRect.width / contentEl.offsetWidth : 1;
  const safeScale = scale > 0.1 ? scale : 1;

  const items: MeasuredFlowItem[] = [];

  const pmEl = contentEl.querySelector<HTMLElement>('.pw-prosemirror');
  if (pmEl) {
    const children = Array.from(pmEl.children) as HTMLElement[];
    children.forEach((el, idx) => {
      const r = el.getBoundingClientRect();
      const height = r.height / safeScale;
      if (height <= 0) return;
      items.push({
        selector: `.a4-content-overlay .pw-prosemirror > :nth-child(${idx + 1})`,
        top: (r.top - contentRect.top) / safeScale,
        height,
        baseMarginTop: parseFloat(getComputedStyle(el).marginTop) || 0,
        isHeading: /^H[1-4]$/.test(el.tagName),
        isRefSection: false,
      });
    });
  }

  const refSection = contentEl.querySelector<HTMLElement>('.paper-references-section');
  if (refSection) {
    const r = refSection.getBoundingClientRect();
    const headerEl = refSection.querySelector<HTMLElement>('.paper-references-header');
    const firstItem = refSection.querySelector<HTMLElement>('.paper-references-item');
    const headerKeepHeight =
      ((headerEl?.getBoundingClientRect().height ?? 44) +
        (firstItem?.getBoundingClientRect().height ?? 56) +
        24) /
      safeScale;
    items.push({
      selector: '.a4-content-overlay .paper-references-section',
      top: (r.top - contentRect.top) / safeScale,
      height: Math.min(r.height / safeScale, headerKeepHeight),
      baseMarginTop: parseFloat(getComputedStyle(refSection).marginTop) || 0,
      isHeading: true,
      isRefSection: true,
    });

    const refItems = Array.from(
      refSection.querySelectorAll<HTMLElement>('.paper-references-item')
    );
    refItems.forEach((el, idx) => {
      const ir = el.getBoundingClientRect();
      const h = ir.height / safeScale;
      if (h <= 0) return;
      items.push({
        selector: `.a4-content-overlay .paper-references-list > :nth-child(${idx + 1})`,
        top: (ir.top - contentRect.top) / safeScale,
        height: h,
        baseMarginTop: parseFloat(getComputedStyle(el).marginTop) || 0,
        isHeading: false,
        isRefSection: false,
      });
    });
  }

  // 2. Single pure-math forward pass: ZERO layout thrashing, ZERO double-counting!
  const rules: string[] = [];
  let cumulativeDelta = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const next = items[i + 1];

    const top = item.top + cumulativeDelta;
    const bottom = top + item.height;

    const pageIdx = Math.max(0, Math.floor(top / A4_PAGE_STRIDE));
    const usableStart = pageIdx * A4_PAGE_STRIDE + A4_CONTENT_TOP_PAD;
    const usableEnd = pageIdx * A4_PAGE_STRIDE + (A4_PAGE_HEIGHT - A4_CONTENT_BOTTOM_PAD);

    let extraPush = 0;

    // Keep-with-next for headings: avoid leaving a lone H2/H3/H4 stranded at the bottom of a page
    const headingOrphaned =
      item.isHeading &&
      !item.isRefSection &&
      next &&
      !next.isRefSection &&
      next.top + cumulativeDelta + next.height > usableEnd &&
      next.top + cumulativeDelta + next.height - top <= A4_USABLE_HEIGHT - 16;

    if (top < usableStart - 1) {
      extraPush = usableStart - top;
    } else if (
      headingOrphaned ||
      (bottom > usableEnd && item.height <= A4_USABLE_HEIGHT - 16)
    ) {
      const nextUsableStart = (pageIdx + 1) * A4_PAGE_STRIDE + A4_CONTENT_TOP_PAD;
      extraPush = Math.max(0, nextUsableStart - top);
    }

    if (extraPush > 0.5) {
      const finalMargin = Math.round((item.baseMarginTop + extraPush) * 10) / 10;
      rules.push(`${item.selector} { margin-top: ${finalMargin}px !important; }`);
      cumulativeDelta += extraPush;
    }
  }

  const nextCss = rules.join('\n');
  if (nextCss !== prevCss || flowStyleEl.textContent !== nextCss) {
    flowStyleEl.textContent = nextCss;
  }
}

/**
 * Computes real paginated A4 sheet count and miniature page snippets
 * directly from the rendered ProseMirror + bibliography container.
 */
export function measureA4Pages(
  contentEl: HTMLElement | null,
  flowStyleEl: HTMLStyleElement | null = null
): { pageCount: number; snippets: PageThumbnailSnippet[] } {
  if (!contentEl) {
    return {
      pageCount: 1,
      snippets: [{ pageNumber: 1, lines: [], empty: true }],
    };
  }

  syncA4PageFlowCss(contentEl, flowStyleEl);

  const contentRect = contentEl.getBoundingClientRect();
  const scale = contentEl.offsetWidth > 0 ? contentRect.width / contentEl.offsetWidth : 1;
  const safeScale = scale > 0.1 ? scale : 1;

  const blocks = contentEl.querySelectorAll(
    '.pw-prosemirror > h1, .pw-prosemirror > h2, .pw-prosemirror > h3, .pw-prosemirror > h4, .pw-prosemirror > p, .pw-prosemirror > ul, .pw-prosemirror > ol, .pw-prosemirror > table, .pw-prosemirror > blockquote, .pw-prosemirror > .react-renderer, .pw-prosemirror > .pw-math-block, .paper-references-title, .paper-references-item'
  );

  let maxBottom = 0;
  blocks.forEach((node) => {
    const r = (node as HTMLElement).getBoundingClientRect();
    const bottom = (r.bottom - contentRect.top) / safeScale;
    if (bottom > maxBottom) maxBottom = bottom;
  });

  const pageCount = Math.max(
    1,
    Math.ceil(Math.max(maxBottom - 12, 1) / A4_PAGE_STRIDE)
  );

  const buckets: Array<Array<{ text: string; isHeading: boolean; widthPct: number }>> =
    Array.from({ length: pageCount }, () => []);

  const lineStride = 34;

  blocks.forEach((node) => {
    const el = node as HTMLElement;
    const rect = el.getBoundingClientRect();
    const topPx = (rect.top - contentRect.top) / safeScale;
    const pageIdx = Math.max(
      0,
      Math.min(pageCount - 1, Math.floor(Math.max(0, topPx - 12) / A4_PAGE_STRIDE))
    );
    const mathEl = el.classList.contains('pw-math-block')
      ? el
      : el.querySelector<HTMLElement>('.pw-math-block');
    const rawText = extractVisibleBlockText(mathEl ?? el);
    if (!rawText && el.tagName !== 'TABLE') return;

    const isHeading =
      /^H[1-4]$/.test(el.tagName) || el.classList.contains('paper-references-title');
    if (el.tagName === 'TABLE') {
      buckets[pageIdx].push({ text: '[三线表格]', isHeading: false, widthPct: 96 });
      buckets[pageIdx].push({ text: '', isHeading: false, widthPct: 96 });
      return;
    }

    const lineEstimate = isHeading
      ? 1
      : Math.max(1, Math.min(4, Math.ceil(rawText.length / lineStride)));
    for (let i = 0; i < lineEstimate; i++) {
      if (buckets[pageIdx].length >= 22) break;
      const chunk = rawText.slice(i * lineStride, (i + 1) * lineStride);
      if (!chunk) continue;
      buckets[pageIdx].push({
        text: chunk,
        isHeading,
        widthPct: isHeading
          ? Math.min(82, Math.max(36, rawText.length * 4.2))
          : i === lineEstimate - 1
            ? Math.min(92, Math.max(35, (chunk.length / lineStride) * 100))
            : 96,
      });
    }
  });

  const snippets: PageThumbnailSnippet[] = buckets.map((lines, i) => ({
    pageNumber: i + 1,
    lines,
    empty: lines.length === 0,
  }));

  return { pageCount, snippets };
}
