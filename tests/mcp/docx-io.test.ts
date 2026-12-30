import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect, it } from 'vitest';
import { exportDocxFile, importDocxFile } from '../../src/mcp/docx-io';
import { latexToOmml } from '../../src/mcp/omml';
import { ProjectStore } from '../../src/mcp/project-store';
import { ZoteroEngine } from '../../src/mcp/zotero-engine';
import type { DocumentJson, ZoteroItemRecord } from '../../src/shared/types';
import { DatabaseSync } from 'node:sqlite';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function seedIndexedItem(indexDbPath: string, item: ZoteroItemRecord): void {
  const db = new DatabaseSync(indexDbPath);
  try {
    db.prepare(
      `INSERT OR REPLACE INTO items(itemKey, itemType, title, year, hasNotes, hasAnnotations, indexedChunkCount, json)
       VALUES (?, ?, ?, ?, 0, 0, 0, ?)`
    ).run(item.key, item.itemType, item.title, item.year ?? null, JSON.stringify(item));
  } finally {
    db.close();
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('OMML converter', () => {
  it('converts LaTeX to valid Word m:oMath XML and falls back safely on invalid syntax', () => {
    const ok = latexToOmml('E = mc^2 + \\frac{1}{n}\\sum_{i=1}^n x_i', true);
    expect(ok.ok).toBe(true);
    expect(ok.ommlXml).toContain('<m:oMath');
    expect(ok.ommlXml).toContain('xmlns:m=');

    const bad = latexToOmml('\\unknownMacroFooBar{1', false);
    expect(bad.ok).toBe(false);
    expect(bad.fallbackText).toBe('$\\unknownMacroFooBar{1$');
  });
});

describe('DOCX export & re-import round-trip', () => {
  it('exports A4 Chinese academic layout with native m:oMath formulas, tables, lists, and GB/T 7714 bibliography, then re-imports cleanly', async () => {
    const dataDir = makeTempDir('pw-docx-');
    const store = new ProjectStore(dataDir);
    const zotero = new ZoteroEngine({ dataDir });

    try {
      const zhItem: ZoteroItemRecord = {
        key: 'Z1',
        itemType: 'journalArticle',
        title: '数字化转型对企业绿色创新的影响',
        authors: [
          { firstName: '三', lastName: '张', creatorType: 'author' },
          { firstName: '四', lastName: '李', creatorType: 'author' },
        ],
        year: '2024',
        publication: '管理世界',
        volume: '40',
        issue: '5',
        pages: '112-130',
        language: 'zh-CN',
        collectionKeys: [],
        attachments: [],
        indexedChunkCount: 0,
        hasNotes: false,
        hasAnnotations: false,
      };
      const enItem: ZoteroItemRecord = {
        key: 'E1',
        itemType: 'journalArticle',
        title: 'Green Innovation and Firm Value',
        authors: [{ firstName: 'Jane', lastName: 'Doe', creatorType: 'author' }],
        year: '2023',
        publication: 'American Economic Review',
        volume: '113',
        issue: '2',
        pages: '50-80',
        language: 'en',
        collectionKeys: [],
        attachments: [],
        indexedChunkCount: 0,
        hasNotes: false,
        hasAnnotations: false,
      };
      seedIndexedItem(zotero.indexDbPath, zhItem);
      seedIndexedItem(zotero.indexDbPath, enItem);

      const proj = store.createProject({ name: '导出往返测试', citationStyle: 'sequential', template: 'blank' });
      const richDoc: DocumentJson = {
        type: 'doc',
        content: [
          { type: 'heading', attrs: { level: 1, textAlign: 'center' }, content: [{ type: 'text', text: '绿色技术创新实证研究' }] },
          { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '一、研究背景' }] },
          {
            type: 'paragraph',
            attrs: { firstLineIndent: true },
            content: [
              { type: 'text', text: '既有研究表明数字化转型显著提升了企业绿色专利产出' },
              { type: 'citation', attrs: { itemKey: 'Z1' } },
              { type: 'text', text: '，并且这一效应在国际样本中同样显著' },
              { type: 'citation', attrs: { itemKey: 'E1' } },
              { type: 'text', text: '。行内公式为 ' },
              { type: 'mathInline', attrs: { latex: '\\alpha + \\beta_1 x' } },
              { type: 'text', text: '。' },
            ],
          },
          { type: 'mathBlock', attrs: { latex: 'Y_{it} = \\alpha_0 + \\frac{\\beta_1}{n} X_{it} + \\varepsilon_{it}' } },
          {
            type: 'bulletList',
            content: [
              { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '要点一：制度环境优化' }] }] },
              { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '要点二：融资约束缓解' }] }] },
            ],
          },
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [
                  { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '指标' }] }] },
                  { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '均值' }] }] },
                ],
              },
              {
                type: 'tableRow',
                content: [
                  { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Green' }] }] },
                  { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '1.25' }] }] },
                ],
              },
            ],
          },
        ],
      };
      store.saveDocument({ projectId: proj.id, content: richDoc });

      const exported = await exportDocxFile(store, zotero, {
        projectId: proj.id,
        includeBibliography: true,
      });
      expect(fs.existsSync(exported.filePath)).toBe(true);
      expect(exported.byteSize).toBeGreaterThan(2000);
      expect(exported.formulaCount).toBe(2);
      expect(exported.ommlConvertedCount).toBe(2);
      expect(exported.ommlFallbackCount).toBe(0);
      expect(exported.citationCount).toBe(2);

      // Inspect raw word/document.xml inside .docx zip
      const zip = await JSZip.loadAsync(fs.readFileSync(exported.filePath));
      const docXml = await zip.file('word/document.xml')!.async('string');
      expect(docXml).toContain('<m:oMath');
      expect(docXml).toContain('11906'); // A4 width
      expect(docXml).toContain('16838'); // A4 height
      expect(docXml).toContain('SimSun');
      expect(docXml).toContain('SimHei');
      expect(docXml).toContain('Times New Roman');
      expect(docXml).toContain('w:firstLine="480"');
      expect(docXml).toContain('参考文献');
      expect(docXml).toContain('管理世界');
      expect(docXml).toContain('American Economic Review');

      // Re-import into a second project and verify headings, text, list, and table survive!
      const proj2 = store.createProject({ name: '导入目标', template: 'blank' });
      const imported = await importDocxFile(store, {
        projectId: proj2.id,
        filePath: exported.filePath,
        replaceDocument: true,
      });
      expect(imported.completed).toBe(true);
      expect(imported.wordCount).toBeGreaterThan(40);
      const blocks = imported.content?.content ?? [];
      expect(blocks.some((b) => b.type === 'heading' && JSON.stringify(b).includes('绿色技术创新实证研究'))).toBe(true);
      expect(blocks.some((b) => b.type === 'table' && JSON.stringify(b).includes('1.25'))).toBe(true);
      expect(blocks.some((b) => b.type === 'heading' && JSON.stringify(b).includes('参考文献'))).toBe(true);
    } finally {
      zotero.close();
    }
  });
});
