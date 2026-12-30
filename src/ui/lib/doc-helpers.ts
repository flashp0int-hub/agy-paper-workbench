import type {
  CitationNodeAttrs,
  CitationStyle,
  DocumentJson,
  OutlineItem,
  TipTapNode,
  ZoteroItemRecord,
} from '../../shared/types';
import { orderAndFormatBibliography, type FormattedBibliographyEntry } from '../../shared/gbt7714';

/** Strip internal `[E1]` / `[E1, E2]` evidence tags from displayed or inserted prose. */
export function stripEvidenceTags(text: string): string {
  return text
    .replace(/\s*\[E\d+(?:\s*[,，、;；]\s*E\d+)*\]/gi, '')
    .replace(/\s+([，。；：、！？,.!?;:])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** Extract plain text from TipTap JSON document. */
export function extractPlainText(node: TipTapNode | undefined | null): string {
  if (!node) return '';
  if (typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.content)) return '';
  return node.content
    .map((child) => {
      const inner = extractPlainText(child);
      if (
        child.type === 'paragraph' ||
        child.type === 'heading' ||
        child.type === 'listItem' ||
        child.type === 'tableRow'
      ) {
        return `${inner}\n`;
      }
      return inner;
    })
    .join('');
}

/** Count Chinese chars + English/numeric word tokens. */
export function countAcademicWords(text: string): number {
  const cjk = text.match(/[\u3400-\u9fff\uf900-\ufaff]/g)?.length ?? 0;
  const nonCjk = text.replace(/[\u3400-\u9fff\uf900-\ufaff]/g, ' ');
  const latinWords = nonCjk.match(/[A-Za-z0-9]+(?:['.-][A-Za-z0-9]+)*/g)?.length ?? 0;
  return cjk + latinWords;
}

/** Extract live H1–H4 outline with per-section character counts & approximate doc positions. */
export function extractOutline(doc: DocumentJson | undefined | null): OutlineItem[] {
  if (!doc || !Array.isArray(doc.content)) return [];
  const items: Array<OutlineItem & { index: number }> = [];
  let charCursor = 0;

  doc.content.forEach((node, idx) => {
    const nodeText = extractPlainText(node).replace(/\s+/g, ' ').trim();
    if (node.type === 'heading') {
      const rawLevel = Number(node.attrs?.level ?? 2);
      const level = Math.min(4, Math.max(1, rawLevel)) as 1 | 2 | 3 | 4;
      items.push({
        id: `h-${idx}-${nodeText.slice(0, 12)}`,
        level,
        text: nodeText || '（无标题）',
        charCount: 0,
        position: idx,
        index: idx,
      });
    }
    charCursor += countAcademicWords(nodeText);
  });

  // Compute section char count between heading i and next heading of <= level
  for (let i = 0; i < items.length; i++) {
    const current = items[i]!;
    let endIdx = doc.content.length;
    for (let j = i + 1; j < items.length; j++) {
      if (items[j]!.level <= current.level) {
        endIdx = items[j]!.index;
        break;
      }
    }
    let sectionChars = 0;
    for (let k = current.index + 1; k < endIdx; k++) {
      sectionChars += countAcademicWords(extractPlainText(doc.content[k]));
    }
    current.charCount = sectionChars;
  }

  void charCursor;
  return items.map(({ index: _index, ...rest }) => rest);
}

/** Walk TipTap JSON in document order and return all citation node attrs. */
export function collectCitationsInOrder(doc: DocumentJson | undefined | null): CitationNodeAttrs[] {
  const result: CitationNodeAttrs[] = [];
  function walk(node: TipTapNode | undefined | null) {
    if (!node) return;
    if (node.type === 'citation' && node.attrs && typeof node.attrs.itemKey === 'string') {
      result.push(node.attrs as unknown as CitationNodeAttrs);
    }
    if (Array.isArray(node.content)) {
      node.content.forEach(walk);
    }
  }
  walk(doc);
  return result;
}

/** Compute live GB/T 7714-2015 bibliography and inline labels for every cited item. */
export function buildLiveBibliography(
  doc: DocumentJson | undefined | null,
  itemsByKey: Record<string, ZoteroItemRecord>,
  style: CitationStyle
): {
  entries: FormattedBibliographyEntry[];
  inlineLabels: Record<string, string>;
  citedItemKeys: string[];
} {
  const citations = collectCitationsInOrder(doc);
  const citedItemKeys: string[] = [];
  const itemsInOrder: ZoteroItemRecord[] = [];
  const seen = new Set<string>();

  for (const cite of citations) {
    if (!cite.itemKey) continue;
    if (!seen.has(cite.itemKey)) {
      seen.add(cite.itemKey);
      citedItemKeys.push(cite.itemKey);
      const record = itemsByKey[cite.itemKey];
      if (record) {
        itemsInOrder.push(record);
      } else {
        // Fallback placeholder so unindexed/missing keys still render consistently
        itemsInOrder.push({
          key: cite.itemKey,
          itemType: 'journalArticle',
          title: `未知文献（${cite.itemKey}）`,
          authors: [],
          collectionKeys: [],
          attachments: [],
          indexedChunkCount: 0,
          hasNotes: false,
          hasAnnotations: false,
        });
      }
    }
  }

  const { entries, inlineLabels } = orderAndFormatBibliography(itemsInOrder, style);
  return { entries, inlineLabels, citedItemKeys };
}
