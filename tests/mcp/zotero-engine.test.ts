import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { detectZoteroDataDir, ZoteroEngine } from '../../src/mcp/zotero-engine';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * Create a realistic WAL-mode Zotero SQLite fixture leaving recent rows in `-wal`
 * to prove our snapshot copier safely replays WAL without touching the source DB.
 */
function createSyntheticWalZotero(zoteroDir: string): { openWriter: DatabaseSync } {
  fs.mkdirSync(zoteroDir, { recursive: true });
  const dbPath = path.join(zoteroDir, 'zotero.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA wal_autocheckpoint = 0;

    CREATE TABLE itemTypes (itemTypeID INTEGER PRIMARY KEY, typeName TEXT);
    CREATE TABLE fieldsCombined (fieldID INTEGER PRIMARY KEY, fieldName TEXT);
    CREATE TABLE creatorTypes (creatorTypeID INTEGER PRIMARY KEY, creatorType TEXT);
    CREATE TABLE collections (
      collectionID INTEGER PRIMARY KEY,
      collectionName TEXT,
      parentCollectionID INTEGER,
      key TEXT
    );
    CREATE TABLE deletedCollections (collectionID INTEGER PRIMARY KEY);
    CREATE TABLE items (itemID INTEGER PRIMARY KEY, itemTypeID INTEGER, key TEXT);
    CREATE TABLE deletedItems (itemID INTEGER PRIMARY KEY);
    CREATE TABLE itemDataValues (valueID INTEGER PRIMARY KEY, value TEXT);
    CREATE TABLE itemData (itemID INTEGER, fieldID INTEGER, valueID INTEGER);
    CREATE TABLE creators (creatorID INTEGER PRIMARY KEY, firstName TEXT, lastName TEXT, fieldMode INTEGER);
    CREATE TABLE itemCreators (itemID INTEGER, creatorID INTEGER, creatorTypeID INTEGER, orderIndex INTEGER);
    CREATE TABLE collectionItems (collectionID INTEGER, itemID INTEGER);
    CREATE TABLE itemAttachments (itemID INTEGER PRIMARY KEY, parentItemID INTEGER, linkMode INTEGER, contentType TEXT, path TEXT);
    CREATE TABLE itemNotes (itemID INTEGER PRIMARY KEY, parentItemID INTEGER, note TEXT);
    CREATE TABLE itemAnnotations (
      itemID INTEGER PRIMARY KEY,
      parentItemID INTEGER,
      annotationText TEXT,
      annotationComment TEXT,
      annotationPageLabel TEXT
    );

    INSERT INTO itemTypes VALUES (1, 'journalArticle'), (2, 'attachment'), (3, 'note'), (4, 'annotation'), (5, 'book');
    INSERT INTO fieldsCombined VALUES
      (1, 'title'), (2, 'date'), (3, 'publicationTitle'), (4, 'volume'),
      (5, 'issue'), (6, 'pages'), (7, 'DOI'), (8, 'abstractNote'), (9, 'language'), (10, 'publisher'), (11, 'place');
    INSERT INTO creatorTypes VALUES (1, 'author'), (2, 'translator');

    INSERT INTO collections VALUES
      (1, '数字经济', NULL, 'COLL_ROOT'),
      (2, '绿色创新', 1, 'COLL_CHILD'),
      (3, '已删除合集', NULL, 'COLL_DEL');
    INSERT INTO deletedCollections VALUES (3);

    -- Item 1: Chinese paper (selected in tests)
    INSERT INTO items VALUES (1, 1, 'ITEM_ZH');
    INSERT INTO itemDataValues VALUES
      (1, '数字化转型与企业绿色技术创新研究'),
      (2, '2024-03-15'),
      (3, '经济研究'),
      (4, '59'),
      (5, '3'),
      (6, '45-62'),
      (7, '10.1234/er.2024.001'),
      (8, '本文基于中国上市企业面板数据，验证数字化转型通过降低融资约束显著促进绿色技术创新。'),
      (9, 'zh-CN');
    INSERT INTO itemData VALUES (1,1,1),(1,2,2),(1,3,3),(1,4,4),(1,5,5),(1,6,6),(1,7,7),(1,8,8),(1,9,9);
    INSERT INTO creators VALUES (1, '三', '张', 0), (2, '四', '李', 0);
    INSERT INTO itemCreators VALUES (1,1,1,0),(1,2,1,1);
    INSERT INTO collectionItems VALUES (2, 1);

    -- Attachment + Annotation + Note for Item 1
    INSERT INTO items VALUES (10, 2, 'ATT_ZH'), (11, 3, 'NOTE_ZH'), (12, 4, 'ANN_ZH');
    INSERT INTO itemAttachments VALUES (10, 1, 0, 'application/pdf', 'storage:paper_zh.pdf');
    INSERT INTO itemNotes VALUES (11, 1, '<p>核心结论：<strong>绿色专利申请量</strong>显著提升。</p>');
    INSERT INTO itemAnnotations VALUES (12, 10, '融资约束缓解是关键中介传导渠道，尤其在民营企业中更为突出。', '可用于机制检验部分', '12');

    -- Item 2: Unselected English paper (must NEVER leak when scoped to ITEM_ZH!)
    INSERT INTO items VALUES (2, 1, 'ITEM_EN');
    INSERT INTO itemDataValues VALUES
      (20, 'Carbon Pricing and Quantum Manufacturing'),
      (21, '2023'),
      (22, 'Journal of Finance'),
      (23, 'Secret unselected corpus token: 量子碳定价独家结论.');
    INSERT INTO itemData VALUES (2,1,20),(2,2,21),(2,3,22),(2,8,23);
    INSERT INTO creators VALUES (3, 'John', 'Smith', 0);
    INSERT INTO itemCreators VALUES (2,3,1,0);
    INSERT INTO collectionItems VALUES (1, 2);

    -- Item 3: Deleted item (must be filtered out!)
    INSERT INTO items VALUES (3, 5, 'ITEM_DELETED');
    INSERT INTO itemDataValues VALUES (30, '被删除文献');
    INSERT INTO itemData VALUES (3,1,30);
    INSERT INTO deletedItems VALUES (3);
  `);

  // Force an extra WAL-only write (keep connection open without checkpointing!).
  db.exec(`
    INSERT INTO itemDataValues VALUES (40, '人工智能赋能供应链韧性最新批注');
    INSERT INTO items VALUES (13, 3, 'NOTE_WAL');
    INSERT INTO itemNotes VALUES (13, 1, '<p>人工智能赋能供应链韧性最新批注</p>');
  `);

  return { openWriter: db };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('ZoteroEngine (WAL-safe snapshot + FTS5 trigram + strict scope)', () => {
  it('detects manual override dir cleanly', () => {
    const zdir = makeTempDir('pw-zot-override-');
    fs.writeFileSync(path.join(zdir, 'zotero.sqlite'), '');
    const detected = detectZoteroDataDir(zdir);
    expect(detected.source).toBe('override');
    expect(detected.dataDir).toBe(path.resolve(zdir));
  });

  it('copies WAL+SHM snapshot, filters deleted items/collections, parses notes/annotations, and enforces strict scope', async () => {
    const zoteroDir = makeTempDir('pw-zot-wal-');
    const dataDir = makeTempDir('pw-zot-data-');
    const { openWriter } = createSyntheticWalZotero(zoteroDir);

    const engine = new ZoteroEngine({ dataDir, overrideDir: zoteroDir });
    try {
      // Confirm WAL file actually exists before syncing.
      expect(fs.existsSync(path.join(zoteroDir, 'zotero.sqlite-wal'))).toBe(true);

      const status = await engine.sync();
      expect(status.found).toBe(true);
      expect(status.collectionCount).toBe(2); // Deleted collection filtered out
      expect(status.itemCount).toBe(2); // Deleted item filtered out
      expect(status.indexedChunkCount).toBeGreaterThanOrEqual(5);

      // Verify nested collection tree
      const tree = engine.getTree();
      expect(tree.collections).toHaveLength(1);
      expect(tree.collections[0]!.name).toBe('数字经济');
      expect(tree.collections[0]!.totalItemCount).toBe(2); // includes child item
      expect(tree.collections[0]!.children[0]!.name).toBe('绿色创新');
      expect(tree.collections[0]!.children[0]!.itemKeys).toEqual(['ITEM_ZH']);

      // Verify uncommitted WAL note was read cleanly!
      const walSearch = engine.searchChunks({
        query: '人工智能赋能供应链韧性',
        itemKeys: ['ITEM_ZH'],
        topK: 5,
      });
      expect(walSearch.chunks.length).toBeGreaterThanOrEqual(1);
      expect(walSearch.chunks.some((c) => c.text.includes('供应链韧性'))).toBe(true);

      // Verify 2-char Chinese LIKE fallback works ("韧性", "创新")
      const shortZh = engine.searchChunks({
        query: '韧性',
        itemKeys: ['ITEM_ZH'],
        topK: 5,
      });
      expect(shortZh.chunks.length).toBeGreaterThanOrEqual(1);

      // Verify annotation page label & comment preserved
      const detail = engine.getItemDetail('ITEM_ZH');
      expect(detail.item?.hasAnnotations).toBe(true);
      expect(detail.item?.hasNotes).toBe(true);
      const ann = detail.chunks.find((c) => c.sourceType === 'annotation');
      expect(ann?.pageLabel).toBe('p.12');
      expect(ann?.annotationComment).toContain('机制检验');

      // Verify STRICT scope isolation: ITEM_EN secret token must NEVER leak when scoped to ITEM_ZH!
      const isolated = engine.searchChunks({
        query: '量子碳定价独家结论',
        itemKeys: ['ITEM_ZH'],
        topK: 10,
      });
      expect(isolated.chunks.every((c) => c.itemKey === 'ITEM_ZH')).toBe(true);
      expect(isolated.chunks.some((c) => c.text.includes('量子碳定价'))).toBe(false);

      // Verify empty selection scope returns nothing immediately
      const emptyScope = engine.searchChunks({
        query: '绿色技术创新',
        itemKeys: [],
        topK: 10,
      });
      expect(emptyScope.chunks).toEqual([]);
      expect(emptyScope.totalScannedItems).toBe(0);

      // Verify GB/T 7714 formatting from SQLite metadata only
      const bib = engine.formatBibliography({
        itemKeys: ['ITEM_ZH', 'ITEM_EN'],
        citationStyle: 'sequential',
      });
      expect(bib.entries).toHaveLength(2);
      expect(bib.entries[0]!.text).toContain('[1]');
      expect(bib.entries[0]!.text).toContain('经济研究');
      expect(bib.entries[0]!.text).toContain('[J]');
    } finally {
      engine.close();
      openWriter.close();
    }
  });
});
