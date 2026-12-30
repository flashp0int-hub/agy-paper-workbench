import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  countDocumentWords,
  extractCitationNodes,
  extractOutline,
  ProjectStore,
} from '../../src/mcp/project-store';
import type { DocumentJson, StyleDNA } from '../../src/shared/types';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-store-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('ProjectStore', () => {
  it('initializes default Chinese academic starter document and supports multi-paper CRUD', () => {
    const store = new ProjectStore(makeTempDir());
    const first = store.ensureActiveProject();
    expect(first.name).toContain('示例论文');
    expect(first.wordCount).toBeGreaterThan(100);
    expect(first.citationStyle).toBe('sequential');

    const doc = store.loadDocument(first.id);
    expect(doc.outline?.length).toBeGreaterThanOrEqual(4);
    expect(doc.outline?.[0]?.level).toBe(1);

    const second = store.createProject({
      name: '第二篇论文',
      citationStyle: 'author-year',
      template: 'blank',
    });
    expect(store.listProjects()).toHaveLength(2);
    expect(store.getSettings().lastProjectId).toBe(second.id);

    const updated = store.updateProject(second.id, {
      name: '第二篇论文（修订）',
      selectedZoteroItemKeys: ['ITEM1', 'ITEM2'],
      theme: { mode: 'host', paperTint: 'dark' },
    });
    expect(updated.name).toBe('第二篇论文（修订）');
    expect(updated.selectedZoteroItemKeys).toEqual(['ITEM1', 'ITEM2']);
    expect(updated.theme.paperTint).toBe('dark');

    store.switchProject(first.id);
    expect(store.getSettings().lastProjectId).toBe(first.id);

    const del = store.deleteProject(second.id);
    expect(del.deleted).toBe(true);
    expect(store.listProjects()).toHaveLength(1);
  });

  it('prunes snapshots to rolling 20 and backs up current content before restore', () => {
    const store = new ProjectStore(makeTempDir());
    const proj = store.createProject({ name: '快照测试', template: 'blank' });

    for (let i = 1; i <= 25; i++) {
      const content: DocumentJson = {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: `第 ${i} 版内容` }],
          },
        ],
      };
      store.saveDocument({
        projectId: proj.id,
        content,
        createSnapshot: true,
        snapshotReason: `快照 ${i}`,
      });
    }

    const snaps = store.listSnapshots(proj.id);
    expect(snaps).toHaveLength(20);

    const oldestKept = snaps[snaps.length - 1]!;
    const restored = store.restoreSnapshot(proj.id, oldestKept.id);
    expect(JSON.stringify(restored.content)).toContain('第 6 版内容');
    expect(store.listSnapshots(proj.id)).toHaveLength(20);
  });

  it('extracts outline, citations, word count, styles, and chat view entries', () => {
    const doc: DocumentJson = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '题目' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '中文学术测试 ' },
            { type: 'citation', attrs: { itemKey: 'K1', pageLabel: 'p.12' } },
            { type: 'text', text: ' empirical analysis.' },
          ],
        },
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '第一节' }] },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: '这里是第一节的正文。' }],
        },
      ],
    };

    expect(extractOutline(doc).map((o) => `${o.level}:${o.text}`)).toEqual(['1:题目', '2:第一节']);
    expect(extractCitationNodes(doc)).toEqual([{ itemKey: 'K1', pageLabel: 'p.12' }]);
    expect(countDocumentWords(doc)).toBe(22); // 2 + 6 + 3 + 9 CJK chars + 2 English words

    const store = new ProjectStore(makeTempDir());
    const proj = store.createProject({ name: '文风测试', template: 'blank' });
    const style: StyleDNA = {
      id: 'st_global_1',
      name: '经济研究范式',
      scope: 'global',
      createdAt: '',
      updatedAt: '',
      samples: [],
      stats: {
        sentenceCount: 10,
        clauseCount: 24,
        charCount: 300,
        paragraphCount: 3,
        meanSentenceLen: 30,
        medianSentenceLen: 28,
        p90SentenceLen: 46,
        meanClauseLen: 12.5,
        shortRatio: 0.2,
        mediumRatio: 0.5,
        longRatio: 0.3,
        alternationScore: 0.7,
        discourseMarkers: [{ word: '旨在', count: 3 }],
        perspectiveStats: {
          firstPersonSingular: 0,
          firstPersonPluralOrPaper: 2,
          impersonalRatio: 0.8,
        },
      },
      lexicalPreferences: ['旨在', '据此'],
      lexicalAvoidances: ['众所周知'],
      rhythmRules: ['短长交替'],
      reasoningChain: ['问题引入', '机制推演', '实证检验'],
    };
    store.saveStyle(style);
    store.saveStyle({ ...style, id: 'st_proj_1', scope: 'project', projectId: proj.id });

    const listed = store.listStyles(proj.id);
    expect(listed.globalStyles).toHaveLength(1);
    expect(listed.projectStyles).toHaveLength(1);
    expect(store.getStyleById('st_proj_1', proj.id)?.scope).toBe('project');
    expect(store.deleteStyle('st_global_1', 'global')).toBe(true);
    expect(store.listStyles(proj.id).globalStyles).toHaveLength(0);

    store.saveChatView(proj.id, [
      { id: 'c1', createdAt: new Date().toISOString(), mode: 'library', prompt: '你好' },
    ]);
    expect(store.loadChatView(proj.id)).toHaveLength(1);
  });
});
