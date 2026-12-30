/**
 * Cross-platform read-only WAL-safe Zotero SQLite snapshot reader + local
 * `node:sqlite` FTS5 (`trigram`) incremental index with strict item-key scoping.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  formatAuthorsLabel,
  orderAndFormatBibliography,
} from '../shared/gbt7714';
import type {
  BibliographyFormatArgs,
  BibliographyFormatResult,
  CitationResolveArgs,
  CitationResolveResult,
  CitationStyle,
  ZoteroAttachmentSummary,
  ZoteroChunkSourceType,
  ZoteroCollectionNode,
  ZoteroCreator,
  ZoteroEvidenceChunk,
  ZoteroItemRecord,
  ZoteroItemType,
  ZoteroStatus,
} from '../shared/types';
import { extractPdfChunks } from './pdf-extractor';

export interface DetectedZoteroDir {
  dataDir: string | null;
  source: 'override' | 'prefs' | 'default' | 'none';
  baseAttachmentPath: string | null;
  candidateDirs: string[];
}

function unescapeJsString(raw: string): string {
  // Handle JS double-quoted strings from prefs.js cleanly (including Windows \\\\ paths).
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw.replace(/\\\\/g, '\\').replace(/\\"/g, '"');
  }
}

function parseZoteroPrefsJs(prefsPath: string): {
  dataDir: string | null;
  baseAttachmentPath: string | null;
} {
  let dataDir: string | null = null;
  let baseAttachmentPath: string | null = null;
  try {
    const content = fs.readFileSync(prefsPath, 'utf8');
    const dataDirMatch = content.match(
      /user_pref\s*\(\s*["']extensions\.zotero\.dataDir["']\s*,\s*"((?:\\.|[^"\\])*)"\s*\)/
    );
    if (dataDirMatch?.[1]) {
      dataDir = unescapeJsString(dataDirMatch[1]);
    }
    const baseMatch = content.match(
      /user_pref\s*\(\s*["']extensions\.zotero\.baseAttachmentPath["']\s*,\s*"((?:\\.|[^"\\])*)"\s*\)/
    );
    if (baseMatch?.[1]) {
      baseAttachmentPath = unescapeJsString(baseMatch[1]);
    }
  } catch {
    // ignore unreadable prefs.js
  }
  return { dataDir, baseAttachmentPath };
}

function findProfilePrefsFiles(): string[] {
  const results: string[] = [];
  const home = os.homedir();
  const profileRoots: string[] = [];

  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    profileRoots.push(path.join(appData, 'Zotero', 'Zotero', 'Profiles'));
  } else if (process.platform === 'darwin') {
    profileRoots.push(path.join(home, 'Library', 'Application Support', 'Zotero', 'Profiles'));
  } else {
    profileRoots.push(path.join(home, '.zotero', 'zotero'));
  }

  for (const root of profileRoots) {
    if (!fs.existsSync(root)) continue;
    try {
      const entries = fs.readdirSync(root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const prefsPath = path.join(root, entry.name, 'prefs.js');
        if (fs.existsSync(prefsPath)) results.push(prefsPath);
      }
    } catch {
      // ignore
    }
  }
  return results;
}

export function detectZoteroDataDir(overrideDir?: string | null): DetectedZoteroDir {
  const candidateSet = new Set<string>();
  let prefsDataDir: string | null = null;
  let baseAttachmentPath: string | null = null;

  const prefsFiles = findProfilePrefsFiles();
  for (const prefsFile of prefsFiles) {
    const parsed = parseZoteroPrefsJs(prefsFile);
    if (parsed.baseAttachmentPath && !baseAttachmentPath) {
      baseAttachmentPath = parsed.baseAttachmentPath;
    }
    if (parsed.dataDir) {
      candidateSet.add(path.resolve(parsed.dataDir));
      if (!prefsDataDir && fs.existsSync(path.join(parsed.dataDir, 'zotero.sqlite'))) {
        prefsDataDir = path.resolve(parsed.dataDir);
      }
    }
  }

  const defaultDir = path.resolve(os.homedir(), 'Zotero');
  candidateSet.add(defaultDir);

  if (overrideDir && overrideDir.trim()) {
    const resolvedOverride = path.resolve(overrideDir.trim());
    candidateSet.add(resolvedOverride);
    if (fs.existsSync(path.join(resolvedOverride, 'zotero.sqlite'))) {
      return {
        dataDir: resolvedOverride,
        source: 'override',
        baseAttachmentPath,
        candidateDirs: Array.from(candidateSet),
      };
    }
    return {
      dataDir: resolvedOverride,
      source: 'override',
      baseAttachmentPath,
      candidateDirs: Array.from(candidateSet),
    };
  }

  if (prefsDataDir) {
    return {
      dataDir: prefsDataDir,
      source: 'prefs',
      baseAttachmentPath,
      candidateDirs: Array.from(candidateSet),
    };
  }

  if (fs.existsSync(path.join(defaultDir, 'zotero.sqlite'))) {
    return {
      dataDir: defaultDir,
      source: 'default',
      baseAttachmentPath,
      candidateDirs: Array.from(candidateSet),
    };
  }

  return {
    dataDir: null,
    source: 'none',
    baseAttachmentPath,
    candidateDirs: Array.from(candidateSet),
  };
}

function getSourceSignature(dataDir: string): string {
  const parts: string[] = [];
  for (const fileName of ['zotero.sqlite', 'zotero.sqlite-wal']) {
    const full = path.join(dataDir, fileName);
    try {
      if (fs.existsSync(full)) {
        const st = fs.statSync(full);
        parts.push(`${fileName}:${st.size}:${Math.floor(st.mtimeMs)}`);
      }
    } catch {
      // ignore
    }
  }
  return parts.join('|');
}

function mapZoteroItemType(raw: string): ZoteroItemType {
  switch (raw) {
    case 'journalArticle':
      return 'journalArticle';
    case 'book':
      return 'book';
    case 'bookSection':
      return 'bookSection';
    case 'conferencePaper':
      return 'conferencePaper';
    case 'thesis':
      return 'thesis';
    case 'report':
      return 'report';
    case 'webpage':
      return 'webpage';
    case 'preprint':
      return 'preprint';
    default:
      return 'other';
  }
}

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractYear(rawDate?: string): string | undefined {
  if (!rawDate) return undefined;
  const m = rawDate.match(/\b(1[0-9]{3}|20[0-9]{2}|2100)\b/);
  return m ? m[1] : rawDate.trim() || undefined;
}

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?")
    .get(tableName) as { name?: string } | undefined;
  return Boolean(row?.name);
}

function hasColumn(db: DatabaseSync, tableName: string, columnName: string): boolean {
  try {
    const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
    return rows.some((r) => r.name === columnName);
  } catch {
    return false;
  }
}

function resolveAttachmentFilePath(
  rawPath: string | null,
  attachmentKey: string,
  zoteroDataDir: string,
  baseAttachmentPath: string | null
): string | null {
  if (!rawPath) return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('storage:')) {
    const rel = trimmed.slice('storage:'.length);
    return path.join(zoteroDataDir, 'storage', attachmentKey, rel);
  }
  if (trimmed.startsWith('attachments:')) {
    const rel = trimmed.slice('attachments:'.length);
    if (baseAttachmentPath) return path.join(baseAttachmentPath, rel);
    return path.join(zoteroDataDir, rel);
  }
  if (path.isAbsolute(trimmed)) return trimmed;
  if (baseAttachmentPath) return path.join(baseAttachmentPath, trimmed);
  return path.resolve(zoteroDataDir, trimmed);
}

function sanitizeFtsTrigramToken(term: string): string {
  return `"${term.replaceAll('"', '""')}"`;
}

const STOP_WORDS = new Set([
  '的',
  '了',
  '和',
  '与',
  '或',
  '及',
  '在',
  '对',
  '中',
  '为',
  '是',
  '有',
  '将',
  '从',
  '以',
  '等',
  '这',
  '那',
  '其',
  '并',
  '而',
  '但',
  '如果',
  '如何',
  '什么',
  '请问',
  '帮我',
  '分析',
  '说明',
  '根据',
  '文献',
  '改写',
  '扩写',
  '润色',
  '总结',
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'into',
  'are',
  'was',
  'were',
]);

/** Extract useful Chinese & English search terms from free-form instruction/selection text. */
export function extractSearchTerms(query: string): string[] {
  const cleaned = query.trim();
  if (!cleaned) return [];

  const tokens = new Set<string>();

  // Latin words / acronyms / numbers (>= 2 chars)
  const latinMatches = cleaned.match(/[A-Za-z][A-Za-z0-9\-]{1,}/g) ?? [];
  for (const w of latinMatches) {
    const lower = w.toLowerCase();
    if (!STOP_WORDS.has(lower)) tokens.add(w);
  }

  // Chinese contiguous phrases
  const cjkPhrases = cleaned.match(/[\u3400-\u9fff\uf900-\ufaff]{2,}/g) ?? [];
  for (const phrase of cjkPhrases) {
    if (phrase.length <= 4) {
      if (!STOP_WORDS.has(phrase)) tokens.add(phrase);
    } else {
      // Split into overlapping 3–4 char shingles for strong Chinese trigram recall.
      tokens.add(phrase);
      for (let i = 0; i <= phrase.length - 3 && tokens.size < 20; i++) {
        const tri = phrase.slice(i, i + 3);
        if (!STOP_WORDS.has(tri)) tokens.add(tri);
      }
      for (let i = 0; i <= phrase.length - 2 && tokens.size < 24; i += 2) {
        const bi = phrase.slice(i, i + 2);
        if (!STOP_WORDS.has(bi)) tokens.add(bi);
      }
    }
  }

  if (tokens.size === 0 && cleaned.length >= 2) {
    tokens.add(cleaned.slice(0, 16));
  }

  return Array.from(tokens).slice(0, 14);
}

interface RawCollectionRow {
  collectionID: number;
  key: string;
  collectionName: string;
  parentCollectionID: number | null;
}

interface ParsedZoteroSnapshot {
  collections: ZoteroCollectionNode[];
  items: ZoteroItemRecord[];
  collectionMembership: Array<{ collectionKey: string; itemKey: string }>;
  notesChunks: ZoteroEvidenceChunk[];
  annotationChunks: ZoteroEvidenceChunk[];
  abstractChunks: ZoteroEvidenceChunk[];
  metadataChunks: ZoteroEvidenceChunk[];
  pdfAttachments: Array<{
    attachmentKey: string;
    itemKey: string;
    filePath: string;
    fileMtime: number;
    fileSize: number;
  }>;
}

export class ZoteroEngine {
  readonly dataDir: string;
  readonly indexDbPath: string;
  readonly tmpDir: string;
  readonly pluginRoot?: string;

  private db: DatabaseSync;
  private overrideDir: string | null;

  constructor(options: {
    dataDir: string;
    pluginRoot?: string;
    overrideDir?: string | null;
  }) {
    this.dataDir = path.resolve(options.dataDir);
    this.pluginRoot = options.pluginRoot;
    this.overrideDir = options.overrideDir ?? null;
    this.indexDbPath = path.join(this.dataDir, 'index.sqlite');
    this.tmpDir = path.join(this.dataDir, 'tmp');
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.tmpDir, { recursive: true });

    this.db = new DatabaseSync(this.indexDbPath);
    this.initSchema();
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // ignore
    }
  }

  /** Expose the shared `index.sqlite` handle so StyleEngine can store `style_exemplars_fts` without extra locks. */
  getIndexDb(): DatabaseSync {
    return this.db;
  }

  setOverrideDir(dir: string | null): void {
    this.overrideDir = dir && dir.trim() ? dir.trim() : null;
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS collections (
        key TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        parentKey TEXT,
        json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS items (
        itemKey TEXT PRIMARY KEY,
        itemType TEXT NOT NULL,
        title TEXT NOT NULL,
        year TEXT,
        hasNotes INTEGER NOT NULL DEFAULT 0,
        hasAnnotations INTEGER NOT NULL DEFAULT 0,
        indexedChunkCount INTEGER NOT NULL DEFAULT 0,
        json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS collection_items (
        collectionKey TEXT NOT NULL,
        itemKey TEXT NOT NULL,
        PRIMARY KEY (collectionKey, itemKey)
      );

      CREATE TABLE IF NOT EXISTS attachment_state (
        attachmentKey TEXT PRIMARY KEY,
        itemKey TEXT NOT NULL,
        filePath TEXT NOT NULL,
        fileMtime REAL NOT NULL,
        fileSize INTEGER NOT NULL,
        chunkCount INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS chunks (
        chunkId TEXT PRIMARY KEY,
        itemKey TEXT NOT NULL,
        attachmentKey TEXT,
        sourceType TEXT NOT NULL,
        pageNumber INTEGER,
        pageLabel TEXT,
        charOffset INTEGER,
        text TEXT NOT NULL,
        annotationComment TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_chunks_itemKey ON chunks(itemKey);

      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        chunkId UNINDEXED,
        itemKey UNINDEXED,
        title,
        text,
        annotationComment,
        tokenize='trigram'
      );
    `);
  }

  private getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
      | { value?: string }
      | undefined;
    return row?.value ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  /** Copy `zotero.sqlite` + `-wal` + `-shm` into an isolated temp directory before reading. */
  private copySnapshotToTemp(zoteroDataDir: string): {
    tempDir: string;
    sqlitePath: string;
  } {
    const tempDir = path.join(
      this.tmpDir,
      `zotero_snap_${process.pid}_${crypto.randomBytes(6).toString('hex')}`
    );
    fs.mkdirSync(tempDir, { recursive: true });

    const files = ['zotero.sqlite', 'zotero.sqlite-wal', 'zotero.sqlite-shm'];
    for (const file of files) {
      const src = path.join(zoteroDataDir, file);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(tempDir, file));
      }
    }
    return {
      tempDir,
      sqlitePath: path.join(tempDir, 'zotero.sqlite'),
    };
  }

  private parseSnapshot(
    snapshotSqlitePath: string,
    zoteroDataDir: string,
    baseAttachmentPath: string | null
  ): ParsedZoteroSnapshot {
    // Open the isolated snapshot copy (safe to replay WAL inside temp dir; NEVER touches source Zotero).
    const zdb = new DatabaseSync(snapshotSqlitePath);
    try {
      const hasDeletedItems = tableExists(zdb, 'deletedItems');
      const hasDeletedCollections = tableExists(zdb, 'deletedCollections');
      const fieldTable = tableExists(zdb, 'fieldsCombined') ? 'fieldsCombined' : 'fields';
      const hasCollections = tableExists(zdb, 'collections');
      const hasCollectionItems = tableExists(zdb, 'collectionItems');
      const hasItemAttachments = tableExists(zdb, 'itemAttachments');
      const hasItemNotes = tableExists(zdb, 'itemNotes');
      const hasItemAnnotations = tableExists(zdb, 'itemAnnotations');
      const hasCreators =
        tableExists(zdb, 'itemCreators') &&
        tableExists(zdb, 'creators') &&
        tableExists(zdb, 'creatorTypes');

      // 1. Deleted sets
      const deletedItemIds = new Set<number>();
      if (hasDeletedItems) {
        for (const r of zdb.prepare('SELECT itemID FROM deletedItems').all() as Array<{
          itemID: number;
        }>) {
          deletedItemIds.add(r.itemID);
        }
      }
      const deletedCollectionIds = new Set<number>();
      if (hasDeletedCollections) {
        for (const r of zdb.prepare('SELECT collectionID FROM deletedCollections').all() as Array<{
          collectionID: number;
        }>) {
          deletedCollectionIds.add(r.collectionID);
        }
      }

      // 2. Collections
      const rawCollections: RawCollectionRow[] = [];
      const collIdToKey = new Map<number, string>();
      if (hasCollections) {
        const rows = zdb
          .prepare('SELECT collectionID, key, collectionName, parentCollectionID FROM collections')
          .all() as unknown as RawCollectionRow[];
        for (const row of rows) {
          if (deletedCollectionIds.has(row.collectionID)) continue;
          rawCollections.push(row);
          collIdToKey.set(row.collectionID, row.key);
        }
      }

      // 3. Items & item types
      const itemRows = zdb
        .prepare(
          `SELECT i.itemID, i.key, t.typeName
           FROM items i
           JOIN itemTypes t ON i.itemTypeID = t.itemTypeID`
        )
        .all() as Array<{ itemID: number; key: string; typeName: string }>;

      const itemIdToKey = new Map<number, string>();
      const bibItemIds = new Set<number>();
      const bibItemsMap = new Map<number, ZoteroItemRecord>();

      for (const row of itemRows) {
        if (deletedItemIds.has(row.itemID)) continue;
        itemIdToKey.set(row.itemID, row.key);
        if (row.typeName === 'attachment' || row.typeName === 'note' || row.typeName === 'annotation') {
          continue;
        }
        bibItemIds.add(row.itemID);
        bibItemsMap.set(row.itemID, {
          key: row.key,
          itemType: mapZoteroItemType(row.typeName),
          title: '',
          authors: [],
          translators: [],
          collectionKeys: [],
          attachments: [],
          indexedChunkCount: 0,
          hasNotes: false,
          hasAnnotations: false,
        });
      }

      // 4. Item fields
      if (tableExists(zdb, 'itemData') && tableExists(zdb, 'itemDataValues')) {
        const dataRows = zdb
          .prepare(
            `SELECT d.itemID, f.fieldName, v.value
             FROM itemData d
             JOIN ${fieldTable} f ON d.fieldID = f.fieldID
             JOIN itemDataValues v ON d.valueID = v.valueID`
          )
          .all() as Array<{ itemID: number; fieldName: string; value: string }>;

        for (const r of dataRows) {
          const item = bibItemsMap.get(r.itemID);
          if (!item || typeof r.value !== 'string') continue;
          const val = r.value.trim();
          if (!val) continue;
          switch (r.fieldName) {
            case 'title':
              item.title = val;
              break;
            case 'date':
              item.year = extractYear(val);
              break;
            case 'publicationTitle':
            case 'bookTitle':
            case 'dictionaryTitle':
            case 'encyclopediaTitle':
              item.publication = item.publication || val;
              break;
            case 'conferenceName':
            case 'proceedingsTitle':
              item.conferenceName = item.conferenceName || val;
              break;
            case 'publisher':
            case 'university':
            case 'institution':
            case 'label':
              item.publisher = item.publisher || val;
              break;
            case 'place':
              item.place = val;
              break;
            case 'volume':
              item.volume = val;
              break;
            case 'issue':
            case 'number':
              item.issue = item.issue || val;
              break;
            case 'pages':
              item.pages = val;
              break;
            case 'DOI':
              item.doi = val;
              break;
            case 'url':
              item.url = val;
              break;
            case 'accessDate':
              item.accessDate = val.slice(0, 10);
              break;
            case 'abstractNote':
              item.abstractNote = val;
              break;
            case 'language':
              item.language = val;
              break;
          }
        }
      }

      // 5. Creators
      if (hasCreators) {
        const hasFieldMode = hasColumn(zdb, 'creators', 'fieldMode');
        const sql = hasFieldMode
          ? `SELECT ic.itemID, ct.creatorType, c.firstName, c.lastName, c.fieldMode
             FROM itemCreators ic
             JOIN creators c ON ic.creatorID = c.creatorID
             JOIN creatorTypes ct ON ic.creatorTypeID = ct.creatorTypeID
             ORDER BY ic.itemID ASC, ic.orderIndex ASC`
          : `SELECT ic.itemID, ct.creatorType, c.firstName, c.lastName, 0 AS fieldMode
             FROM itemCreators ic
             JOIN creators c ON ic.creatorID = c.creatorID
             JOIN creatorTypes ct ON ic.creatorTypeID = ct.creatorTypeID
             ORDER BY ic.itemID ASC, ic.orderIndex ASC`;

        const creatorRows = zdb.prepare(sql).all() as Array<{
          itemID: number;
          creatorType: string;
          firstName: string | null;
          lastName: string | null;
          fieldMode: number | null;
        }>;

        for (const r of creatorRows) {
          const item = bibItemsMap.get(r.itemID);
          if (!item) continue;
          const creator: ZoteroCreator =
            r.fieldMode === 1
              ? { name: (r.lastName ?? r.firstName ?? '').trim(), creatorType: r.creatorType }
              : {
                  firstName: (r.firstName ?? '').trim(),
                  lastName: (r.lastName ?? '').trim(),
                  creatorType: r.creatorType,
                };
          if (r.creatorType === 'translator') {
            item.translators = item.translators ?? [];
            item.translators.push(creator);
          } else {
            item.authors.push(creator);
          }
        }
      }

      // 6. Collection membership
      const collectionMembership: Array<{ collectionKey: string; itemKey: string }> = [];
      const directItemsByColl = new Map<string, string[]>();
      if (hasCollectionItems) {
        const ciRows = zdb
          .prepare('SELECT collectionID, itemID FROM collectionItems')
          .all() as Array<{ collectionID: number; itemID: number }>;

        for (const r of ciRows) {
          const collKey = collIdToKey.get(r.collectionID);
          const item = bibItemsMap.get(r.itemID);
          if (!collKey || !item) continue;
          if (!item.collectionKeys.includes(collKey)) {
            item.collectionKeys.push(collKey);
            collectionMembership.push({ collectionKey: collKey, itemKey: item.key });
          }
          const arr = directItemsByColl.get(collKey) ?? [];
          if (!arr.includes(item.key)) arr.push(item.key);
          directItemsByColl.set(collKey, arr);
        }
      }

      // 7. Attachments (linked to parent bibliographic items)
      const attachmentParentMap = new Map<number, number>();
      const attachmentKeyMap = new Map<number, string>();
      const pdfAttachments: ParsedZoteroSnapshot['pdfAttachments'] = [];

      if (hasItemAttachments) {
        const hasLinkMode = hasColumn(zdb, 'itemAttachments', 'linkMode');
        const attRows = zdb
          .prepare(
            `SELECT a.itemID, a.parentItemID, a.contentType, a.path${hasLinkMode ? ', a.linkMode' : ''}
             FROM itemAttachments a`
          )
          .all() as Array<{
          itemID: number;
          parentItemID: number | null;
          contentType: string | null;
          path: string | null;
        }>;

        for (const r of attRows) {
          if (deletedItemIds.has(r.itemID)) continue;
          const attKey = itemIdToKey.get(r.itemID);
          if (!attKey) continue;
          attachmentKeyMap.set(r.itemID, attKey);
          if (r.parentItemID === null || deletedItemIds.has(r.parentItemID)) continue;
          attachmentParentMap.set(r.itemID, r.parentItemID);
          const parentItem = bibItemsMap.get(r.parentItemID);
          if (!parentItem) continue;

          const resolvedPath = resolveAttachmentFilePath(
            r.path,
            attKey,
            zoteroDataDir,
            baseAttachmentPath
          );
          const exists = resolvedPath ? fs.existsSync(resolvedPath) : false;
          const contentType = r.contentType ?? '';
          const summary: ZoteroAttachmentSummary = {
            key: attKey,
            contentType,
            path: resolvedPath,
            exists,
          };
          parentItem.attachments.push(summary);

          const isPdf =
            contentType.toLowerCase().includes('pdf') ||
            (resolvedPath ? resolvedPath.toLowerCase().endsWith('.pdf') : false);
          if (isPdf && resolvedPath && exists) {
            try {
              const st = fs.statSync(resolvedPath);
              if (st.isFile()) {
                pdfAttachments.push({
                  attachmentKey: attKey,
                  itemKey: parentItem.key,
                  filePath: resolvedPath,
                  fileMtime: Math.floor(st.mtimeMs),
                  fileSize: st.size,
                });
              }
            } catch {
              // ignore stat error
            }
          }
        }
      }

      // 8. Notes
      const notesChunks: ZoteroEvidenceChunk[] = [];
      if (hasItemNotes) {
        const noteRows = zdb
          .prepare('SELECT itemID, parentItemID, note FROM itemNotes')
          .all() as Array<{ itemID: number; parentItemID: number | null; note: string | null }>;
        for (const r of noteRows) {
          if (deletedItemIds.has(r.itemID)) continue;
          if (!r.parentItemID || deletedItemIds.has(r.parentItemID)) continue;
          const parentItem = bibItemsMap.get(r.parentItemID);
          const noteKey = itemIdToKey.get(r.itemID) ?? `note_${r.itemID}`;
          if (!parentItem || !r.note) continue;
          const text = stripHtml(r.note);
          if (!text) continue;
          parentItem.hasNotes = true;
          notesChunks.push({
            chunkId: `${parentItem.key}_note_${noteKey}`,
            itemKey: parentItem.key,
            attachmentKey: noteKey,
            sourceType: 'note',
            text,
          });
        }
      }

      // 9. PDF Annotations / Highlights
      const annotationChunks: ZoteroEvidenceChunk[] = [];
      if (hasItemAnnotations) {
        const annRows = zdb
          .prepare(
            `SELECT itemID, parentItemID, annotationText, annotationComment, annotationPageLabel
             FROM itemAnnotations`
          )
          .all() as Array<{
          itemID: number;
          parentItemID: number | null;
          annotationText: string | null;
          annotationComment: string | null;
          annotationPageLabel: string | null;
        }>;
        for (const r of annRows) {
          if (deletedItemIds.has(r.itemID)) continue;
          if (!r.parentItemID || deletedItemIds.has(r.parentItemID)) continue;
          // Annotations usually attach to an attachment item whose parent is the bibliographic item.
          const grandParentId = attachmentParentMap.get(r.parentItemID);
          const parentItem =
            (grandParentId !== undefined ? bibItemsMap.get(grandParentId) : undefined) ??
            bibItemsMap.get(r.parentItemID);
          if (!parentItem) continue;

          const text = (r.annotationText ?? '').trim();
          const comment = (r.annotationComment ?? '').trim();
          if (!text && !comment) continue;
          const annKey = itemIdToKey.get(r.itemID) ?? `ann_${r.itemID}`;
          const pageLabelRaw = (r.annotationPageLabel ?? '').trim();
          const pageNumMatch = pageLabelRaw.match(/\d+/);
          const pageNumber = pageNumMatch ? Number(pageNumMatch[0]) : undefined;
          const pageLabel = pageLabelRaw
            ? /^(p|pp)\./i.test(pageLabelRaw)
              ? pageLabelRaw
              : `p.${pageLabelRaw}`
            : undefined;
          parentItem.hasAnnotations = true;
          annotationChunks.push({
            chunkId: `${parentItem.key}_ann_${annKey}`,
            itemKey: parentItem.key,
            attachmentKey: attachmentKeyMap.get(r.parentItemID) ?? annKey,
            sourceType: 'annotation',
            ...(pageNumber !== undefined ? { pageNumber } : {}),
            ...(pageLabel ? { pageLabel } : {}),
            text: text || comment,
            ...(text && comment ? { annotationComment: comment } : {}),
          });
        }
      }

      // 10. Abstract & metadata fallback chunks
      const abstractChunks: ZoteroEvidenceChunk[] = [];
      const metadataChunks: ZoteroEvidenceChunk[] = [];
      const items: ZoteroItemRecord[] = [];

      for (const item of bibItemsMap.values()) {
        if (!item.title) item.title = '(无题名)';
        items.push(item);

        if (item.abstractNote && item.abstractNote.length >= 10) {
          abstractChunks.push({
            chunkId: `${item.key}_abstract`,
            itemKey: item.key,
            sourceType: 'abstract',
            text: item.abstractNote,
          });
        }

        const authorsLabel = formatAuthorsLabel(item);
        const metaSummary = [
          `题名：${item.title}`,
          `作者：${authorsLabel}`,
          item.year ? `年份：${item.year}` : '',
          item.publication ? `来源：${item.publication}` : '',
          item.abstractNote ? `摘要：${item.abstractNote}` : '',
        ]
          .filter(Boolean)
          .join('；');

        metadataChunks.push({
          chunkId: `${item.key}_metadata`,
          itemKey: item.key,
          sourceType: 'metadata',
          text: metaSummary,
        });
      }

      // 11. Build nested Collection tree with recursive totalItemCount
      const nodeByKey = new Map<string, ZoteroCollectionNode>();
      for (const rc of rawCollections) {
        const parentKey =
          rc.parentCollectionID !== null ? collIdToKey.get(rc.parentCollectionID) ?? null : null;
        const itemKeys = directItemsByColl.get(rc.key) ?? [];
        nodeByKey.set(rc.key, {
          key: rc.key,
          name: rc.collectionName,
          parentKey,
          itemCount: itemKeys.length,
          totalItemCount: itemKeys.length,
          children: [],
          itemKeys,
        });
      }

      const roots: ZoteroCollectionNode[] = [];
      for (const node of nodeByKey.values()) {
        if (node.parentKey && nodeByKey.has(node.parentKey)) {
          nodeByKey.get(node.parentKey)!.children.push(node);
        } else {
          roots.push(node);
        }
      }

      const computeTotals = (node: ZoteroCollectionNode): Set<string> => {
        const all = new Set<string>(node.itemKeys);
        node.children.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
        for (const child of node.children) {
          for (const k of computeTotals(child)) all.add(k);
        }
        node.totalItemCount = all.size;
        return all;
      };
      roots.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
      for (const root of roots) computeTotals(root);

      return {
        collections: roots,
        items,
        collectionMembership,
        notesChunks,
        annotationChunks,
        abstractChunks,
        metadataChunks,
        pdfAttachments,
      };
    } finally {
      zdb.close();
    }
  }

  /** Replace non-PDF chunks and refresh collections/items from Zotero SQLite snapshot. */
  async sync(options?: { indexPdfsForItemKeys?: string[]; indexAllPdfs?: boolean }): Promise<ZoteroStatus> {
    const detected = detectZoteroDataDir(this.overrideDir);
    if (!detected.dataDir || !fs.existsSync(path.join(detected.dataDir, 'zotero.sqlite'))) {
      this.setMeta('lastDetectedSource', detected.source);
      return {
        found: false,
        dataDir: detected.dataDir,
        detectedSource: detected.source,
        baseAttachmentPath: detected.baseAttachmentPath,
        collectionCount: 0,
        itemCount: 0,
        indexedItemCount: 0,
        indexedChunkCount: 0,
        lastSyncedAt: this.getMeta('lastSyncedAt'),
        candidateDirs: detected.candidateDirs,
        error: detected.dataDir
          ? `在指定目录未找到 zotero.sqlite：${detected.dataDir}`
          : '未自动检测到本地 Zotero 数据目录（zotero.sqlite），请手动设置目录。',
      };
    }

    const zoteroDataDir = detected.dataDir;
    const signature = getSourceSignature(zoteroDataDir);
    const snap = this.copySnapshotToTemp(zoteroDataDir);

    let parsed: ParsedZoteroSnapshot;
    try {
      parsed = this.parseSnapshot(snap.sqlitePath, zoteroDataDir, detected.baseAttachmentPath);
    } finally {
      try {
        fs.rmSync(snap.tempDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }

    const titleByKey = new Map<string, string>();
    for (const item of parsed.items) titleByKey.set(item.key, item.title);

    // Save existing PDF chunk counts so we preserve incremental PDF cache across metadata syncs.
    const existingPdfChunkCounts = new Map<string, number>();
    const existingAttRows = this.db
      .prepare('SELECT attachmentKey, itemKey, filePath, fileMtime, fileSize FROM attachment_state')
      .all() as Array<{
      attachmentKey: string;
      itemKey: string;
      filePath: string;
      fileMtime: number;
      fileSize: number;
    }>;
    const existingAttMap = new Map(existingAttRows.map((r) => [r.attachmentKey, r]));

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('DELETE FROM collections; DELETE FROM collection_items; DELETE FROM items;');
      // Remove non-PDF chunks and refresh them atomically.
      this.db.exec("DELETE FROM chunks WHERE sourceType != 'pdf';");
      // Remove FTS rows for non-PDF chunks by rebuilding non-pdf or deleting matching chunkIds.
      this.db.exec(
        "DELETE FROM chunks_fts WHERE chunkId NOT IN (SELECT chunkId FROM chunks WHERE sourceType = 'pdf');"
      );

      // Clean stale PDF attachments that were deleted or detached in Zotero.
      const validAttKeys = new Set(parsed.pdfAttachments.map((a) => a.attachmentKey));
      for (const old of existingAttRows) {
        if (!validAttKeys.has(old.attachmentKey)) {
          this.db.prepare('DELETE FROM chunks WHERE attachmentKey = ? AND sourceType = ?').run(old.attachmentKey, 'pdf');
          this.db.prepare('DELETE FROM chunks_fts WHERE chunkId NOT IN (SELECT chunkId FROM chunks)').run();
          this.db.prepare('DELETE FROM attachment_state WHERE attachmentKey = ?').run(old.attachmentKey);
        }
      }

      const insertColl = this.db.prepare(
        'INSERT INTO collections(key, name, parentKey, json) VALUES (?, ?, ?, ?)'
      );
      const persistCollTree = (nodes: ZoteroCollectionNode[]): void => {
        for (const n of nodes) {
          insertColl.run(n.key, n.name, n.parentKey, JSON.stringify(n));
          persistCollTree(n.children);
        }
      };
      persistCollTree(parsed.collections);

      const insertCi = this.db.prepare(
        'INSERT OR IGNORE INTO collection_items(collectionKey, itemKey) VALUES (?, ?)'
      );
      for (const m of parsed.collectionMembership) {
        insertCi.run(m.collectionKey, m.itemKey);
      }

      const insertChunk = this.db.prepare(
        `INSERT OR REPLACE INTO chunks(chunkId, itemKey, attachmentKey, sourceType, pageNumber, pageLabel, charOffset, text, annotationComment)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const insertFts = this.db.prepare(
        `INSERT INTO chunks_fts(chunkId, itemKey, title, text, annotationComment)
         VALUES (?, ?, ?, ?, ?)`
      );

      const nonPdfChunks = [
        ...parsed.annotationChunks,
        ...parsed.notesChunks,
        ...parsed.abstractChunks,
        ...parsed.metadataChunks,
      ];
      for (const ch of nonPdfChunks) {
        insertChunk.run(
          ch.chunkId,
          ch.itemKey,
          ch.attachmentKey ?? null,
          ch.sourceType,
          ch.pageNumber ?? null,
          ch.pageLabel ?? null,
          ch.charOffset ?? null,
          ch.text,
          ch.annotationComment ?? null
        );
        insertFts.run(
          ch.chunkId,
          ch.itemKey,
          titleByKey.get(ch.itemKey) ?? '',
          ch.text,
          ch.annotationComment ?? ''
        );
      }

      // Compute current chunk counts per item (including preserved PDF chunks).
      const countRows = this.db
        .prepare('SELECT itemKey, COUNT(*) AS cnt FROM chunks GROUP BY itemKey')
        .all() as Array<{ itemKey: string; cnt: number }>;
      for (const row of countRows) existingPdfChunkCounts.set(row.itemKey, Number(row.cnt));

      const insertItem = this.db.prepare(
        `INSERT INTO items(itemKey, itemType, title, year, hasNotes, hasAnnotations, indexedChunkCount, json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const item of parsed.items) {
        const chunkCnt = existingPdfChunkCounts.get(item.key) ?? 0;
        item.indexedChunkCount = chunkCnt;
        insertItem.run(
          item.key,
          item.itemType,
          item.title,
          item.year ?? null,
          item.hasNotes ? 1 : 0,
          item.hasAnnotations ? 1 : 0,
          chunkCnt,
          JSON.stringify(item)
        );
      }

      const now = new Date().toISOString();
      this.setMeta('zoteroDataDir', zoteroDataDir);
      this.setMeta('detectedSource', detected.source);
      this.setMeta('baseAttachmentPath', detected.baseAttachmentPath ?? '');
      this.setMeta('sourceSignature', signature);
      this.setMeta('lastSyncedAt', now);

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    // Incrementally index requested PDFs (or all if requested).
    const pdfTargetSet = options?.indexAllPdfs
      ? new Set(parsed.pdfAttachments.map((a) => a.itemKey))
      : new Set(options?.indexPdfsForItemKeys ?? []);

    if (pdfTargetSet.size > 0) {
      const toIndex = parsed.pdfAttachments.filter((att) => {
        if (!pdfTargetSet.has(att.itemKey)) return false;
        const prev = existingAttMap.get(att.attachmentKey);
        if (
          prev &&
          prev.filePath === att.filePath &&
          prev.fileMtime === att.fileMtime &&
          prev.fileSize === att.fileSize
        ) {
          return false;
        }
        return true;
      });
      await this.indexPdfAttachments(toIndex, titleByKey);
    }

    return this.getStatus();
  }

  /** Incrementally index PDFs for the specified item keys (fast no-op when mtime/size unchanged). */
  async ensureItemsIndexed(itemKeys: string[]): Promise<void> {
    if (itemKeys.length === 0) return;
    const uniqueKeys = Array.from(new Set(itemKeys));
    const placeholders = uniqueKeys.map(() => '?').join(',');
    const rows = this.db
      .prepare(`SELECT itemKey, title, json FROM items WHERE itemKey IN (${placeholders})`)
      .all(...uniqueKeys) as Array<{ itemKey: string; title: string; json: string }>;

    const titleByKey = new Map<string, string>();
    const existingAttRows = this.db
      .prepare(
        `SELECT attachmentKey, filePath, fileMtime, fileSize
         FROM attachment_state WHERE itemKey IN (${placeholders})`
      )
      .all(...uniqueKeys) as Array<{
      attachmentKey: string;
      filePath: string;
      fileMtime: number;
      fileSize: number;
    }>;
    const existingAttMap = new Map(existingAttRows.map((r) => [r.attachmentKey, r]));

    const toIndex: ParsedZoteroSnapshot['pdfAttachments'] = [];
    for (const row of rows) {
      titleByKey.set(row.itemKey, row.title);
      const item = JSON.parse(row.json) as ZoteroItemRecord;
      for (const att of item.attachments ?? []) {
        const isPdf =
          att.contentType.toLowerCase().includes('pdf') ||
          (att.path ? att.path.toLowerCase().endsWith('.pdf') : false);
        if (!isPdf || !att.path || !fs.existsSync(att.path)) continue;
        try {
          const st = fs.statSync(att.path);
          if (!st.isFile()) continue;
          const fileMtime = Math.floor(st.mtimeMs);
          const prev = existingAttMap.get(att.key);
          if (
            prev &&
            prev.filePath === att.path &&
            prev.fileMtime === fileMtime &&
            prev.fileSize === st.size
          ) {
            continue;
          }
          toIndex.push({
            attachmentKey: att.key,
            itemKey: item.key,
            filePath: att.path,
            fileMtime,
            fileSize: st.size,
          });
        } catch {
          // ignore
        }
      }
    }

    if (toIndex.length > 0) {
      await this.indexPdfAttachments(toIndex, titleByKey);
    }
  }

  private async indexPdfAttachments(
    attachments: ParsedZoteroSnapshot['pdfAttachments'],
    titleByKey: Map<string, string>
  ): Promise<void> {
    for (const att of attachments) {
      let chunks: ZoteroEvidenceChunk[] = [];
      try {
        chunks = await extractPdfChunks(att.filePath, att.itemKey, att.attachmentKey, {
          pluginRoot: this.pluginRoot,
        });
      } catch (err) {
        console.error(`[zotero-engine] PDF 解析失败 (${att.filePath}):`, err);
        continue;
      }

      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db
          .prepare('DELETE FROM chunks WHERE attachmentKey = ? AND sourceType = ?')
          .run(att.attachmentKey, 'pdf');
        this.db
          .prepare('DELETE FROM chunks_fts WHERE chunkId NOT IN (SELECT chunkId FROM chunks)')
          .run();

        const insertChunk = this.db.prepare(
          `INSERT OR REPLACE INTO chunks(chunkId, itemKey, attachmentKey, sourceType, pageNumber, pageLabel, charOffset, text, annotationComment)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        const insertFts = this.db.prepare(
          `INSERT INTO chunks_fts(chunkId, itemKey, title, text, annotationComment)
           VALUES (?, ?, ?, ?, ?)`
        );
        const title = titleByKey.get(att.itemKey) ?? '';

        for (const ch of chunks) {
          insertChunk.run(
            ch.chunkId,
            ch.itemKey,
            ch.attachmentKey ?? null,
            ch.sourceType,
            ch.pageNumber ?? null,
            ch.pageLabel ?? null,
            ch.charOffset ?? null,
            ch.text,
            ch.annotationComment ?? null
          );
          insertFts.run(ch.chunkId, ch.itemKey, title, ch.text, ch.annotationComment ?? '');
        }

        this.db
          .prepare(
            `INSERT INTO attachment_state(attachmentKey, itemKey, filePath, fileMtime, fileSize, chunkCount)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(attachmentKey) DO UPDATE SET
               filePath = excluded.filePath,
               fileMtime = excluded.fileMtime,
               fileSize = excluded.fileSize,
               chunkCount = excluded.chunkCount`
          )
          .run(att.attachmentKey, att.itemKey, att.filePath, att.fileMtime, att.fileSize, chunks.length);

        const countRow = this.db
          .prepare('SELECT COUNT(*) AS cnt FROM chunks WHERE itemKey = ?')
          .get(att.itemKey) as { cnt: number };
        const totalCnt = Number(countRow?.cnt ?? 0);
        const itemRow = this.db
          .prepare('SELECT json FROM items WHERE itemKey = ?')
          .get(att.itemKey) as { json?: string } | undefined;
        if (itemRow?.json) {
          const parsedItem = JSON.parse(itemRow.json) as ZoteroItemRecord;
          parsedItem.indexedChunkCount = totalCnt;
          this.db
            .prepare('UPDATE items SET indexedChunkCount = ?, json = ? WHERE itemKey = ?')
            .run(totalCnt, JSON.stringify(parsedItem), att.itemKey);
        }
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  getStatus(): ZoteroStatus {
    const detected = detectZoteroDataDir(this.overrideDir);
    const collRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM collections').get() as { cnt: number };
    const itemRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM items').get() as { cnt: number };
    const indexedItemsRow = this.db
      .prepare('SELECT COUNT(DISTINCT itemKey) AS cnt FROM chunks')
      .get() as { cnt: number };
    const chunkRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM chunks').get() as { cnt: number };

    const sqliteExists = Boolean(
      detected.dataDir && fs.existsSync(path.join(detected.dataDir, 'zotero.sqlite'))
    );

    return {
      found: sqliteExists,
      dataDir: detected.dataDir ?? this.getMeta('zoteroDataDir'),
      detectedSource: detected.source,
      baseAttachmentPath: detected.baseAttachmentPath ?? (this.getMeta('baseAttachmentPath') || null),
      collectionCount: Number(collRow?.cnt ?? 0),
      itemCount: Number(itemRow?.cnt ?? 0),
      indexedItemCount: Number(indexedItemsRow?.cnt ?? 0),
      indexedChunkCount: Number(chunkRow?.cnt ?? 0),
      lastSyncedAt: this.getMeta('lastSyncedAt'),
      candidateDirs: detected.candidateDirs,
      ...(!sqliteExists
        ? {
            error: detected.dataDir
              ? `未在目录找到 zotero.sqlite：${detected.dataDir}`
              : '未自动检测到本地 Zotero 数据目录，请在设置中手动指定。',
          }
        : {}),
    };
  }

  getTree(): {
    status: ZoteroStatus;
    collections: ZoteroCollectionNode[];
    unfiledItemKeys: string[];
  } {
    const status = this.getStatus();
    const rows = this.db.prepare('SELECT json FROM collections').all() as Array<{ json: string }>;
    const flatNodes = rows.map((r) => JSON.parse(r.json) as ZoteroCollectionNode);
    const map = new Map<string, ZoteroCollectionNode>();
    for (const n of flatNodes) {
      map.set(n.key, { ...n, children: [] });
    }
    const roots: ZoteroCollectionNode[] = [];
    for (const n of map.values()) {
      if (n.parentKey && map.has(n.parentKey)) {
        map.get(n.parentKey)!.children.push(n);
      } else {
        roots.push(n);
      }
    }
    const sortRecursive = (nodes: ZoteroCollectionNode[]): void => {
      nodes.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
      for (const n of nodes) sortRecursive(n.children);
    };
    sortRecursive(roots);

    const unfiledRows = this.db
      .prepare(
        'SELECT itemKey FROM items WHERE itemKey NOT IN (SELECT DISTINCT itemKey FROM collection_items)'
      )
      .all() as Array<{ itemKey: string }>;

    return {
      status,
      collections: roots,
      unfiledItemKeys: unfiledRows.map((r) => r.itemKey),
    };
  }

  listItems(args?: {
    collectionKey?: string;
    query?: string;
    offset?: number;
    limit?: number;
  }): { items: ZoteroItemRecord[]; total: number; offset: number; limit: number } {
    const offset = Math.max(0, args?.offset ?? 0);
    const limit = Math.min(200, Math.max(1, args?.limit ?? 60));
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (args?.collectionKey === '__unfiled__') {
      where.push('i.itemKey NOT IN (SELECT DISTINCT itemKey FROM collection_items)');
    } else if (args?.collectionKey) {
      where.push('i.itemKey IN (SELECT itemKey FROM collection_items WHERE collectionKey = ?)');
      params.push(args.collectionKey);
    }

    if (args?.query?.trim()) {
      const q = `%${args.query.trim()}%`;
      where.push('(i.title LIKE ? OR i.json LIKE ?)');
      params.push(q, q);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM items i ${whereSql}`)
      .get(...params) as { cnt: number };

    const rows = this.db
      .prepare(
        `SELECT i.json FROM items i ${whereSql} ORDER BY COALESCE(i.year, '0000') DESC, i.title ASC LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset) as Array<{ json: string }>;

    return {
      items: rows.map((r) => JSON.parse(r.json) as ZoteroItemRecord),
      total: Number(totalRow?.cnt ?? 0),
      offset,
      limit,
    };
  }

  getItemByKey(itemKey: string): ZoteroItemRecord | null {
    const row = this.db.prepare('SELECT json FROM items WHERE itemKey = ?').get(itemKey) as
      | { json?: string }
      | undefined;
    if (!row?.json) return null;
    return JSON.parse(row.json) as ZoteroItemRecord;
  }

  getItemsByKeys(itemKeys: string[]): ZoteroItemRecord[] {
    if (itemKeys.length === 0) return [];
    const unique = Array.from(new Set(itemKeys));
    const placeholders = unique.map(() => '?').join(',');
    const rows = this.db
      .prepare(`SELECT json FROM items WHERE itemKey IN (${placeholders})`)
      .all(...unique) as Array<{ json: string }>;
    const map = new Map<string, ZoteroItemRecord>();
    for (const r of rows) {
      const item = JSON.parse(r.json) as ZoteroItemRecord;
      map.set(item.key, item);
    }
    return unique.map((k) => map.get(k)).filter((x): x is ZoteroItemRecord => Boolean(x));
  }

  getItemDetail(itemKey: string): {
    item: ZoteroItemRecord | null;
    chunks: ZoteroEvidenceChunk[];
  } {
    const item = this.getItemByKey(itemKey);
    if (!item) return { item: null, chunks: [] };
    const rows = this.db
      .prepare(
        `SELECT chunkId, itemKey, attachmentKey, sourceType, pageNumber, pageLabel, charOffset, text, annotationComment
         FROM chunks WHERE itemKey = ?
         ORDER BY CASE sourceType WHEN 'annotation' THEN 0 WHEN 'note' THEN 1 WHEN 'pdf' THEN 2 WHEN 'abstract' THEN 3 ELSE 4 END,
                  COALESCE(pageNumber, 0) ASC, COALESCE(charOffset, 0) ASC`
      )
      .all(itemKey) as Array<{
      chunkId: string;
      itemKey: string;
      attachmentKey: string | null;
      sourceType: ZoteroChunkSourceType;
      pageNumber: number | null;
      pageLabel: string | null;
      charOffset: number | null;
      text: string;
      annotationComment: string | null;
    }>;

    const authorsLabel = formatAuthorsLabel(item);
    return {
      item,
      chunks: rows.map((r) => ({
        chunkId: r.chunkId,
        itemKey: r.itemKey,
        ...(r.attachmentKey ? { attachmentKey: r.attachmentKey } : {}),
        sourceType: r.sourceType,
        ...(r.pageNumber !== null ? { pageNumber: r.pageNumber } : {}),
        ...(r.pageLabel ? { pageLabel: r.pageLabel } : {}),
        ...(r.charOffset !== null ? { charOffset: r.charOffset } : {}),
        text: r.text,
        ...(r.annotationComment ? { annotationComment: r.annotationComment } : {}),
        itemTitle: item.title,
        authorsLabel,
        ...(item.year ? { year: item.year } : {}),
        ...(item.doi ? { doi: item.doi } : {}),
      })),
    };
  }

  getChunkById(chunkId: string): ZoteroEvidenceChunk | null {
    const r = this.db
      .prepare(
        `SELECT chunkId, itemKey, attachmentKey, sourceType, pageNumber, pageLabel, charOffset, text, annotationComment
         FROM chunks WHERE chunkId = ?`
      )
      .get(chunkId) as
      | {
          chunkId: string;
          itemKey: string;
          attachmentKey: string | null;
          sourceType: ZoteroChunkSourceType;
          pageNumber: number | null;
          pageLabel: string | null;
          charOffset: number | null;
          text: string;
          annotationComment: string | null;
        }
      | undefined;
    if (!r) return null;
    const item = this.getItemByKey(r.itemKey);
    return {
      chunkId: r.chunkId,
      itemKey: r.itemKey,
      ...(r.attachmentKey ? { attachmentKey: r.attachmentKey } : {}),
      sourceType: r.sourceType,
      ...(r.pageNumber !== null ? { pageNumber: r.pageNumber } : {}),
      ...(r.pageLabel ? { pageLabel: r.pageLabel } : {}),
      ...(r.charOffset !== null ? { charOffset: r.charOffset } : {}),
      text: r.text,
      ...(r.annotationComment ? { annotationComment: r.annotationComment } : {}),
      ...(item
        ? {
            itemTitle: item.title,
            authorsLabel: formatAuthorsLabel(item),
            ...(item.year ? { year: item.year } : {}),
            ...(item.doi ? { doi: item.doi } : {}),
          }
        : {}),
    };
  }

  /**
   * Strict scoped FTS5 `trigram` + short-term `LIKE` retrieval.
   * When `itemKeys` is provided (even `[]`), chunks outside that set NEVER leak!
   */
  searchChunks(args: {
    query: string;
    itemKeys?: string[];
    topK?: number;
    fallbackToSelectedRepresentative?: boolean;
  }): { chunks: ZoteroEvidenceChunk[]; totalScannedItems: number } {
    const topK = Math.min(20, Math.max(1, args.topK ?? 6));

    // Strict scope barrier: explicit empty array returns nothing immediately.
    if (args.itemKeys !== undefined && args.itemKeys.length === 0) {
      return { chunks: [], totalScannedItems: 0 };
    }

    const scopedKeys = args.itemKeys ? Array.from(new Set(args.itemKeys)) : undefined;
    const totalScannedItems = scopedKeys
      ? scopedKeys.length
      : Number((this.db.prepare('SELECT COUNT(*) AS cnt FROM items').get() as { cnt: number }).cnt);

    const terms = extractSearchTerms(args.query);
    const ftsTerms = terms.filter((t) => t.length >= 3);
    const shortTerms = terms.filter((t) => t.length > 0 && t.length < 3);

    const scoreByChunkId = new Map<string, number>();

    const scopeClause = scopedKeys
      ? `AND itemKey IN (${scopedKeys.map(() => '?').join(',')})`
      : '';
    const scopeParams = scopedKeys ?? [];

    // 1. FTS5 trigram search (for tokens >= 3 chars)
    if (ftsTerms.length > 0) {
      const ftsMatch = ftsTerms.map(sanitizeFtsTrigramToken).join(' OR ');
      try {
        const ftsRows = this.db
          .prepare(
            `SELECT chunkId, bm25(chunks_fts) AS rank
             FROM chunks_fts
             WHERE chunks_fts MATCH ? ${scopeClause}
             ORDER BY rank ASC
             LIMIT ?`
          )
          .all(ftsMatch, ...scopeParams, topK * 4) as Array<{ chunkId: string; rank: number }>;
        for (const r of ftsRows) {
          // Lower BM25 is better; convert to positive relevance score.
          const base = 10 + Math.max(0, -Number(r.rank ?? 0));
          scoreByChunkId.set(r.chunkId, (scoreByChunkId.get(r.chunkId) ?? 0) + base);
        }
      } catch {
        // Ignore FTS parse edge case and fall back to LIKE below.
      }
    }

    // 2. LIKE fallback/supplement for 2-char Chinese terms (e.g. 创新, 税收, 韧性)
    const likeTerms = shortTerms.length > 0 ? shortTerms : scoreByChunkId.size === 0 ? ftsTerms : [];
    for (const term of likeTerms.slice(0, 6)) {
      const pattern = `%${term}%`;
      const rows = this.db
        .prepare(
          `SELECT chunkId FROM chunks
           WHERE (text LIKE ? OR COALESCE(annotationComment, '') LIKE ?) ${scopeClause}
           LIMIT ?`
        )
        .all(pattern, pattern, ...scopeParams, topK * 2) as Array<{ chunkId: string }>;
      for (const r of rows) {
        scoreByChunkId.set(r.chunkId, (scoreByChunkId.get(r.chunkId) ?? 0) + 6);
      }
    }

    let candidateIds = Array.from(scoreByChunkId.keys());

    // Optional fallback for Type A prompts: if lexical query matched nothing inside selected items,
    // surface top representative chunks from ONLY the selected items so model can honestly refuse or cite.
    if (candidateIds.length === 0 && args.fallbackToSelectedRepresentative && scopedKeys && scopedKeys.length > 0) {
      const repRows = this.db
        .prepare(
          `SELECT chunkId FROM chunks
           WHERE itemKey IN (${scopedKeys.map(() => '?').join(',')})
           ORDER BY CASE sourceType WHEN 'annotation' THEN 0 WHEN 'note' THEN 1 WHEN 'pdf' THEN 2 WHEN 'abstract' THEN 3 ELSE 4 END,
                    COALESCE(pageNumber, 0) ASC
           LIMIT ?`
        )
        .all(...scopedKeys, topK) as Array<{ chunkId: string }>;
      for (const r of repRows) {
        scoreByChunkId.set(r.chunkId, 1);
      }
      candidateIds = repRows.map((r) => r.chunkId);
    }

    if (candidateIds.length === 0) {
      return { chunks: [], totalScannedItems };
    }

    const placeholders = candidateIds.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT chunkId, itemKey, attachmentKey, sourceType, pageNumber, pageLabel, charOffset, text, annotationComment
         FROM chunks WHERE chunkId IN (${placeholders})`
      )
      .all(...candidateIds) as Array<{
      chunkId: string;
      itemKey: string;
      attachmentKey: string | null;
      sourceType: ZoteroChunkSourceType;
      pageNumber: number | null;
      pageLabel: string | null;
      charOffset: number | null;
      text: string;
      annotationComment: string | null;
    }>;

    // Double-check strict scope in memory as defense-in-depth.
    const allowedSet = scopedKeys ? new Set(scopedKeys) : null;
    const itemCache = new Map<string, ZoteroItemRecord | null>();
    const getItemCached = (key: string): ZoteroItemRecord | null => {
      if (!itemCache.has(key)) itemCache.set(key, this.getItemByKey(key));
      return itemCache.get(key)!;
    };

    const SOURCE_BONUS: Record<ZoteroChunkSourceType, number> = {
      pdf: 3.0,
      annotation: 3.5,
      note: 2.0,
      abstract: 1.5,
      metadata: 0.2,
    };

    const ranked: ZoteroEvidenceChunk[] = rows
      .filter((r) => !allowedSet || allowedSet.has(r.itemKey))
      .map((r) => {
        const item = getItemCached(r.itemKey);
        const lowerText = `${r.text} ${r.annotationComment ?? ''}`.toLowerCase();
        let termBonus = 0;
        for (const t of terms) {
          if (lowerText.includes(t.toLowerCase())) termBonus += 1.5;
        }
        const score = Number(
          ((scoreByChunkId.get(r.chunkId) ?? 0) + termBonus + (SOURCE_BONUS[r.sourceType] ?? 0)).toFixed(3)
        );
        return {
          chunkId: r.chunkId,
          itemKey: r.itemKey,
          ...(r.attachmentKey ? { attachmentKey: r.attachmentKey } : {}),
          sourceType: r.sourceType,
          ...(r.pageNumber !== null ? { pageNumber: r.pageNumber } : {}),
          ...(r.pageLabel ? { pageLabel: r.pageLabel } : {}),
          ...(r.charOffset !== null ? { charOffset: r.charOffset } : {}),
          text: r.text,
          score,
          ...(r.annotationComment ? { annotationComment: r.annotationComment } : {}),
          ...(item
            ? {
                itemTitle: item.title,
                authorsLabel: formatAuthorsLabel(item),
                ...(item.year ? { year: item.year } : {}),
                ...(item.doi ? { doi: item.doi } : {}),
              }
            : {}),
        };
      })
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
      .slice(0, topK);

    return { chunks: ranked, totalScannedItems };
  }

  resolveCitations(args: CitationResolveArgs): CitationResolveResult {
    const items = this.getItemsByKeys(args.itemKeys);
    const foundKeys = new Set(items.map((i) => i.key));
    const missingItemKeys = args.itemKeys.filter((k) => !foundKeys.has(k));
    const evidence: Record<string, ZoteroEvidenceChunk[]> = {};
    for (const item of items) {
      const detail = this.getItemDetail(item.key);
      evidence[item.key] = detail.chunks.slice(0, 6);
    }
    return { items, evidence, missingItemKeys };
  }

  formatBibliography(args: BibliographyFormatArgs): BibliographyFormatResult {
    const items = this.getItemsByKeys(args.itemKeys);
    const ordered = orderAndFormatBibliography(
      items,
      args.citationStyle as CitationStyle,
      args.pageLabels
    );
    return {
      style: args.citationStyle,
      inlineLabels: ordered.inlineLabels,
      entries: ordered.entries.map((e) => ({
        itemKey: e.itemKey,
        index: e.index,
        marker: e.marker,
        text: e.text,
      })),
    };
  }
}
