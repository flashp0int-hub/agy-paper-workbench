/**
 * Bidirectional `.docx` engine (v1 scope: text, headings, tables, lists,
 * KaTeX/LaTeX formulas as native Word OMML `m:oMath`, GB/T 7714-2015 citations
 * & auto bibliography; NO embedded images in v1).
 */

import fs from 'node:fs';
import path from 'node:path';
import mammoth from 'mammoth';
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  HeadingLevel,
  Packer,
  PageNumber,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ParagraphChild,
} from 'docx';
import { orderAndFormatBibliography } from '../shared/gbt7714';
import type {
  CitationStyle,
  DocxExportArgs,
  DocxExportResult,
  DocxImportChunkArgs,
  DocxImportResult,
  DocumentJson,
  TipTapMark,
  TipTapNode,
  ZoteroItemRecord,
} from '../shared/types';
import { createOmmlParagraphChild, latexToOmml } from './omml';
import {
  countDocumentWords,
  extractCitationNodes,
  ProjectStore,
  writeBufferAtomic,
} from './project-store';
import { ZoteroEngine } from './zotero-engine';

/* -------------------------------------------------------------------------- */
/* Lightweight Pure-JS HTML -> TipTap JSON Parser (for `mammoth` output)      */
/* -------------------------------------------------------------------------- */

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

interface HtmlElement {
  kind: 'element';
  tag: string;
  attrs: Record<string, string>;
  children: HtmlNode[];
}

interface HtmlText {
  kind: 'text';
  text: string;
}

type HtmlNode = HtmlElement | HtmlText;

const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link']);

function parseHtmlAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const regex = /([a-zA-Z0-9:_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(attrText)) !== null) {
    const key = m[1]!.toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[key] = decodeHtmlEntities(val);
  }
  return attrs;
}

function parseHtmlToTree(html: string): { children: HtmlNode[]; skippedImages: number } {
  const root: HtmlElement = { kind: 'element', tag: 'root', attrs: {}, children: [] };
  const stack: HtmlElement[] = [root];
  let skippedImages = 0;

  const tokenRegex = /<!--[\s\S]*?-->|<\/?([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(html)) !== null) {
    if (match.index > lastIndex) {
      const text = decodeHtmlEntities(html.slice(lastIndex, match.index));
      if (text) {
        stack[stack.length - 1]!.children.push({ kind: 'text', text });
      }
    }
    lastIndex = tokenRegex.lastIndex;

    const rawToken = match[0];
    if (rawToken.startsWith('<!--')) continue;

    const tagName = (match[1] ?? '').toLowerCase();
    const attrText = match[2] ?? '';
    const isClosing = rawToken.startsWith('</');
    const selfClosing = rawToken.endsWith('/>') || VOID_TAGS.has(tagName);

    if (isClosing) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i]!.tag === tagName) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    if (tagName === 'img') {
      skippedImages++;
      continue;
    }

    const elem: HtmlElement = {
      kind: 'element',
      tag: tagName,
      attrs: parseHtmlAttributes(attrText),
      children: [],
    };
    stack[stack.length - 1]!.children.push(elem);
    if (!selfClosing) {
      stack.push(elem);
    }
  }

  if (lastIndex < html.length) {
    const tail = decodeHtmlEntities(html.slice(lastIndex));
    if (tail) {
      stack[stack.length - 1]!.children.push({ kind: 'text', text: tail });
    }
  }

  return { children: root.children, skippedImages };
}

function collectInlineNodes(nodes: HtmlNode[], activeMarks: TipTapMark[]): TipTapNode[] {
  const result: TipTapNode[] = [];

  for (const node of nodes) {
    if (node.kind === 'text') {
      if (!node.text) continue;
      result.push({
        type: 'text',
        text: node.text,
        ...(activeMarks.length > 0 ? { marks: activeMarks.map((m) => ({ ...m })) } : {}),
      });
      continue;
    }

    if (node.tag === 'br') {
      result.push({ type: 'hardBreak' });
      continue;
    }

    let nextMarks = activeMarks;
    const addMark = (type: string, attrs?: Record<string, unknown>): void => {
      if (!nextMarks.some((m) => m.type === type)) {
        nextMarks = [...nextMarks, attrs ? { type, attrs } : { type }];
      }
    };

    switch (node.tag) {
      case 'strong':
      case 'b':
        addMark('bold');
        break;
      case 'em':
      case 'i':
        addMark('italic');
        break;
      case 'u':
        addMark('underline');
        break;
      case 's':
      case 'del':
      case 'strike':
        addMark('strike');
        break;
      case 'sup':
        addMark('superscript');
        break;
      case 'sub':
        addMark('subscript');
        break;
      case 'code':
        addMark('code');
        break;
      default:
        break;
    }

    result.push(...collectInlineNodes(node.children, nextMarks));
  }

  return result;
}

function trimEmptyInline(inlines: TipTapNode[]): TipTapNode[] {
  const hasMeaningful = inlines.some(
    (n) => n.type !== 'text' || (n.text && n.text.length > 0)
  );
  return hasMeaningful ? inlines : [];
}

function convertListElement(elem: HtmlElement): TipTapNode {
  const listType = elem.tag === 'ol' ? 'orderedList' : 'bulletList';
  const items: TipTapNode[] = [];

  for (const child of elem.children) {
    if (child.kind !== 'element' || child.tag !== 'li') continue;
    const nestedBlocks: TipTapNode[] = [];
    const inlineBuffer: HtmlNode[] = [];

    const flushInline = (): void => {
      const inlines = trimEmptyInline(collectInlineNodes(inlineBuffer, []));
      inlineBuffer.length = 0;
      if (inlines.length > 0) {
        nestedBlocks.push({ type: 'paragraph', content: inlines });
      }
    };

    for (const liChild of child.children) {
      if (
        liChild.kind === 'element' &&
        (liChild.tag === 'ul' || liChild.tag === 'ol' || liChild.tag === 'p')
      ) {
        flushInline();
        if (liChild.tag === 'p') {
          const inlines = trimEmptyInline(collectInlineNodes(liChild.children, []));
          if (inlines.length > 0) nestedBlocks.push({ type: 'paragraph', content: inlines });
        } else {
          nestedBlocks.push(convertListElement(liChild));
        }
      } else {
        inlineBuffer.push(liChild);
      }
    }
    flushInline();
    if (nestedBlocks.length === 0) {
      nestedBlocks.push({ type: 'paragraph', content: [] });
    }
    items.push({ type: 'listItem', content: nestedBlocks });
  }

  return { type: listType, content: items };
}

function convertTableElement(elem: HtmlElement): TipTapNode {
  const rows: TipTapNode[] = [];
  const collectRows = (nodes: HtmlNode[], inHeader: boolean): void => {
    for (const n of nodes) {
      if (n.kind !== 'element') continue;
      if (n.tag === 'thead') {
        collectRows(n.children, true);
      } else if (n.tag === 'tbody' || n.tag === 'tfoot') {
        collectRows(n.children, false);
      } else if (n.tag === 'tr') {
        const cells: TipTapNode[] = [];
        for (const c of n.children) {
          if (c.kind !== 'element' || (c.tag !== 'td' && c.tag !== 'th')) continue;
          const cellType = inHeader || c.tag === 'th' ? 'tableHeader' : 'tableCell';
          const blockChildren = convertBlockNodes(c.children, false);
          if (blockChildren.length === 0) {
            blockChildren.push({ type: 'paragraph', content: [] });
          }
          const colspan = Number(c.attrs.colspan ?? 1);
          const rowspan = Number(c.attrs.rowspan ?? 1);
          const attrs: Record<string, unknown> = {};
          if (colspan > 1) attrs.colspan = colspan;
          if (rowspan > 1) attrs.rowspan = rowspan;
          cells.push({
            type: cellType,
            ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
            content: blockChildren,
          });
        }
        if (cells.length > 0) {
          rows.push({ type: 'tableRow', content: cells });
        }
      }
    }
  };
  collectRows(elem.children, false);
  return { type: 'table', content: rows };
}

function convertBlockNodes(nodes: HtmlNode[], defaultIndent: boolean): TipTapNode[] {
  const blocks: TipTapNode[] = [];
  let inlineBuffer: HtmlNode[] = [];

  const flushInlineAsParagraph = (): void => {
    if (inlineBuffer.length === 0) return;
    const inlines = trimEmptyInline(collectInlineNodes(inlineBuffer, []));
    inlineBuffer = [];
    if (inlines.length > 0) {
      const text = inlines.map((n) => n.text ?? '').join('').trim();
      if (text || inlines.some((n) => n.type !== 'text')) {
        blocks.push({
          type: 'paragraph',
          ...(defaultIndent ? { attrs: { textAlign: 'justify', indent: true } } : {}),
          content: inlines,
        });
      }
    }
  };

  for (const node of nodes) {
    if (node.kind === 'text') {
      if (node.text.trim()) inlineBuffer.push(node);
      continue;
    }

    if (/^h[1-6]$/.test(node.tag)) {
      flushInlineAsParagraph();
      const rawLevel = Number(node.tag[1]);
      const level = Math.min(4, Math.max(1, rawLevel));
      const inlines = trimEmptyInline(collectInlineNodes(node.children, []));
      if (inlines.length > 0) {
        blocks.push({
          type: 'heading',
          attrs: { level, textAlign: level === 1 ? 'center' : 'left' },
          content: inlines,
        });
      }
    } else if (node.tag === 'p') {
      flushInlineAsParagraph();
      const inlines = trimEmptyInline(collectInlineNodes(node.children, []));
      if (inlines.length > 0) {
        blocks.push({
          type: 'paragraph',
          ...(defaultIndent ? { attrs: { textAlign: 'justify', indent: true } } : {}),
          content: inlines,
        });
      }
    } else if (node.tag === 'ul' || node.tag === 'ol') {
      flushInlineAsParagraph();
      blocks.push(convertListElement(node));
    } else if (node.tag === 'table') {
      flushInlineAsParagraph();
      const tableNode = convertTableElement(node);
      if (Array.isArray(tableNode.content) && tableNode.content.length > 0) {
        blocks.push(tableNode);
      }
    } else if (node.tag === 'blockquote') {
      flushInlineAsParagraph();
      const inner = convertBlockNodes(node.children, false);
      if (inner.length > 0) {
        blocks.push({ type: 'blockquote', content: inner });
      }
    } else if (node.tag === 'div' || node.tag === 'section' || node.tag === 'article') {
      flushInlineAsParagraph();
      blocks.push(...convertBlockNodes(node.children, defaultIndent));
    } else {
      inlineBuffer.push(node);
    }
  }

  flushInlineAsParagraph();
  return blocks;
}

export function htmlToTipTapDoc(html: string): { doc: DocumentJson; skippedImages: number } {
  const { children, skippedImages } = parseHtmlToTree(html);
  const blocks = convertBlockNodes(children, true);
  if (blocks.length === 0) {
    blocks.push({
      type: 'paragraph',
      attrs: { textAlign: 'justify', indent: true },
      content: [],
    });
  }
  return {
    doc: { type: 'doc', content: blocks },
    skippedImages,
  };
}

/* -------------------------------------------------------------------------- */
/* DOCX Import                                                                */
/* -------------------------------------------------------------------------- */

export async function importDocxFile(
  store: ProjectStore,
  args: { projectId: string; filePath: string; replaceDocument?: boolean }
): Promise<DocxImportResult> {
  if (!fs.existsSync(args.filePath)) {
    throw new Error(`未找到要导入的 .docx 文件：${args.filePath}`);
  }
  const res = await mammoth.convertToHtml(
    { path: args.filePath },
    {
      ignoreEmptyParagraphs: true,
    }
  );
  const warnings: string[] = [];
  for (const msg of res.messages ?? []) {
    if (msg.type === 'warning' && msg.message) {
      warnings.push(msg.message);
    }
  }
  const { doc, skippedImages } = htmlToTipTapDoc(res.value);
  if (skippedImages > 0) {
    warnings.push(`v1 暂不包含论文图片导入，已跳过 ${skippedImages} 张图片并完整保留文字、标题、列表与表格。`);
  }

  const wordCount = countDocumentWords(doc);
  if (args.replaceDocument !== false) {
    const existing = store.loadDocument(args.projectId);
    if (existing.wordCount > 0) {
      store.createSnapshot(args.projectId, existing.content, '导入 .docx 前自动备份');
    }
    store.saveDocument({
      projectId: args.projectId,
      content: doc,
      createSnapshot: false,
    });
  }

  return {
    completed: true,
    content: doc,
    wordCount,
    warnings,
  };
}

export async function importDocxChunk(
  store: ProjectStore,
  args: DocxImportChunkArgs
): Promise<DocxImportResult> {
  const saved = store.storeUploadChunk({
    uploadId: args.uploadId,
    fileName: args.fileName,
    chunkIndex: args.chunkIndex,
    totalChunks: args.totalChunks,
    base64Data: args.base64Data,
    destDir: path.join(store.tmpDir, 'docx_imports'),
  });
  if (!saved.completed || !saved.filePath) {
    return { completed: false, uploadId: args.uploadId };
  }
  try {
    return await importDocxFile(store, {
      projectId: args.projectId,
      filePath: saved.filePath,
      replaceDocument: args.replaceDocument,
    });
  } finally {
    try {
      fs.unlinkSync(saved.filePath);
    } catch {
      // ignore
    }
  }
}

/* -------------------------------------------------------------------------- */
/* DOCX Export (A4 + SimSun 12pt 2-char indent + Heiti + OMML + GB/T 7714)    */
/* -------------------------------------------------------------------------- */

const A4_WIDTH_TWIPS = 11906; // 210mm
const A4_HEIGHT_TWIPS = 16838; // 297mm
const MARGIN_TOP_BOTTOM_TWIPS = 1440; // 2.54cm
const MARGIN_LEFT_RIGHT_TWIPS = 1797; // 3.17cm
const BODY_FONT_SIZE_HALF_PT = 24; // 12pt (小四)
const BODY_LINE_SPACING = 360; // 1.5x (240 * 1.5)
const FIRST_LINE_INDENT_TWIPS = 480; // 2 chars at 12pt (2 * 12pt * 20 twips/pt)

interface ExportContext {
  citationStyle: CitationStyle;
  inlineLabelByItemKey: Map<string, string>;
  itemByKey: Map<string, ZoteroItemRecord>;
  seqIndexByItemKey: Map<string, number>;
  formulaCount: number;
  ommlConvertedCount: number;
  ommlFallbackCount: number;
  citationCount: number;
  warnings: string[];
}

function mapAlignment(raw?: unknown): (typeof AlignmentType)[keyof typeof AlignmentType] {
  switch (raw) {
    case 'center':
      return AlignmentType.CENTER;
    case 'right':
      return AlignmentType.RIGHT;
    case 'justify':
      return AlignmentType.JUSTIFIED;
    default:
      return AlignmentType.LEFT;
  }
}

function mapHeadingLevel(level: number): (typeof HeadingLevel)[keyof typeof HeadingLevel] {
  switch (level) {
    case 1:
      return HeadingLevel.HEADING_1;
    case 2:
      return HeadingLevel.HEADING_2;
    case 3:
      return HeadingLevel.HEADING_3;
    default:
      return HeadingLevel.HEADING_4;
  }
}

function mapHeadingSizeHalfPt(level: number): number {
  switch (level) {
    case 1:
      return 32; // 16pt 三号
    case 2:
      return 28; // 14pt 四号
    case 3:
      return 24; // 12pt 小四 bold
    default:
      return 24;
  }
}

function parseFontSizeHalfPt(raw?: unknown, fallback = BODY_FONT_SIZE_HALF_PT): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.round(raw * 2);
  }
  if (typeof raw === 'string') {
    const ptMatch = raw.match(/([\d.]+)\s*pt/i);
    if (ptMatch) return Math.round(Number(ptMatch[1]) * 2);
    const num = Number(raw);
    if (Number.isFinite(num) && num > 6 && num < 72) return Math.round(num * 2);
  }
  return fallback;
}

function buildFontRunConfig(eastAsia: string): {
  ascii: string;
  hAnsi: string;
  eastAsia: string;
  cs: string;
} {
  return {
    ascii: 'Times New Roman',
    hAnsi: 'Times New Roman',
    eastAsia,
    cs: 'Times New Roman',
  };
}

function resolveMarksStyle(
  marks: TipTapMark[] | undefined,
  defaultEastAsia: string,
  defaultSize: number,
  defaultBold = false
): {
  bold: boolean;
  italics: boolean;
  underline?: { type: 'single' };
  strike?: boolean;
  superScript?: boolean;
  subScript?: boolean;
  font: ReturnType<typeof buildFontRunConfig>;
  size: number;
} {
  let bold = defaultBold;
  let italics = false;
  let underline = false;
  let strike = false;
  let superScript = false;
  let subScript = false;
  let eastAsia = defaultEastAsia;
  let size = defaultSize;

  for (const mark of marks ?? []) {
    switch (mark.type) {
      case 'bold':
        bold = true;
        break;
      case 'italic':
        italics = true;
        break;
      case 'underline':
        underline = true;
        break;
      case 'strike':
        strike = true;
        break;
      case 'superscript':
        superScript = true;
        break;
      case 'subscript':
        subScript = true;
        break;
      case 'textStyle': {
        if (typeof mark.attrs?.fontFamily === 'string' && mark.attrs.fontFamily.trim()) {
          const ff = mark.attrs.fontFamily.split(',')[0]!.replace(/['"]/g, '').trim();
          eastAsia = ff || defaultEastAsia;
        }
        if (mark.attrs?.fontSize) {
          size = parseFontSizeHalfPt(mark.attrs.fontSize, defaultSize);
        }
        break;
      }
      default:
        break;
    }
  }

  return {
    bold,
    italics,
    ...(underline ? { underline: { type: 'single' as const } } : {}),
    ...(strike ? { strike: true } : {}),
    ...(superScript ? { superScript: true } : {}),
    ...(subScript ? { subScript: true } : {}),
    font: buildFontRunConfig(eastAsia),
    size,
  };
}

function convertInlineChildren(
  nodes: TipTapNode[] | undefined,
  ctx: ExportContext,
  options: { eastAsia: string; size: number; bold?: boolean }
): ParagraphChild[] {
  const children: ParagraphChild[] = [];

  for (const node of nodes ?? []) {
    if (node.type === 'text') {
      const style = resolveMarksStyle(
        node.marks,
        options.eastAsia,
        options.size,
        options.bold ?? false
      );
      children.push(
        new TextRun({
          text: node.text ?? '',
          bold: style.bold,
          italics: style.italics,
          ...(style.underline ? { underline: style.underline } : {}),
          ...(style.strike ? { strike: style.strike } : {}),
          ...(style.superScript ? { superScript: style.superScript } : {}),
          ...(style.subScript ? { subScript: style.subScript } : {}),
          font: style.font,
          size: style.size,
        })
      );
      continue;
    }

    if (node.type === 'hardBreak') {
      children.push(new TextRun({ break: 1 }));
      continue;
    }

    if (node.type === 'citation' || node.type === 'citationNode') {
      const itemKey = typeof node.attrs?.itemKey === 'string' ? node.attrs.itemKey : '';
      const pageLabel = typeof node.attrs?.pageLabel === 'string' ? node.attrs.pageLabel : undefined;
      const seqNum = ctx.seqIndexByItemKey.get(itemKey);
      let label = ctx.inlineLabelByItemKey.get(itemKey);
      if (!label) {
        label = itemKey ? `[${itemKey}]` : '[?]';
      } else if (ctx.citationStyle === 'sequential' && pageLabel && !label.includes('(')) {
        label = `${label}(${pageLabel})`;
      } else if (ctx.citationStyle === 'sequential' && seqNum && !label.startsWith('[')) {
        label = `[${seqNum}]`;
      }
      ctx.citationCount++;
      children.push(
        new TextRun({
          text: label,
          superScript: ctx.citationStyle === 'sequential',
          font: buildFontRunConfig('SimSun'),
          size: options.size,
        })
      );
      continue;
    }

    if (
      node.type === 'mathInline' ||
      node.type === 'inlineMath' ||
      node.type === 'math_inline'
    ) {
      const latex = typeof node.attrs?.latex === 'string' ? node.attrs.latex : '';
      ctx.formulaCount++;
      const conv = latexToOmml(latex, false);
      const child = conv.ok && conv.ommlXml ? createOmmlParagraphChild(conv.ommlXml) : null;
      if (child) {
        ctx.ommlConvertedCount++;
        children.push(child as unknown as ParagraphChild);
      } else {
        ctx.ommlFallbackCount++;
        if (conv.error) ctx.warnings.push(`行内公式回退为文本 (${latex.slice(0, 30)}): ${conv.error}`);
        children.push(
          new TextRun({
            text: conv.fallbackText,
            italics: true,
            font: buildFontRunConfig('SimSun'),
            size: options.size,
          })
        );
      }
      continue;
    }

    // Recurse for unexpected inline wrappers.
    if (Array.isArray(node.content)) {
      children.push(...convertInlineChildren(node.content, ctx, options));
    }
  }

  return children;
}

function buildAcademicTable(node: TipTapNode, ctx: ExportContext): Table {
  const rawRows = (node.content ?? []).filter((n) => n.type === 'tableRow');
  const rowCount = rawRows.length;

  const borderLine = {
    style: BorderStyle.SINGLE,
    size: 6,
    color: '333333',
  };
  const thinLine = {
    style: BorderStyle.SINGLE,
    size: 4,
    color: '999999',
  };
  const noneBorder = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };

  const tableRows = rawRows.map((row, rowIdx) => {
    const rawCells = (row.content ?? []).filter(
      (n) => n.type === 'tableCell' || n.type === 'tableHeader'
    );
    const isHeader = rowIdx === 0 || rawCells.some((c) => c.type === 'tableHeader');
    const isLast = rowIdx === rowCount - 1;

    const cells = rawCells.map((cell) => {
      const cellParagraphs: Paragraph[] = [];
      for (const child of cell.content ?? []) {
        if (child.type === 'paragraph') {
          cellParagraphs.push(
            new Paragraph({
              alignment: isHeader ? AlignmentType.CENTER : mapAlignment(child.attrs?.textAlign),
              spacing: { before: 40, after: 40, line: 280 },
              children: convertInlineChildren(child.content, ctx, {
                eastAsia: isHeader ? 'SimHei' : 'SimSun',
                size: 21, // 10.5pt 五号 for table content
                bold: isHeader,
              }),
            })
          );
        } else {
          cellParagraphs.push(
            ...convertBlockNode(child, ctx, { insideTable: true, listPrefix: undefined })
              .filter((b): b is Paragraph => b instanceof Paragraph)
          );
        }
      }
      if (cellParagraphs.length === 0) {
        cellParagraphs.push(new Paragraph({ children: [] }));
      }
      const colSpan = Number(cell.attrs?.colspan ?? 1);
      const rowSpan = Number(cell.attrs?.rowspan ?? 1);

      return new TableCell({
        ...(colSpan > 1 ? { columnSpan: colSpan } : {}),
        ...(rowSpan > 1 ? { rowSpan: rowSpan } : {}),
        borders: {
          top: rowIdx === 0 ? borderLine : isHeader ? noneBorder : noneBorder,
          bottom: isHeader ? thinLine : isLast ? borderLine : noneBorder,
          left: noneBorder,
          right: noneBorder,
        },
        margins: { top: 80, bottom: 80, left: 100, right: 100 },
        children: cellParagraphs,
      });
    });

    return new TableRow({
      tableHeader: isHeader,
      children: cells,
    });
  });

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: tableRows,
  });
}

function convertBlockNode(
  node: TipTapNode,
  ctx: ExportContext,
  options?: { insideTable?: boolean; listPrefix?: string; listDepth?: number }
): Array<Paragraph | Table> {
  if (node.type === 'heading') {
    const level = Math.min(4, Math.max(1, Number(node.attrs?.level ?? 1)));
    const size = mapHeadingSizeHalfPt(level);
    return [
      new Paragraph({
        heading: mapHeadingLevel(level),
        alignment: node.attrs?.textAlign
          ? mapAlignment(node.attrs.textAlign)
          : level === 1
            ? AlignmentType.CENTER
            : AlignmentType.LEFT,
        keepNext: true,
        spacing: {
          before: level === 1 ? 160 : 240,
          after: level === 1 ? 200 : 120,
          line: BODY_LINE_SPACING,
        },
        children: convertInlineChildren(node.content, ctx, {
          eastAsia: 'SimHei',
          size,
          bold: true,
        }),
      }),
    ];
  }

  if (node.type === 'paragraph') {
    const explicitNoIndent =
      node.attrs?.indent === false || node.attrs?.firstLineIndent === false;
    const shouldIndent =
      !options?.insideTable &&
      !options?.listPrefix &&
      !explicitNoIndent &&
      node.attrs?.textAlign !== 'center';

    const prefixRuns: ParagraphChild[] = options?.listPrefix
      ? [
          new TextRun({
            text: options.listPrefix,
            font: buildFontRunConfig('SimSun'),
            size: BODY_FONT_SIZE_HALF_PT,
          }),
        ]
      : [];

    const indentLeft = options?.listPrefix ? 420 * ((options.listDepth ?? 0) + 1) : undefined;

    return [
      new Paragraph({
        alignment: node.attrs?.textAlign
          ? mapAlignment(node.attrs.textAlign)
          : options?.insideTable
            ? AlignmentType.LEFT
            : AlignmentType.JUSTIFIED,
        spacing: {
          before: 0,
          after: options?.insideTable ? 40 : 60,
          line: BODY_LINE_SPACING,
        },
        ...(shouldIndent
          ? { indent: { firstLine: FIRST_LINE_INDENT_TWIPS } }
          : indentLeft
            ? { indent: { left: indentLeft, hanging: 240 } }
            : {}),
        children: [
          ...prefixRuns,
          ...convertInlineChildren(node.content, ctx, {
            eastAsia: 'SimSun',
            size: BODY_FONT_SIZE_HALF_PT,
          }),
        ],
      }),
    ];
  }

  if (node.type === 'mathBlock' || node.type === 'blockMath' || node.type === 'math_block') {
    const latex = typeof node.attrs?.latex === 'string' ? node.attrs.latex : '';
    const eqNum = node.attrs?.equationNumber ? String(node.attrs.equationNumber).trim() : '';
    ctx.formulaCount++;
    const conv = latexToOmml(latex, true);
    const child = conv.ok && conv.ommlXml ? createOmmlParagraphChild(conv.ommlXml) : null;
    const eqSuffix = eqNum
      ? [
          new TextRun({
            text: `    (${eqNum})`,
            font: buildFontRunConfig('Times New Roman'),
            size: BODY_FONT_SIZE_HALF_PT,
          }),
        ]
      : [];
    if (child) {
      ctx.ommlConvertedCount++;
      return [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 120, after: 120, line: BODY_LINE_SPACING },
          children: [child as unknown as ParagraphChild, ...eqSuffix],
        }),
      ];
    }
    ctx.ommlFallbackCount++;
    if (conv.error) ctx.warnings.push(`块级公式回退为文本 (${latex.slice(0, 30)}): ${conv.error}`);
    return [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: 120, after: 120, line: BODY_LINE_SPACING },
        children: [
          new TextRun({
            text: conv.fallbackText,
            italics: true,
            font: buildFontRunConfig('SimSun'),
            size: BODY_FONT_SIZE_HALF_PT,
          }),
          ...eqSuffix,
        ],
      }),
    ];
  }

  if (node.type === 'table') {
    return [buildAcademicTable(node, ctx)];
  }

  if (node.type === 'bulletList' || node.type === 'orderedList') {
    const depth = options?.listDepth ?? 0;
    const isOrdered = node.type === 'orderedList';
    const out: Array<Paragraph | Table> = [];
    const items = (node.content ?? []).filter((n) => n.type === 'listItem');
    items.forEach((li, idx) => {
      const prefix = isOrdered ? `${idx + 1}. ` : '• ';
      const children = li.content ?? [];
      children.forEach((child, cIdx) => {
        if (child.type === 'bulletList' || child.type === 'orderedList') {
          out.push(...convertBlockNode(child, ctx, { listDepth: depth + 1 }));
        } else {
          out.push(
            ...convertBlockNode(child, ctx, {
              listDepth: depth,
              ...(cIdx === 0 ? { listPrefix: prefix } : {}),
            })
          );
        }
      });
    });
    return out;
  }

  if (node.type === 'blockquote') {
    const out: Array<Paragraph | Table> = [];
    for (const child of node.content ?? []) {
      out.push(...convertBlockNode(child, ctx, { insideTable: false }));
    }
    return out;
  }

  if (Array.isArray(node.content)) {
    const out: Array<Paragraph | Table> = [];
    for (const child of node.content) {
      out.push(...convertBlockNode(child, ctx, options));
    }
    return out;
  }

  return [];
}

function sanitizeFileBase(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return cleaned || 'paper';
}

export async function exportDocxFile(
  store: ProjectStore,
  zotero: ZoteroEngine,
  args: DocxExportArgs
): Promise<DocxExportResult> {
  const project = store.getProject(args.projectId);
  if (!project) {
    throw new Error(`未找到论文项目：${args.projectId}`);
  }
  const docState = store.loadDocument(args.projectId);
  const citationStyle: CitationStyle = args.citationStyle ?? project.citationStyle ?? 'sequential';
  const includeBib = args.includeBibliography !== false;

  // Gather citations in exact document appearance order.
  const citationNodes = extractCitationNodes(docState.content);
  const itemKeysInOrder: string[] = [];
  const pageLabelsByKey: Record<string, string> = {};
  for (const cn of citationNodes) {
    if (!itemKeysInOrder.includes(cn.itemKey)) {
      itemKeysInOrder.push(cn.itemKey);
    }
    if (cn.pageLabel && !pageLabelsByKey[cn.itemKey]) {
      pageLabelsByKey[cn.itemKey] = cn.pageLabel;
    }
  }

  const citedItems = zotero.getItemsByKeys(itemKeysInOrder);
  const itemByKey = new Map(citedItems.map((i) => [i.key, i]));
  const bib = orderAndFormatBibliography(citedItems, citationStyle, pageLabelsByKey);

  const inlineLabelByItemKey = new Map<string, string>();
  const seqIndexByItemKey = new Map<string, number>();
  for (const entry of bib.entries) {
    inlineLabelByItemKey.set(entry.itemKey, entry.inlineLabel);
    seqIndexByItemKey.set(entry.itemKey, entry.index);
  }

  const ctx: ExportContext = {
    citationStyle,
    inlineLabelByItemKey,
    itemByKey,
    seqIndexByItemKey,
    formulaCount: 0,
    ommlConvertedCount: 0,
    ommlFallbackCount: 0,
    citationCount: 0,
    warnings: [],
  };

  const bodyChildren: Array<Paragraph | Table> = [];
  for (const node of docState.content.content ?? []) {
    bodyChildren.push(...convertBlockNode(node, ctx));
  }

  if (includeBib && bib.entries.length > 0) {
    bodyChildren.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        alignment: AlignmentType.LEFT,
        keepNext: true,
        spacing: { before: 360, after: 160, line: BODY_LINE_SPACING },
        children: [
          new TextRun({
            text: '参考文献',
            bold: true,
            font: buildFontRunConfig('SimHei'),
            size: 28,
          }),
        ],
      })
    );
    for (const entry of bib.entries) {
      bodyChildren.push(
        new Paragraph({
          alignment: AlignmentType.JUSTIFIED,
          spacing: { before: 20, after: 40, line: 300 },
          indent: { left: 420, hanging: 420 },
          children: [
            new TextRun({
              text: entry.text,
              font: buildFontRunConfig('SimSun'),
              size: 21, // 10.5pt 五号 GB/T 7714 bibliography
            }),
          ],
        })
      );
    }
  }

  const missingKeys = itemKeysInOrder.filter((k) => !itemByKey.has(k));
  if (missingKeys.length > 0) {
    ctx.warnings.push(`部分正文引文在本地 Zotero 索引中未找到元数据：${missingKeys.join(', ')}`);
  }

  const docxDoc = new Document({
    styles: {
      default: {
        document: {
          run: {
            font: buildFontRunConfig('SimSun'),
            size: BODY_FONT_SIZE_HALF_PT,
          },
          paragraph: {
            spacing: { line: BODY_LINE_SPACING },
          },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            size: {
              width: A4_WIDTH_TWIPS,
              height: A4_HEIGHT_TWIPS,
            },
            margin: {
              top: MARGIN_TOP_BOTTOM_TWIPS,
              bottom: MARGIN_TOP_BOTTOM_TWIPS,
              left: MARGIN_LEFT_RIGHT_TWIPS,
              right: MARGIN_LEFT_RIGHT_TWIPS,
            },
          },
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [
                  new TextRun({
                    children: [PageNumber.CURRENT],
                    font: buildFontRunConfig('Times New Roman'),
                    size: 18,
                  }),
                ],
              }),
            ],
          }),
        },
        children: bodyChildren,
      },
    ],
  });

  const buffer = Buffer.from(await Packer.toBuffer(docxDoc));
  const targetPath = args.outputPath?.trim()
    ? path.resolve(args.outputPath.trim())
    : path.join(
        store.projectExportsDir(args.projectId),
        `${sanitizeFileBase(project.name)}_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.docx`
      );

  const finalPath = targetPath.toLowerCase().endsWith('.docx') ? targetPath : `${targetPath}.docx`;
  writeBufferAtomic(finalPath, buffer);

  return {
    filePath: finalPath,
    byteSize: buffer.length,
    formulaCount: ctx.formulaCount,
    ommlConvertedCount: ctx.ommlConvertedCount,
    ommlFallbackCount: ctx.ommlFallbackCount,
    citationCount: ctx.citationCount,
    warnings: ctx.warnings,
  };
}
