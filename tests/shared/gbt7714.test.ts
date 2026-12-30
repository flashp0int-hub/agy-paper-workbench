import { describe, expect, it } from 'vitest';
import {
  compressSequenceNumbers,
  formatAuthorsLabel,
  formatBibliographyAuthorList,
  formatBibliographyEntry,
  formatCitationGroup,
  formatInlineCitation,
  getDocTypeCode,
  isChineseItem,
  orderAndFormatBibliography,
} from '../../src/shared/gbt7714';
import type { ZoteroItemRecord } from '../../src/shared/types';

const zhJournal4Authors: ZoteroItemRecord = {
  key: 'ZH1',
  itemType: 'journalArticle',
  title: '数字金融与企业全要素生产率研究',
  authors: [
    { lastName: '张', firstName: '三', creatorType: 'author' },
    { lastName: '李', firstName: '四', creatorType: 'author' },
    { lastName: '王', firstName: '五', creatorType: 'author' },
    { lastName: '赵', firstName: '六', creatorType: 'author' },
  ],
  year: '2024',
  publication: '经济研究',
  volume: '59',
  issue: '3',
  pages: '45-62',
  doi: 'https://doi.org/10.1234/er.2024.03',
  collectionKeys: [],
  attachments: [],
  indexedChunkCount: 0,
  hasNotes: false,
  hasAnnotations: false,
};

const enJournal3Authors: ZoteroItemRecord = {
  key: 'EN1',
  itemType: 'journalArticle',
  title: 'Attention Is All You Need',
  authors: [
    { lastName: 'Vaswani', firstName: 'Ashish', creatorType: 'author' },
    { lastName: 'Shazeer', firstName: 'Noam', creatorType: 'author' },
    { lastName: 'Parmar', firstName: 'Niki', creatorType: 'author' },
  ],
  year: '2017',
  publication: 'Advances in Neural Information Processing Systems',
  volume: '30',
  pages: '5998-6008',
  language: 'en-US',
  collectionKeys: [],
  attachments: [],
  indexedChunkCount: 0,
  hasNotes: false,
  hasAnnotations: false,
};

const enJournal4Authors: ZoteroItemRecord = {
  key: 'EN2',
  itemType: 'journalArticle',
  title: 'Language Models are Few-Shot Learners',
  authors: [
    { lastName: 'Brown', firstName: 'Tom B.', creatorType: 'author' },
    { lastName: 'Mann', firstName: 'Benjamin', creatorType: 'author' },
    { lastName: 'Ryder', firstName: 'Nick', creatorType: 'author' },
    { lastName: 'Subbiah', firstName: 'Melanie', creatorType: 'author' },
  ],
  year: '2020',
  publication: 'NeurIPS',
  volume: '33',
  pages: '1877-1901',
  collectionKeys: [],
  attachments: [],
  indexedChunkCount: 0,
  hasNotes: false,
  hasAnnotations: false,
};

const zhBook: ZoteroItemRecord = {
  key: 'BK1',
  itemType: 'book',
  title: '计量经济学导论',
  authors: [{ lastName: '陈', firstName: '明', creatorType: 'author' }],
  year: '2022',
  place: '北京',
  publisher: '北京大学出版社',
  pages: '120-135',
  collectionKeys: [],
  attachments: [],
  indexedChunkCount: 0,
  hasNotes: false,
  hasAnnotations: false,
};

const confPaper: ZoteroItemRecord = {
  key: 'CF1',
  itemType: 'conferencePaper',
  title: 'Grounded Academic Writing Systems',
  authors: [
    { lastName: 'Smith', firstName: 'Alice', creatorType: 'author' },
    { lastName: 'Jones', firstName: 'Bob', creatorType: 'author' },
  ],
  year: '2023',
  conferenceName: 'Proceedings of ACL',
  place: 'Toronto',
  publisher: 'ACL',
  pages: '100-112',
  collectionKeys: [],
  attachments: [],
  indexedChunkCount: 0,
  hasNotes: false,
  hasAnnotations: false,
};

const thesisItem: ZoteroItemRecord = {
  key: 'TH1',
  itemType: 'thesis',
  title: '中文学术写作风格建模研究',
  authors: [{ lastName: '刘', firstName: '晓', creatorType: 'author' }],
  year: '2024',
  place: '上海',
  publisher: '复旦大学',
  collectionKeys: [],
  attachments: [],
  indexedChunkCount: 0,
  hasNotes: false,
  hasAnnotations: false,
};

const reportItem: ZoteroItemRecord = {
  key: 'RP1',
  itemType: 'report',
  title: '人工智能产业年度观察报告',
  authors: [{ name: '国家发展研究中心', creatorType: 'author' }],
  year: '2025',
  place: '北京',
  publisher: '研究出版社',
  collectionKeys: [],
  attachments: [],
  indexedChunkCount: 0,
  hasNotes: false,
  hasAnnotations: false,
};

const webItem: ZoteroItemRecord = {
  key: 'WB1',
  itemType: 'webpage',
  title: 'GB/T 7714-2015 信息与文献 参考文献著录规则',
  authors: [{ name: '国家标准化管理委员会', creatorType: 'author' }],
  year: '2015',
  accessDate: '2026-12-29',
  url: 'https://openstd.samr.gov.cn/',
  collectionKeys: [],
  attachments: [],
  indexedChunkCount: 0,
  hasNotes: false,
  hasAnnotations: false,
};

describe('gbt7714 formatter', () => {
  it('detects Chinese vs English items and document type codes', () => {
    expect(isChineseItem(zhJournal4Authors)).toBe(true);
    expect(isChineseItem(enJournal3Authors)).toBe(false);
    expect(getDocTypeCode('journalArticle')).toBe('[J]');
    expect(getDocTypeCode('book')).toBe('[M]');
    expect(getDocTypeCode('conferencePaper')).toBe('[C]');
    expect(getDocTypeCode('thesis')).toBe('[D]');
    expect(getDocTypeCode('report')).toBe('[R]');
    expect(getDocTypeCode('webpage')).toBe('[EB/OL]');
  });

  it('formats sequential ranges accurately', () => {
    expect(compressSequenceNumbers([1])).toBe('[1]');
    expect(compressSequenceNumbers([2, 3, 4])).toBe('[2-4]');
    expect(compressSequenceNumbers([1, 2])).toBe('[1,2]');
    expect(compressSequenceNumbers([5, 1, 3, 2, 7, 2])).toBe('[1-3,5,7]');
  });

  it('formats author labels and bibliography author lists with 等 / et al.', () => {
    expect(formatAuthorsLabel(zhJournal4Authors)).toBe('张三等');
    expect(formatAuthorsLabel(enJournal4Authors)).toBe('Brown et al.');
    expect(formatAuthorsLabel(confPaper)).toBe('Smith & Jones');
    expect(formatBibliographyAuthorList(zhJournal4Authors)).toBe('张三, 李四, 王五, 等');
    expect(formatBibliographyAuthorList(enJournal4Authors)).toBe(
      'BROWN T B, MANN B, RYDER N, et al'
    );
    expect(formatBibliographyAuthorList(enJournal3Authors)).toBe(
      'VASWANI A, SHAZEER N, PARMAR N'
    );
  });

  it('formats inline citations in both sequential and author-year styles', () => {
    expect(formatInlineCitation(zhJournal4Authors, 'sequential', { sequenceNumber: 3 })).toBe(
      '[3]'
    );
    expect(
      formatInlineCitation(zhJournal4Authors, 'author-year', { pageLabel: '12' })
    ).toBe('(张三等, 2024, p.12)');
    expect(formatInlineCitation(enJournal4Authors, 'author-year')).toBe(
      '(Brown et al., 2020)'
    );
    expect(
      formatCitationGroup(
        [
          { item: zhJournal4Authors, sequenceNumber: 2 },
          { item: zhBook, sequenceNumber: 3 },
          { item: thesisItem, sequenceNumber: 4 },
        ],
        'sequential'
      )
    ).toBe('[2-4]');
    expect(
      formatCitationGroup([{ item: zhBook }, { item: enJournal4Authors }], 'author-year')
    ).toBe('(陈明, 2022; Brown et al., 2020)');
  });

  it('formats bibliography entries across [J]/[M]/[C]/[D]/[R]/[EB/OL]', () => {
    expect(formatBibliographyEntry(zhJournal4Authors)).toBe(
      '张三, 李四, 王五, 等. 数字金融与企业全要素生产率研究[J]. 经济研究, 2024, 59(3): 45-62. DOI:10.1234/er.2024.03.'
    );
    expect(formatBibliographyEntry(zhBook)).toBe(
      '陈明. 计量经济学导论[M]. 北京: 北京大学出版社, 2022: 120-135.'
    );
    expect(formatBibliographyEntry(confPaper)).toBe(
      'SMITH A, JONES B. Grounded Academic Writing Systems[C]//Proceedings of ACL. Toronto: ACL, 2023: 100-112.'
    );
    expect(formatBibliographyEntry(thesisItem)).toBe(
      '刘晓. 中文学术写作风格建模研究[D]. 上海: 复旦大学, 2024.'
    );
    expect(formatBibliographyEntry(reportItem)).toBe(
      '国家发展研究中心. 人工智能产业年度观察报告[R]. 北京: 研究出版社, 2025.'
    );
    expect(formatBibliographyEntry(webItem)).toBe(
      '国家标准化管理委员会. GB/T 7714-2015 信息与文献 参考文献著录规则[EB/OL]. (2015)[2026-12-29]. https://openstd.samr.gov.cn/.'
    );
  });

  it('orders sequential by appearance and author-year with Chinese-first mixed sorting + disambiguation', () => {
    const zhSameYearA: ZoteroItemRecord = { ...zhBook, key: 'BK1', title: '甲研究' };
    const zhSameYearB: ZoteroItemRecord = { ...zhBook, key: 'BK2', title: '乙研究' };

    const seq = orderAndFormatBibliography([enJournal3Authors, zhJournal4Authors, enJournal3Authors], 'sequential');
    expect(seq.entries.map((e) => e.itemKey)).toEqual(['EN1', 'ZH1']);
    expect(seq.inlineLabels['EN1']).toBe('[1]');
    expect(seq.inlineLabels['ZH1']).toBe('[2]');

    const ay = orderAndFormatBibliography(
      [enJournal4Authors, zhSameYearB, zhSameYearA, zhJournal4Authors],
      'author-year'
    );
    // Chinese items appear before English items in mixed author-year lists
    expect(ay.entries[ay.entries.length - 1]!.itemKey).toBe('EN2');
    expect(ay.inlineLabels['BK1']).toBe('(陈明, 2022a)');
    expect(ay.inlineLabels['BK2']).toBe('(陈明, 2022b)');
  });
});
