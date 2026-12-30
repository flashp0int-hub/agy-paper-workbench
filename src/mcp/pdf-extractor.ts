/**
 * Pure-JS PDF text extractor using `pdfjs-dist` with local CJK CMap support
 * (`dist/pdf-cmaps/`) plus local `.docx`/`.txt`/`.md` extraction for Style DNA.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import mammoth from 'mammoth';
import type { ZoteroEvidenceChunk } from '../shared/types';

export interface PdfPageText {
  pageNumber: number;
  text: string;
}

export interface PdfChunkOptions {
  minChars?: number;
  targetChars?: number;
  overlapChars?: number;
}

const DEFAULT_MIN_CHARS = 250;
const DEFAULT_TARGET_CHARS = 420;
const DEFAULT_OVERLAP_CHARS = 65;

interface PdfTextItemLike {
  str?: string;
  transform?: number[];
  hasEOL?: boolean;
}

function normalizePageText(items: PdfTextItemLike[]): string {
  const lines: string[] = [];
  let current = '';
  let lastY: number | null = null;

  for (const item of items) {
    const str = typeof item.str === 'string' ? item.str : '';
    if (!str) {
      if (item.hasEOL && current.trim()) {
        lines.push(current.trim());
        current = '';
        lastY = null;
      }
      continue;
    }

    const y = Array.isArray(item.transform) && typeof item.transform[5] === 'number'
      ? item.transform[5]
      : null;

    if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
      if (current.trim()) {
        lines.push(current.trim());
      }
      current = str;
    } else {
      // Join CJK chars without artificial spaces; preserve space between ASCII tokens.
      if (
        current &&
        /[A-Za-z0-9]$/.test(current) &&
        /^[A-Za-z0-9]/.test(str)
      ) {
        current += ' ' + str;
      } else {
        current += str;
      }
    }

    if (item.hasEOL) {
      if (current.trim()) lines.push(current.trim());
      current = '';
      lastY = null;
    } else {
      lastY = y;
    }
  }

  if (current.trim()) lines.push(current.trim());

  // Reflow lines into paragraphs: preserve blank gaps or lines ending in sentence punctuation.
  const result: string[] = [];
  let para = '';
  for (const line of lines) {
    if (!para) {
      para = line;
      continue;
    }
    const prevEndsSentence = /[。！？.!?;；:：]$/.test(para);
    if (prevEndsSentence && para.length >= 40) {
      result.push(para);
      para = line;
    } else if (/[A-Za-z0-9]$/.test(para) && /^[A-Za-z0-9]/.test(line)) {
      para += ' ' + line;
    } else {
      para += line;
    }
  }
  if (para) result.push(para);
  return result.join('\n').replace(/[ \t]+/g, ' ').trim();
}

export function chunkPageText(
  pageNumber: number,
  pageText: string,
  itemKey: string,
  attachmentKey: string,
  options?: PdfChunkOptions
): ZoteroEvidenceChunk[] {
  const cleaned = pageText.trim();
  if (!cleaned) return [];

  const minChars = options?.minChars ?? DEFAULT_MIN_CHARS;
  const targetChars = options?.targetChars ?? DEFAULT_TARGET_CHARS;
  const overlapChars = options?.overlapChars ?? DEFAULT_OVERLAP_CHARS;

  if (cleaned.length <= targetChars) {
    return [
      {
        chunkId: `${itemKey}_${attachmentKey}_p${pageNumber}_c0`,
        itemKey,
        attachmentKey,
        sourceType: 'pdf',
        pageNumber,
        pageLabel: `p.${pageNumber}`,
        charOffset: 0,
        text: cleaned,
      },
    ];
  }

  const chunks: ZoteroEvidenceChunk[] = [];
  let offset = 0;
  let idx = 0;

  while (offset < cleaned.length) {
    let end = Math.min(cleaned.length, offset + targetChars);

    // Prefer snapping chunk end to sentence or newline boundary in [minChars, targetChars].
    if (end < cleaned.length) {
      const searchStart = Math.min(cleaned.length, offset + minChars);
      let snap = -1;
      for (let i = end; i >= searchStart; i--) {
        const ch = cleaned[i - 1]!;
        if (ch === '。' || ch === '！' || ch === '？' || ch === '\n' || ch === '；' || ch === '.') {
          snap = i;
          break;
        }
      }
      if (snap !== -1) {
        end = snap;
      }
    }

    const slice = cleaned.slice(offset, end).trim();
    if (slice.length > 0) {
      chunks.push({
        chunkId: `${itemKey}_${attachmentKey}_p${pageNumber}_c${idx}`,
        itemKey,
        attachmentKey,
        sourceType: 'pdf',
        pageNumber,
        pageLabel: `p.${pageNumber}`,
        charOffset: offset,
        text: slice,
      });
      idx++;
    }

    if (end >= cleaned.length) break;
    const nextOffset = Math.max(offset + 1, end - overlapChars);
    offset = nextOffset;
  }

  return chunks;
}

function resolveCmapsDir(pluginRoot?: string, explicitDir?: string): string | undefined {
  const candidates = [
    explicitDir,
    pluginRoot ? path.join(pluginRoot, 'dist', 'pdf-cmaps') : undefined,
    pluginRoot ? path.join(pluginRoot, 'node_modules', 'pdfjs-dist', 'cmaps') : undefined,
    path.resolve(process.cwd(), 'dist', 'pdf-cmaps'),
    path.resolve(process.cwd(), 'node_modules', 'pdfjs-dist', 'cmaps'),
  ].filter((p): p is string => Boolean(p));

  for (const dir of candidates) {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
      return dir;
    }
  }
  return undefined;
}

function resolveStandardFontsDir(pluginRoot?: string): string | undefined {
  const candidates = [
    pluginRoot ? path.join(pluginRoot, 'node_modules', 'pdfjs-dist', 'standard_fonts') : undefined,
    path.resolve(process.cwd(), 'node_modules', 'pdfjs-dist', 'standard_fonts'),
  ].filter((p): p is string => Boolean(p));

  for (const dir of candidates) {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
      return dir;
    }
  }
  return undefined;
}

export async function extractPdfPages(
  filePath: string,
  options?: { pluginRoot?: string; cmapsDir?: string; maxPages?: number }
): Promise<PdfPageText[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const raw = fs.readFileSync(filePath);
  const data = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);

  const cmapsDir = resolveCmapsDir(options?.pluginRoot, options?.cmapsDir);
  const stdFontsDir = resolveStandardFontsDir(options?.pluginRoot);

  // pdfjs-dist Node loader expects a trailing slash URL or directory path for CMap loading.
  const cMapUrl = cmapsDir ? `${pathToFileURL(cmapsDir).href.replace(/\/?$/, '/')}` : undefined;
  const standardFontDataUrl = stdFontsDir
    ? `${pathToFileURL(stdFontsDir).href.replace(/\/?$/, '/')}`
    : undefined;

  const loadingTask = pdfjs.getDocument({
    data,
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
    ...(cMapUrl ? { cMapUrl, cMapPacked: true } : {}),
    ...(standardFontDataUrl ? { standardFontDataUrl } : {}),
  });

  const doc = await loadingTask.promise;
  try {
    const pageLimit = options?.maxPages ? Math.min(doc.numPages, options.maxPages) : doc.numPages;
    const pages: PdfPageText[] = [];
    for (let pageNum = 1; pageNum <= pageLimit; pageNum++) {
      const page = await doc.getPage(pageNum);
      try {
        const content = await page.getTextContent();
        const text = normalizePageText(content.items as PdfTextItemLike[]);
        if (text) {
          pages.push({ pageNumber: pageNum, text });
        }
      } finally {
        page.cleanup();
      }
    }
    return pages;
  } finally {
    await doc.destroy();
  }
}

export async function extractPdfChunks(
  filePath: string,
  itemKey: string,
  attachmentKey: string,
  options?: { pluginRoot?: string; cmapsDir?: string; maxPages?: number } & PdfChunkOptions
): Promise<ZoteroEvidenceChunk[]> {
  const pages = await extractPdfPages(filePath, options);
  const chunks: ZoteroEvidenceChunk[] = [];
  for (const page of pages) {
    chunks.push(...chunkPageText(page.pageNumber, page.text, itemKey, attachmentKey, options));
  }
  return chunks;
}

/** Extract clean plain text from `.pdf`, `.docx`, `.txt`, or `.md` for Style DNA ingestion. */
export async function extractTextFromLocalFile(
  filePath: string,
  options?: { pluginRoot?: string; cmapsDir?: string }
): Promise<string> {
  const ext = path.extname(filePath).toLowerCase();
  if (!fs.existsSync(filePath)) {
    throw new Error(`文件不存在：${filePath}`);
  }
  if (ext === '.pdf') {
    const pages = await extractPdfPages(filePath, { ...options, maxPages: 80 });
    return pages.map((p) => p.text).join('\n\n').trim();
  }
  if (ext === '.docx') {
    const res = await mammoth.extractRawText({ path: filePath });
    return res.value.trim();
  }
  if (ext === '.txt' || ext === '.md') {
    return fs.readFileSync(filePath, 'utf8').trim();
  }
  throw new Error(`不支持的范文格式：${ext || '未知'}（仅支持 .pdf、.docx、.txt、.md）`);
}
