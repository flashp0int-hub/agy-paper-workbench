/**
 * Pure GB/T 7714-2015 formatter supporting sequential (`[1]`, `[2-4]`)
 * and author-year (`(张三, 2024)`, `(Smith et al., 2023)`) citation styles,
 * with mixed Chinese/English bibliography formatting.
 */

import type {
  CitationStyle,
  ZoteroCreator,
  ZoteroItemRecord,
  ZoteroItemType,
} from './types';

const CJK_REGEX = /[\u3400-\u9fff\uf900-\ufaff]/;

export function hasCjk(text: string): boolean {
  return CJK_REGEX.test(text);
}

/** Determine whether an item is predominantly Chinese for `等` vs `et al.`. */
export function isChineseItem(item: Pick<ZoteroItemRecord, 'title' | 'language' | 'authors'>): boolean {
  const lang = (item.language ?? '').toLowerCase();
  if (lang.startsWith('zh') || lang.includes('chi') || lang.includes('中文')) return true;
  if (lang.startsWith('en') || lang.includes('eng')) return false;
  if (hasCjk(item.title)) return true;
  return item.authors.some((a) => hasCjk(`${a.lastName ?? ''}${a.firstName ?? ''}${a.name ?? ''}`));
}

export function getDocTypeCode(itemType: ZoteroItemType): string {
  switch (itemType) {
    case 'journalArticle':
      return '[J]';
    case 'book':
    case 'bookSection':
      return '[M]';
    case 'conferencePaper':
      return '[C]';
    case 'thesis':
      return '[D]';
    case 'report':
      return '[R]';
    case 'webpage':
    case 'preprint':
      return '[EB/OL]';
    default:
      return '[Z]';
  }
}

function getEnglishInitials(firstName: string): string {
  return firstName
    .trim()
    .split(/[\s.\-]+/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase())
    .join(' ');
}

function getAuthorDisplayName(creator: ZoteroCreator): string {
  const single = (creator.name ?? '').trim();
  if (single) return single;
  const last = (creator.lastName ?? '').trim();
  const first = (creator.firstName ?? '').trim();
  if (hasCjk(`${last}${first}`)) {
    return `${last}${first}`.trim();
  }
  return [last, first].filter(Boolean).join(' ');
}

function getAuthorSurname(creator: ZoteroCreator): string {
  const last = (creator.lastName ?? '').trim();
  if (last) {
    if (hasCjk(last)) {
      const first = (creator.firstName ?? '').trim();
      return `${last}${first}`.trim();
    }
    return last;
  }
  const single = (creator.name ?? '').trim();
  if (!single) return '';
  if (hasCjk(single)) return single;
  const parts = single.split(/\s+/).filter(Boolean);
  return parts[parts.length - 1] ?? single;
}

function formatBibliographyAuthor(creator: ZoteroCreator, chinese: boolean): string {
  const single = (creator.name ?? '').trim();
  const last = (creator.lastName ?? '').trim();
  const first = (creator.firstName ?? '').trim();

  if (single && !last && !first) {
    if (hasCjk(single) || chinese) return single;
    const parts = single.split(/\s+/).filter(Boolean);
    if (parts.length === 1) return single.toUpperCase();
    const surname = parts[parts.length - 1]!.toUpperCase();
    const initials = parts
      .slice(0, -1)
      .map((p) => p[0]!.toUpperCase())
      .join(' ');
    return `${surname} ${initials}`.trim();
  }

  if (hasCjk(`${last}${first}`)) {
    return `${last}${first}`.trim();
  }

  const surname = last.toUpperCase();
  const initials = first ? getEnglishInitials(first) : '';
  return [surname, initials].filter(Boolean).join(' ');
}

/** Only keep primary authors (fallback to editors/creators if no authors). */
function getPrimaryAuthors(item: Pick<ZoteroItemRecord, 'authors'>): ZoteroCreator[] {
  const explicit = item.authors.filter((a) => !a.creatorType || a.creatorType === 'author');
  if (explicit.length > 0) return explicit;
  const editors = item.authors.filter((a) => a.creatorType === 'editor');
  if (editors.length > 0) return editors;
  return item.authors;
}

/** Short label for UI citation cards / popovers (`张三等`, `Smith et al.`). */
export function formatAuthorsLabel(item: Pick<ZoteroItemRecord, 'authors' | 'title' | 'language'>): string {
  const authors = getPrimaryAuthors(item);
  if (authors.length === 0) return '佚名';
  const chinese = isChineseItem(item);
  if (authors.length === 1) return getAuthorSurname(authors[0]!);
  if (authors.length === 2) {
    return chinese
      ? `${getAuthorSurname(authors[0]!)}, ${getAuthorSurname(authors[1]!)}`
      : `${getAuthorSurname(authors[0]!)} & ${getAuthorSurname(authors[1]!)}`;
  }
  return chinese
    ? `${getAuthorSurname(authors[0]!)}等`
    : `${getAuthorSurname(authors[0]!)} et al.`;
}

/** GB/T 7714-2015 bibliography author list (up to 3, then `等` / `et al.`). */
export function formatBibliographyAuthorList(
  item: Pick<ZoteroItemRecord, 'authors' | 'title' | 'language'>
): string {
  const authors = getPrimaryAuthors(item);
  if (authors.length === 0) return '';
  const chinese = isChineseItem(item);
  const formatted = authors
    .slice(0, 3)
    .map((a) => formatBibliographyAuthor(a, chinese))
    .filter(Boolean);
  if (authors.length > 3) {
    formatted.push(chinese ? '等' : 'et al');
  }
  return formatted.join(', ');
}

/** Compress sorted positive integers into GB/T 7714 ranges: `[1,2,3,5]` -> `[1-3,5]`. */
export function compressSequenceNumbers(numbers: number[]): string {
  const unique = Array.from(new Set(numbers.filter((n) => Number.isInteger(n) && n > 0))).sort(
    (a, b) => a - b
  );
  if (unique.length === 0) return '';
  const ranges: string[] = [];
  let start = unique[0]!;
  let prev = unique[0]!;
  for (let i = 1; i < unique.length; i++) {
    const curr = unique[i]!;
    if (curr === prev + 1) {
      prev = curr;
      continue;
    }
    ranges.push(formatSingleRange(start, prev));
    start = curr;
    prev = curr;
  }
  ranges.push(formatSingleRange(start, prev));
  return `[${ranges.join(',')}]`;
}

function formatSingleRange(start: number, end: number): string {
  if (start === end) return `${start}`;
  if (end === start + 1) return `${start},${end}`;
  return `${start}-${end}`;
}

function normalizeYear(year?: string): string {
  if (!year) return 'n.d.';
  const match = year.match(/\b(1[0-9]{3}|20[0-9]{2}|2100)\b/);
  return match ? match[1]! : year.trim();
}

function normalizePageLabel(pageLabel?: string): string | undefined {
  if (!pageLabel) return undefined;
  const trimmed = pageLabel.trim();
  if (!trimmed) return undefined;
  if (/^(p|pp)\./i.test(trimmed)) return trimmed.replace(/\s+/g, '');
  if (/^第.+页$/.test(trimmed)) return trimmed;
  return `p.${trimmed}`;
}

export function formatInlineCitation(
  item: Pick<ZoteroItemRecord, 'authors' | 'title' | 'language' | 'year'>,
  style: CitationStyle,
  options?: { sequenceNumber?: number; pageLabel?: string; yearSuffix?: string }
): string {
  const page = normalizePageLabel(options?.pageLabel);
  if (style === 'sequential') {
    const num = options?.sequenceNumber ?? 1;
    return page ? `[${num}](${page})` : `[${num}]`;
  }
  const authorPart = formatAuthorsLabel(item);
  const yearPart = `${normalizeYear(item.year)}${options?.yearSuffix ?? ''}`;
  return page ? `(${authorPart}, ${yearPart}, ${page})` : `(${authorPart}, ${yearPart})`;
}

/** Format a group of citations appearing together at the same point in prose. */
export function formatCitationGroup(
  items: Array<{
    item: Pick<ZoteroItemRecord, 'authors' | 'title' | 'language' | 'year'>;
    sequenceNumber?: number;
    pageLabel?: string;
    yearSuffix?: string;
  }>,
  style: CitationStyle
): string {
  if (items.length === 0) return '';
  if (style === 'sequential') {
    const hasAnyPage = items.some((entry) => Boolean(normalizePageLabel(entry.pageLabel)));
    if (!hasAnyPage) {
      return compressSequenceNumbers(items.map((entry, idx) => entry.sequenceNumber ?? idx + 1));
    }
    return items
      .map((entry, idx) =>
        formatInlineCitation(entry.item, 'sequential', {
          sequenceNumber: entry.sequenceNumber ?? idx + 1,
          pageLabel: entry.pageLabel,
        })
      )
      .join('');
  }
  const parts = items.map((entry) => {
    const author = formatAuthorsLabel(entry.item);
    const year = `${normalizeYear(entry.item.year)}${entry.yearSuffix ?? ''}`;
    const page = normalizePageLabel(entry.pageLabel);
    return page ? `${author}, ${year}, ${page}` : `${author}, ${year}`;
  });
  return `(${parts.join('; ')})`;
}

function ensurePeriod(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  if (/[.!?。！？]$/.test(trimmed)) return trimmed;
  return `${trimmed}.`;
}

function formatVolumeIssuePages(item: ZoteroItemRecord): string {
  const vol = item.volume?.trim() ?? '';
  const issue = item.issue?.trim() ?? '';
  const pages = item.pages?.trim() ?? '';
  let vip = '';
  if (vol && issue) vip = `${vol}(${issue})`;
  else if (vol) vip = vol;
  else if (issue) vip = `(${issue})`;
  if (vip && pages) return `${vip}: ${pages}`;
  if (vip) return vip;
  if (pages) return pages;
  return '';
}

/** Format a single GB/T 7714-2015 bibliography entry (without leading `[1] ` marker). */
export function formatBibliographyEntry(
  item: ZoteroItemRecord,
  options?: { yearSuffix?: string }
): string {
  const chinese = isChineseItem(item);
  const authorStr = formatBibliographyAuthorList(item);
  const title = item.title.trim().replace(/\.+$/, '');
  const code = getDocTypeCode(item.itemType);
  const year = item.year ? `${normalizeYear(item.year)}${options?.yearSuffix ?? ''}` : '';

  const segments: string[] = [];
  if (authorStr) {
    segments.push(ensurePeriod(authorStr));
  }

  let head = `${title}${code}`;
  if (item.translators && item.translators.length > 0) {
    const trans = item.translators
      .slice(0, 3)
      .map((t) => getAuthorDisplayName(t))
      .filter(Boolean)
      .join(', ');
    if (trans) {
      const suffix = item.translators.length > 3 ? (chinese ? ', 等译' : ', et al, trans') : chinese ? ', 译' : ', trans';
      head += `. ${trans}${suffix}`;
    }
  }

  switch (item.itemType) {
    case 'journalArticle': {
      segments.push(ensurePeriod(head));
      const journalParts: string[] = [];
      if (item.publication?.trim()) journalParts.push(item.publication.trim());
      if (year) journalParts.push(year);
      const vip = formatVolumeIssuePages(item);
      if (journalParts.length > 0 && vip) {
        segments.push(ensurePeriod(`${journalParts.join(', ')}, ${vip}`));
      } else if (journalParts.length > 0) {
        segments.push(ensurePeriod(journalParts.join(', ')));
      } else if (vip) {
        segments.push(ensurePeriod(vip));
      }
      break;
    }
    case 'book':
    case 'bookSection': {
      if (item.itemType === 'bookSection' && item.publication?.trim()) {
        segments.push(ensurePeriod(`${head}//${item.publication.trim()}`));
      } else {
        segments.push(ensurePeriod(head));
      }
      const pubPlace = item.place?.trim() ?? '';
      const publisher = item.publisher?.trim() ?? '';
      const placePub =
        pubPlace && publisher ? `${pubPlace}: ${publisher}` : publisher || pubPlace;
      const tailParts: string[] = [];
      if (placePub) tailParts.push(placePub);
      if (year) tailParts.push(year);
      let pubStr = tailParts.join(', ');
      if (item.pages?.trim()) {
        pubStr = pubStr ? `${pubStr}: ${item.pages.trim()}` : item.pages.trim();
      }
      if (pubStr) segments.push(ensurePeriod(pubStr));
      break;
    }
    case 'conferencePaper': {
      const conf = item.conferenceName?.trim() || item.publication?.trim() || '';
      segments.push(ensurePeriod(conf ? `${head}//${conf}` : head));
      const pubPlace = item.place?.trim() ?? '';
      const publisher = item.publisher?.trim() ?? '';
      const placePub =
        pubPlace && publisher ? `${pubPlace}: ${publisher}` : publisher || pubPlace;
      const parts: string[] = [];
      if (placePub) parts.push(placePub);
      if (year) parts.push(year);
      let confTail = parts.join(', ');
      if (item.pages?.trim()) {
        confTail = confTail ? `${confTail}: ${item.pages.trim()}` : item.pages.trim();
      }
      if (confTail) segments.push(ensurePeriod(confTail));
      break;
    }
    case 'thesis': {
      segments.push(ensurePeriod(head));
      const place = item.place?.trim() ?? '';
      const uni = item.publisher?.trim() || item.publication?.trim() || '';
      const placeUni = place && uni ? `${place}: ${uni}` : uni || place;
      const parts = [placeUni, year].filter(Boolean);
      if (parts.length > 0) segments.push(ensurePeriod(parts.join(', ')));
      break;
    }
    case 'report': {
      segments.push(ensurePeriod(head));
      const place = item.place?.trim() ?? '';
      const org = item.publisher?.trim() || item.publication?.trim() || '';
      const placeOrg = place && org ? `${place}: ${org}` : org || place;
      const parts = [placeOrg, year].filter(Boolean);
      if (parts.length > 0) segments.push(ensurePeriod(parts.join(', ')));
      break;
    }
    case 'webpage':
    case 'preprint': {
      const dateStr = year ? `(${year})` : '';
      const accessStr = item.accessDate?.trim() ? `[${item.accessDate.trim()}]` : '';
      const dateAccess = `${dateStr}${accessStr}`.trim();
      segments.push(ensurePeriod(head));
      if (dateAccess) segments.push(ensurePeriod(dateAccess));
      if (item.url?.trim()) segments.push(ensurePeriod(item.url.trim()));
      break;
    }
    default: {
      segments.push(ensurePeriod(head));
      const extra = [item.publication?.trim(), item.publisher?.trim(), year].filter(Boolean);
      if (extra.length > 0) segments.push(ensurePeriod(extra.join(', ')));
      break;
    }
  }

  if (item.doi?.trim() && item.itemType !== 'webpage' && item.itemType !== 'preprint') {
    const cleanDoi = item.doi.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, '');
    segments.push(`DOI:${cleanDoi}.`);
  }

  return segments.join(' ').replace(/\s+/g, ' ').trim();
}

export interface FormattedBibliographyEntry {
  itemKey: string;
  index: number;
  marker: string;
  inlineLabel: string;
  text: string;
  yearSuffix?: string;
}

const zhCollator = new Intl.Collator('zh-Hans-CN', { sensitivity: 'base', numeric: true });
const enCollator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

function getSortKeyAuthor(item: ZoteroItemRecord): string {
  const authors = getPrimaryAuthors(item);
  if (authors.length === 0) return item.title;
  return getAuthorSurname(authors[0]!);
}

function compareAuthorYear(a: ZoteroItemRecord, b: ZoteroItemRecord): number {
  const aZh = isChineseItem(a);
  const bZh = isChineseItem(b);
  // In GB/T 7714-2015 author-year mixed lists, Chinese entries precede Western entries.
  if (aZh !== bZh) return aZh ? -1 : 1;
  const collator = aZh ? zhCollator : enCollator;
  const authorCmp = collator.compare(getSortKeyAuthor(a), getSortKeyAuthor(b));
  if (authorCmp !== 0) return authorCmp;
  const yearCmp = normalizeYear(a.year).localeCompare(normalizeYear(b.year));
  if (yearCmp !== 0) return yearCmp;
  return collator.compare(a.title, b.title);
}

/**
 * Given ordered cited items (in order of first appearance in the paper),
 * deduplicates them, formats bibliography entries, and returns inline labels.
 */
export function orderAndFormatBibliography(
  itemsInAppearanceOrder: ZoteroItemRecord[],
  style: CitationStyle,
  pageLabels?: Record<string, string>
): {
  entries: FormattedBibliographyEntry[];
  inlineLabels: Record<string, string>;
} {
  const seen = new Set<string>();
  const unique: ZoteroItemRecord[] = [];
  for (const item of itemsInAppearanceOrder) {
    if (seen.has(item.key)) continue;
    seen.add(item.key);
    unique.push(item);
  }

  const ordered = style === 'author-year' ? [...unique].sort(compareAuthorYear) : unique;

  // Disambiguate identical (authorsLabel, year) pairs in author-year mode with a/b/c.
  const yearSuffixMap = new Map<string, string>();
  if (style === 'author-year') {
    const groups = new Map<string, ZoteroItemRecord[]>();
    for (const item of ordered) {
      const k = `${formatAuthorsLabel(item)}|${normalizeYear(item.year)}`;
      const list = groups.get(k) ?? [];
      list.push(item);
      groups.set(k, list);
    }
    for (const list of groups.values()) {
      if (list.length > 1) {
        list.forEach((item, idx) => {
          yearSuffixMap.set(item.key, String.fromCharCode(97 + idx));
        });
      }
    }
  }

  const inlineLabels: Record<string, string> = {};
  const entries: FormattedBibliographyEntry[] = ordered.map((item, idx) => {
    const seq = idx + 1;
    const yearSuffix = yearSuffixMap.get(item.key);
    const pageLabel = pageLabels?.[item.key];
    const inlineLabel = formatInlineCitation(item, style, {
      sequenceNumber: seq,
      pageLabel,
      yearSuffix,
    });
    inlineLabels[item.key] = inlineLabel;
    const body = formatBibliographyEntry(item, { yearSuffix });
    const marker = style === 'sequential' ? `[${seq}]` : '';
    return {
      itemKey: item.key,
      index: seq,
      marker,
      inlineLabel,
      text: marker ? `${marker} ${body}` : body,
      ...(yearSuffix ? { yearSuffix } : {}),
    };
  });

  return { entries, inlineLabels };
}
