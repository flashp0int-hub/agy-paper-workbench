import {
  DEFAULT_MODEL_CATALOG,
  DEFAULT_MODEL_ID,
  DEFAULT_THEME_CONFIG,
  type AiJobRequest,
  type AiJobStatus,
  type ChatViewEntry,
  type DocumentJson,
  type DocumentState,
  type GlobalSettings,
  type OpenWorkbenchResult,
  type ProjectMeta,
  type ResolvedCitation,
  type StyleDNA,
  type StyleExtractJobStatus,
  type ZoteroCollectionNode,
  type ZoteroEvidenceChunk,
  type ZoteroItemRecord,
  type ZoteroStatus,
} from '../../shared/types';
import { formatAuthorsLabel, formatBibliographyEntry } from '../../shared/gbt7714';
import { countAcademicWords, extractOutline, extractPlainText } from './doc-helpers';

const MOCK_ZOTERO_ITEMS: ZoteroItemRecord[] = [
  {
    key: 'ZHANG2024',
    itemType: 'journalArticle',
    title: '新型数字基础设施、要素配置效率与区域新质生产力跃升',
    authors: [
      { lastName: '张', firstName: '明远', creatorType: 'author' },
      { lastName: '陈', firstName: '思齐', creatorType: 'author' },
      { lastName: '林', firstName: '知夏', creatorType: 'author' },
    ],
    year: '2024',
    publication: '经济研究',
    volume: '59',
    issue: '4',
    pages: '45-63',
    doi: '10.1234/jjyj.2024.04.003',
    language: 'zh-CN',
    abstractNote:
      '本文基于2012—2022年中国283个地级市面板数据，系统检验新型数字基础设施对区域新质生产力的赋能机制与空间溢出效应。',
    collectionKeys: ['COL_DIGITAL'],
    attachments: [
      {
        key: 'ATT_ZHANG',
        contentType: 'application/pdf',
        path: 'storage/ATT_ZHANG/zhang2024.pdf',
        title: '全文 PDF',
        exists: true,
      },
    ],
    indexedChunkCount: 42,
    hasNotes: true,
    hasAnnotations: true,
  },
  {
    key: 'LI2023',
    itemType: 'journalArticle',
    title: '算力网络建设与制造业全要素生产率——来自国家枢纽节点的准自然实验',
    authors: [{ lastName: '李', firstName: '衡', creatorType: 'author' }],
    year: '2023',
    publication: '中国工业经济',
    volume: '40',
    issue: '11',
    pages: '78-96',
    doi: '10.19581/j.cnki.ciejournal.2023.11.005',
    language: 'zh-CN',
    abstractNote:
      '利用“东数西算”工程设立国家算力枢纽节点作为外生冲击，识别算力资源跨域配置对企业技术效率的影响。',
    collectionKeys: ['COL_DIGITAL'],
    attachments: [
      {
        key: 'ATT_LI',
        contentType: 'application/pdf',
        path: 'storage/ATT_LI/li2023.pdf',
        title: '全文 PDF',
        exists: true,
      },
    ],
    indexedChunkCount: 38,
    hasNotes: false,
    hasAnnotations: true,
  },
  {
    key: 'WANG2024',
    itemType: 'journalArticle',
    title: '数据要素市场化配置、研发协同与区域创新韧性',
    authors: [
      { lastName: '王', firstName: '晓华', creatorType: 'author' },
      { lastName: '赵', firstName: '立言', creatorType: 'author' },
      { lastName: '周', firstName: '安琪', creatorType: 'author' },
      { lastName: '孙', firstName: '泽楷', creatorType: 'author' },
    ],
    year: '2024',
    publication: '管理世界',
    volume: '40',
    issue: '2',
    pages: '112-130',
    language: 'zh-CN',
    abstractNote: '数据要素交易平台显著降低了跨区域研发搜索摩擦与知识重组成本。',
    collectionKeys: ['COL_DIGITAL'],
    attachments: [
      {
        key: 'ATT_WANG',
        contentType: 'application/pdf',
        path: 'storage/ATT_WANG/wang2024.pdf',
        title: '全文 PDF',
        exists: true,
      },
    ],
    indexedChunkCount: 35,
    hasNotes: true,
    hasAnnotations: true,
  },
  {
    key: 'ACEMOGLU2022',
    itemType: 'journalArticle',
    title: 'Tasks, Automation, and the Rise in U.S. Wage Inequality',
    authors: [
      { lastName: 'Acemoglu', firstName: 'Daron', creatorType: 'author' },
      { lastName: 'Restrepo', firstName: 'Pascual', creatorType: 'author' },
    ],
    year: '2022',
    publication: 'Econometrica',
    volume: '90',
    issue: '5',
    pages: '1973-2016',
    doi: '10.3982/ECTA19815',
    language: 'en',
    abstractNote:
      'We develop a task-based framework linking automation technologies and capital-labor reallocation to aggregate productivity growth.',
    collectionKeys: ['COL_METHOD'],
    attachments: [
      {
        key: 'ATT_ACE',
        contentType: 'application/pdf',
        path: 'storage/ATT_ACE/acemoglu2022.pdf',
        title: 'Full Text',
        exists: true,
      },
    ],
    indexedChunkCount: 54,
    hasNotes: true,
    hasAnnotations: false,
  },
  {
    key: 'CALLAWAY2021',
    itemType: 'journalArticle',
    title: 'Difference-in-Differences with Multiple Time Periods',
    authors: [
      { lastName: 'Callaway', firstName: 'Brantly', creatorType: 'author' },
      { lastName: 'Sant Anna', firstName: 'Pedro H. C.', creatorType: 'author' },
    ],
    year: '2021',
    publication: 'Journal of Econometrics',
    volume: '225',
    issue: '2',
    pages: '200-230',
    doi: '10.1016/j.jeconom.2020.12.001',
    language: 'en',
    abstractNote:
      'Proposes group-time average treatment effect estimators robust to staggered treatment adoption and heterogeneous dynamics.',
    collectionKeys: ['COL_METHOD'],
    attachments: [
      {
        key: 'ATT_CAL',
        contentType: 'application/pdf',
        path: 'storage/ATT_CAL/callaway2021.pdf',
        title: 'PDF',
        exists: true,
      },
    ],
    indexedChunkCount: 29,
    hasNotes: false,
    hasAnnotations: true,
  },
  {
    key: 'LIU2023M',
    itemType: 'book',
    title: '数字经济时代的生产力变革与制度调适',
    authors: [{ lastName: '刘', firstName: '强', creatorType: 'author' }],
    year: '2023',
    place: '北京',
    publisher: '中国社会科学出版社',
    pages: '1-286',
    language: 'zh-CN',
    abstractNote: '系统梳理数字基础设施作为新型通用目的技术的演进规律与制度供给要件。',
    collectionKeys: ['COL_DIGITAL', 'COL_SUB_POLICY'],
    attachments: [],
    indexedChunkCount: 8,
    hasNotes: true,
    hasAnnotations: false,
  },
];

const MOCK_EVIDENCE: Record<string, ZoteroEvidenceChunk[]> = {
  ZHANG2024: [
    {
      chunkId: 'ck-zh-1',
      evidenceId: 'E1',
      itemKey: 'ZHANG2024',
      attachmentKey: 'ATT_ZHANG',
      sourceType: 'pdf',
      pageNumber: 52,
      pageLabel: 'p.52',
      text: '实证结果表明，新型数字基础设施指数每提高1个标准差，地级市新质生产力综合得分平均提升0.184个标准差，且该促进效应主要通过降低跨地区要素错配程度与激发关键共性技术联合研发两条路径实现。',
      itemTitle: '新型数字基础设施、要素配置效率与区域新质生产力跃升',
      authorsLabel: '张明远等',
      year: '2024',
    },
    {
      chunkId: 'ck-zh-2',
      evidenceId: 'E2',
      itemKey: 'ZHANG2024',
      attachmentKey: 'ATT_ZHANG',
      sourceType: 'annotation',
      pageNumber: 57,
      pageLabel: 'p.57',
      text: '在高技能劳动力占比高于中位数且知识产权保护强度较高的城市组中，数字基础设施的边际回报显著高出对照组约41.2%。',
      annotationComment: '可用于稳健性/异质性段落对照引用',
      itemTitle: '新型数字基础设施、要素配置效率与区域新质生产力跃升',
      authorsLabel: '张明远等',
      year: '2024',
    },
  ],
  LI2023: [
    {
      chunkId: 'ck-li-1',
      evidenceId: 'E3',
      itemKey: 'LI2023',
      attachmentKey: 'ATT_LI',
      sourceType: 'pdf',
      pageNumber: 84,
      pageLabel: 'p.84',
      text: '国家算力枢纽节点的开通显著压缩了中小制造企业的边缘推理与数据训练边际成本，样本企业全要素生产率在政策落地两年后累计上升约4.7%。',
      itemTitle: '算力网络建设与制造业全要素生产率——来自国家枢纽节点的准自然实验',
      authorsLabel: '李衡',
      year: '2023',
    },
  ],
  WANG2024: [
    {
      chunkId: 'ck-wang-1',
      evidenceId: 'E4',
      itemKey: 'WANG2024',
      attachmentKey: 'ATT_WANG',
      sourceType: 'pdf',
      pageNumber: 118,
      pageLabel: 'p.118',
      text: '数据要素市场化配置的核心在于以可确权、可交易的治理规则降低信息不对称；城市级数据交易平台每新增100项合规产品挂牌，域内跨主体合作专利申请数显著增长6.3%。',
      itemTitle: '数据要素市场化配置、研发协同与区域创新韧性',
      authorsLabel: '王晓华等',
      year: '2024',
    },
  ],
  ACEMOGLU2022: [
    {
      chunkId: 'ck-ace-1',
      evidenceId: 'E5',
      itemKey: 'ACEMOGLU2022',
      attachmentKey: 'ATT_ACE',
      sourceType: 'pdf',
      pageNumber: 1981,
      pageLabel: 'p.1981',
      text: 'Automation increases productivity when it creates a substantial cost saving in existing tasks, while sustained long-run growth critically depends on the creation of new labor-intensive tasks.',
      itemTitle: 'Tasks, Automation, and the Rise in U.S. Wage Inequality',
      authorsLabel: 'Acemoglu & Restrepo',
      year: '2022',
    },
  ],
  CALLAWAY2021: [
    {
      chunkId: 'ck-cal-1',
      evidenceId: 'E6',
      itemKey: 'CALLAWAY2021',
      attachmentKey: 'ATT_CAL',
      sourceType: 'pdf',
      pageNumber: 205,
      pageLabel: 'p.205',
      text: 'Standard two-way fixed effects regressions can deliver severely biased estimates under staggered adoption when treatment effects evolve dynamically across cohorts.',
      itemTitle: 'Difference-in-Differences with Multiple Time Periods',
      authorsLabel: 'Callaway & Sant Anna',
      year: '2021',
    },
  ],
  LIU2023M: [
    {
      chunkId: 'ck-liu-1',
      evidenceId: 'E7',
      itemKey: 'LIU2023M',
      sourceType: 'note',
      pageLabel: 'p.42',
      text: '通用目的技术的扩散始终伴随着互补性组织变革与制度调适；缺乏规则匹配时，单纯硬件投资难以自动转化为可持续的生产率红利。',
      itemTitle: '数字经济时代的生产力变革与制度调适',
      authorsLabel: '刘强',
      year: '2023',
    },
  ],
};

const MOCK_COLLECTIONS: ZoteroCollectionNode[] = [
  {
    key: 'COL_DIGITAL',
    name: '数字经济与新质生产力',
    parentKey: null,
    itemCount: 4,
    totalItemCount: 4,
    itemKeys: ['ZHANG2024', 'LI2023', 'WANG2024', 'LIU2023M'],
    children: [
      {
        key: 'COL_SUB_POLICY',
        name: '制度调适与专著',
        parentKey: 'COL_DIGITAL',
        itemCount: 1,
        totalItemCount: 1,
        itemKeys: ['LIU2023M'],
        children: [],
      },
    ],
  },
  {
    key: 'COL_METHOD',
    name: '方法论与因果识别',
    parentKey: null,
    itemCount: 2,
    totalItemCount: 2,
    itemKeys: ['ACEMOGLU2022', 'CALLAWAY2021'],
    children: [],
  },
];

const INITIAL_STYLES: StyleDNA[] = [
  {
    id: 'style-jjyj',
    name: '经济研究范式',
    scope: 'global',
    description: '基于 3 篇中文顶刊范文提炼的凝练实证行文基因',
    createdAt: '2026-12-28T09:30:00Z',
    updatedAt: '2026-12-29T08:15:00Z',
    samples: [
      {
        id: 'smp-1',
        source: 'zotero',
        label: '张明远等 (2024) · 经济研究',
        itemKey: 'ZHANG2024',
        charCount: 14820,
        addedAt: '2026-12-28T09:30:00Z',
      },
      {
        id: 'smp-2',
        source: 'zotero',
        label: '李衡 (2023) · 中国工业经济',
        itemKey: 'LI2023',
        charCount: 13210,
        addedAt: '2026-12-28T09:32:00Z',
      },
    ],
    stats: {
      sentenceCount: 312,
      clauseCount: 846,
      charCount: 28030,
      paragraphCount: 74,
      meanSentenceLen: 31.4,
      medianSentenceLen: 29,
      p90SentenceLen: 52,
      meanClauseLen: 12.1,
      shortRatio: 0.18,
      mediumRatio: 0.52,
      longRatio: 0.3,
      alternationScore: 0.68,
      discourseMarkers: [
        { word: '旨在', count: 14 },
        { word: '据此', count: 11 },
        { word: '进一步表明', count: 9 },
        { word: '亟待', count: 6 },
      ],
      perspectiveStats: {
        firstPersonSingular: 0,
        firstPersonPluralOrPaper: 22,
        impersonalRatio: 0.89,
      },
      sentenceLengthStdDev: 14.8,
      shortToLongTransitionRate: 0.42,
      avgSentencesPerParagraph: 4.2,
      deParticlePer100Chars: 2.3,
      punctuationProfile: {
        commaPer100: 6.4,
        semicolonPer100: 0.6,
        colonPer100: 0.4,
        dashPer100: 0.2,
        parenPer100: 1.1,
      },
      hedgingMarkers: ['在一定程度上', '可能存在', '倾向于', '稳健表明'],
      voiceSignature: 'benwen',
      aiClicheBlacklist: [
        '总而言之',
        '众所周知',
        '毋庸置疑',
        '不可否认',
        '值得注意的是',
        '综上所述',
        '显而易见',
        '随着社会的不断发展',
        '发挥着越来越重要的作用',
        '不言而喻',
      ],
    },
    lexicalPreferences: ['旨在', '据此', '边际效应', '机制检验', '准自然实验', '稳健性'],
    lexicalAvoidances: ['总而言之', '众所周知', '毋庸置疑', '不可否认', '非常显著'],
    rhythmRules: [
      '主题句控制在 18–26 字，随后以 38–50 字长句交代机制或识别条件，末句短收。',
      '少用形容词叠加，以精准动词与实证幅度代替主观程度副词。',
    ],
    reasoningChain: [
      '现实痛点与制度背景引入',
      '既有文献归类与研究缺口界定',
      '核心理论机制与待检假说推演',
      '外生冲击识别与经济含义落点',
    ],
    sentenceOpeners: ['既有研究', '据此', '进一步地', '从经济含义看'],
    antiPatterns: ['禁止三段式排比空话', '禁止句尾叠加主观修饰词'],
    exemplars: [
      {
        id: 'ex-jjyj-1',
        role: 'intro',
        charCount: 112,
        sentenceCount: 3,
        sourceLabel: '张明远等 (2024)',
        text: '效率损失并未止步于单一部门。在要素流动性受限与信息壁垒并存的双重约束下，传统粗放扩张模式难以为继，亟待依托新型基础设施重构区域配置秩序。上述结构性矛盾为本文识别政策净效应提供了清晰的制度场景。',
      },
      {
        id: 'ex-jjyj-2',
        role: 'literature',
        charCount: 108,
        sentenceCount: 3,
        sourceLabel: '李衡 (2023)',
        text: '相关文献主要沿两条脉络展开。其一考察硬件投资对宏观增长的拉动弹性，其二聚焦微观测度与识别策略改进。然而，少有研究将制度供给与算力成本压降置于统一框架内加以剥离。',
      },
      {
        id: 'ex-jjyj-3',
        role: 'theory',
        charCount: 102,
        sentenceCount: 2,
        sourceLabel: '张明远等 (2024)',
        text: '交易摩擦下降并非线性传导。当区域知识产权保护水平跨越门槛值后，数字连接密度每提高一单位，研发主体间的匹配效率与专利转化率才会呈现出显著的递增回报。',
      },
      {
        id: 'ex-jjyj-4',
        role: 'empirical',
        charCount: 98,
        sentenceCount: 3,
        sourceLabel: '李衡 (2023)',
        text: '表 2 汇报了基准回归结果。列（1）未纳入控制变量时核心系数显著为正；逐步控制地区经济特征与双向固定效应后，估计幅度虽有所收敛，但稳健性保持不变。',
      },
    ],
  },
  {
    id: 'style-thesis',
    name: '导师学位论文风',
    scope: 'project',
    projectId: 'proj-main',
    description: '偏重理论溯源、概念辨析与严谨过渡',
    createdAt: '2026-12-27T11:00:00Z',
    updatedAt: '2026-12-27T11:00:00Z',
    samples: [
      {
        id: 'smp-3',
        source: 'upload',
        label: '导师代表作节选.docx',
        charCount: 8400,
        addedAt: '2026-12-27T11:00:00Z',
      },
    ],
    stats: {
      sentenceCount: 148,
      clauseCount: 412,
      charCount: 8400,
      paragraphCount: 31,
      meanSentenceLen: 36.2,
      medianSentenceLen: 34,
      p90SentenceLen: 58,
      meanClauseLen: 13.4,
      shortRatio: 0.14,
      mediumRatio: 0.44,
      longRatio: 0.42,
      alternationScore: 0.61,
      discourseMarkers: [
        { word: '由此观之', count: 8 },
        { word: '换言之', count: 7 },
        { word: '有鉴于此', count: 5 },
      ],
      perspectiveStats: {
        firstPersonSingular: 0,
        firstPersonPluralOrPaper: 15,
        impersonalRatio: 0.86,
      },
    },
    lexicalPreferences: ['由此观之', '内在逻辑', '制度供给', '规范意义'],
    lexicalAvoidances: ['超级', '简直', '显而易见'],
    rhythmRules: ['段落首尾呼应，允许适度长复合句呈现因果嵌套。'],
    reasoningChain: ['概念界定与演进脉络', '多重张力与理论对照', '结构性成因解剖', '政策启示与边界反思'],
  },
];

const INITIAL_DOC_CONTENT: DocumentJson = {
  type: 'doc',
  content: [
    {
      type: 'heading',
      attrs: { level: 1 },
      content: [
        { type: 'text', text: '数字基础设施赋能区域新质生产力发展的理论机制与实证检验' },
      ],
    },
    {
      type: 'paragraph',
      attrs: { indent: false },
      content: [
        { type: 'text', marks: [{ type: 'bold' }], text: '摘要：' },
        {
          type: 'text',
          text: '面对全球科技竞争重构与要素成本趋紧的双重约束，如何借助新型数字基础设施打通跨区域创新梗阻、推动新质生产力跃升，已成为中国式现代化进程中的关键议题。本文依托2012—2022年中国283个地级市面板数据，构建理论机制框架并结合多期双重差分策略开展识别检验，探讨算力网络、数据要素配置与高技能人力资本之间的协同演进路径。',
        },
      ],
    },
    {
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text: '一、引言' }],
    },
    {
      type: 'paragraph',
      attrs: { indent: true },
      content: [
        {
          type: 'text',
          text: '新质生产力以全要素生产率大幅提升为核心标志，其形成高度依赖通用目的技术的扩散与要素配置效率的系统性改善。既有研究已从宏观层面证实，新型数字基础设施指数每提高1个标准差，能够显著带动区域新质生产力综合水平上行，并呈现出明显的空间外溢特征',
        },
        {
          type: 'citation',
          attrs: {
            itemKey: 'ZHANG2024',
            evidenceId: 'E1',
            chunkId: 'ck-zh-1',
            pageLabel: 'p.52',
            excerpt: MOCK_EVIDENCE.ZHANG2024![0]!.text,
          },
        },
        {
          type: 'text',
          text: '。然而，在硬件投资快速扩张的同时，算力资源与本地制度供给之间的匹配滞后仍制约着技术红利的持续释放',
        },
        {
          type: 'citation',
          attrs: {
            itemKey: 'LIU2023M',
            evidenceId: 'E7',
            chunkId: 'ck-liu-1',
            pageLabel: 'p.42',
            excerpt: MOCK_EVIDENCE.LIU2023M![0]!.text,
          },
        },
        { type: 'text', text: '。' },
      ],
    },
    {
      type: 'paragraph',
      attrs: { indent: true },
      content: [
        {
          type: 'text',
          text: '进一步看，作为跨区域新型生产网络的核心底座，国家算力枢纽节点通过降低数据训练与边缘推理边际成本，直接推动了传统制造业向智能化、集约化演进',
        },
        {
          type: 'citation',
          attrs: {
            itemKey: 'LI2023',
            evidenceId: 'E3',
            chunkId: 'ck-li-1',
            pageLabel: 'p.84',
            excerpt: MOCK_EVIDENCE.LI2023![0]!.text,
          },
        },
        {
          type: 'text',
          text: '。与此同时，依托任务偏向型技术变迁视角，自动化与数字化投资只有在伴随新任务创造与数据交易规则完善时，才能转化为长期且稳健的增长动能',
        },
        {
          type: 'citation',
          attrs: {
            itemKey: 'ACEMOGLU2022',
            evidenceId: 'E5',
            chunkId: 'ck-ace-1',
            pageLabel: 'p.1981',
            excerpt: MOCK_EVIDENCE.ACEMOGLU2022![0]!.text,
          },
        },
        { type: 'text', text: '。' },
      ],
    },
    {
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text: '二、理论机制与研究假说' }],
    },
    {
      type: 'heading',
      attrs: { level: 3 },
      content: [{ type: 'text', text: '（一）数据要素市场化配置与研发协同效应' }],
    },
    {
      type: 'paragraph',
      attrs: { indent: true },
      content: [
        {
          type: 'text',
          text: '数据要素具备非竞争性与低复制成本属性，但其潜在价值往往受制于权属界定模糊与交易摩擦偏高。城市级数据交易平台通过提供可确权、可核验的合规挂牌机制，能够有效压降创新主体间的搜索与匹配成本，促使域内跨主体联合专利产出保持稳健增长',
        },
        {
          type: 'citation',
          attrs: {
            itemKey: 'WANG2024',
            evidenceId: 'E4',
            chunkId: 'ck-wang-1',
            pageLabel: 'p.118',
            excerpt: MOCK_EVIDENCE.WANG2024![0]!.text,
          },
        },
        {
          type: 'text',
          text: '。在实证测度中，若设边际交易摩擦衰减系数为 ',
        },
        { type: 'mathInline', attrs: { latex: '\\theta \\in (0, 1)' } },
        {
          type: 'text',
          text: '，则创新知识重组的有效供给随数字接入密度呈现出递增的规模报酬特性。',
        },
      ],
    },
    {
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text: '三、计量模型设定与基准结果' }],
    },
    {
      type: 'paragraph',
      attrs: { indent: true },
      content: [
        {
          type: 'text',
          text: '考虑到各城市推进新型数字基础设施建设及纳入国家算力枢纽存在明显的时间错位，传统双向固定效应估计量在异质性动态处理效应下可能产生偏误',
        },
        {
          type: 'citation',
          attrs: {
            itemKey: 'CALLAWAY2021',
            evidenceId: 'E6',
            chunkId: 'ck-cal-1',
            pageLabel: 'p.205',
            excerpt: MOCK_EVIDENCE.CALLAWAY2021![0]!.text,
          },
        },
        {
          type: 'text',
          text: '。据此，本文基准回归模型设定如下：',
        },
      ],
    },
    {
      type: 'mathBlock',
      attrs: {
        latex:
          '\\text{NQP}_{it} = \\alpha_0 + \\beta_1 \\text{DigInfra}_{it} + \\boldsymbol{\\gamma}^{\\top}\\mathbf{X}_{it} + \\mu_i + \\lambda_t + \\varepsilon_{it}',
        equationNumber: '1',
      },
    },
    {
      type: 'paragraph',
      attrs: { indent: true },
      content: [
        {
          type: 'text',
          text: '其中，下标 ',
        },
        { type: 'mathInline', attrs: { latex: 'i' } },
        { type: 'text', text: ' 与 ' },
        { type: 'mathInline', attrs: { latex: 't' } },
        {
          type: 'text',
          text: ' 分别表示地级市与年份；控制变量向量 ',
        },
        { type: 'mathInline', attrs: { latex: '\\mathbf{X}_{it}' } },
        {
          type: 'text',
          text: ' 涵盖经济发展水平、产业结构高级化、财政科技支出与人力资本存量。表 1 汇总了核心变量的基准回归与分步加入控制变量后的估计结果（注：示例数据供版式审阅）。',
        },
      ],
    },
    {
      type: 'table',
      content: [
        {
          type: 'tableRow',
          content: [
            { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '变量' }] }] },
            { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '(1) 基准 OLS' }] }] },
            { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '(2) 双向固定' }] }] },
            { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '(3) CS-DID' }] }] },
          ],
        },
        {
          type: 'tableRow',
          content: [
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'DigInfra' }] }] },
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '0.241***' }] }] },
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '0.184***' }] }] },
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '0.172***' }] }] },
          ],
        },
        {
          type: 'tableRow',
          content: [
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '控制变量' }] }] },
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '否' }] }] },
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '是' }] }] },
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '是' }] }] },
          ],
        },
        {
          type: 'tableRow',
          content: [
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '观测值 / 拟合优度' }] }] },
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '3113 / 0.41' }] }] },
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '3113 / 0.78' }] }] },
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '3092 / —' }] }] },
          ],
        },
      ],
    },
    {
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text: '四、异质性分析与政策启示' }],
    },
    {
      type: 'paragraph',
      attrs: { indent: true },
      content: [
        {
          type: 'text',
          text: '异质性检验提示，单纯扩大算力硬件投入并不足以保证各地区均衡受益。在高技能劳动力集聚度较高且知识产权保护较完备的地区，数字基础设施呈现显著更强的边际产出弹性；而在制度配套相对滞后的城市，亟待同步推进数据要素交易规则建设与产学研协同激励。建议在后续研究中结合企业微观面板与文本挖掘方法，进一步剥离政策组合拳的净效应与动态衰减特征。',
        },
      ],
    },
  ],
};

function makeResolvedCitation(itemKey: string, evidenceId: string): ResolvedCitation | null {
  const item = MOCK_ZOTERO_ITEMS.find((i) => i.key === itemKey);
  const chunk = MOCK_EVIDENCE[itemKey]?.[0];
  if (!item || !chunk) return null;
  return {
    evidenceId,
    chunkId: chunk.chunkId,
    itemKey: item.key,
    title: item.title,
    authorsLabel: formatAuthorsLabel(item),
    year: item.year,
    pageLabel: chunk.pageLabel,
    sourceType: chunk.sourceType,
    excerpt: chunk.text,
    inlineLabel: `[${evidenceId}]`,
    bibliographyEntry: formatBibliographyEntry(item),
    item,
  };
}

class MockWorkbenchStore {
  projects: ProjectMeta[];
  docs: Record<string, DocumentState>;
  chatViews: Record<string, ChatViewEntry[]>;
  styles: StyleDNA[];
  settings: GlobalSettings;
  jobs = new Map<string, { status: AiJobStatus; finishAt: number; final: AiJobStatus }>();
  styleJobs = new Map<string, { finishAt: number; final: StyleExtractJobStatus }>();
  seq = 1;

  constructor() {
    const mainWordCount = countAcademicWords(extractPlainText(INITIAL_DOC_CONTENT));
    this.projects = [
      {
        id: 'proj-main',
        name: '数字基础设施与新质生产力',
        createdAt: '2026-12-20T08:00:00Z',
        updatedAt: '2026-12-29T10:12:00Z',
        wordCount: mainWordCount,
        conversationId: 'conv-paper-permanent-01',
        selectedModel: DEFAULT_MODEL_ID,
        citationStyle: 'sequential',
        turnsSinceLastCompact: 2,
        lastCompactedAt: '2026-12-29T07:40:00Z',
        activeStyleId: 'style-jjyj',
        styleEnabled: true,
        styleStrength: 'standard',
        selectedZoteroItemKeys: ['ZHANG2024', 'LI2023', 'WANG2024', 'ACEMOGLU2022', 'CALLAWAY2021', 'LIU2023M'],
        selectedZoteroCollectionKeys: ['COL_DIGITAL', 'COL_METHOD'],
        theme: { ...DEFAULT_THEME_CONFIG },
        zoom: 100,
      },
      {
        id: 'proj-second',
        name: '数据要素确权与交易规则评述',
        createdAt: '2026-12-18T06:00:00Z',
        updatedAt: '2026-12-25T16:30:00Z',
        wordCount: 168,
        conversationId: 'conv-paper-permanent-02',
        selectedModel: 'gemini-4-carbon-high',
        citationStyle: 'author-year',
        turnsSinceLastCompact: 0,
        lastCompactedAt: '2026-12-25T16:30:00Z',
        activeStyleId: 'style-jjyj',
        styleEnabled: true,
        styleStrength: 'light',
        selectedZoteroItemKeys: ['WANG2024', 'LIU2023M'],
        selectedZoteroCollectionKeys: [],
        theme: { ...DEFAULT_THEME_CONFIG },
        zoom: 100,
      },
    ];

    this.docs = {
      'proj-main': {
        projectId: 'proj-main',
        content: INITIAL_DOC_CONTENT,
        updatedAt: '2026-12-29T10:12:00Z',
        wordCount: mainWordCount,
        version: 14,
        outline: extractOutline(INITIAL_DOC_CONTENT),
      },
      'proj-second': {
        projectId: 'proj-second',
        content: {
          type: 'doc',
          content: [
            {
              type: 'heading',
              attrs: { level: 1 },
              content: [{ type: 'text', text: '数据要素确权与交易规则评述' }],
            },
            {
              type: 'paragraph',
              attrs: { indent: true },
              content: [
                {
                  type: 'text',
                  text: '本文旨在梳理城市级数据交易平台在确权、定价与跨境流动方面的制度演进，并对比分析既有文献关于数据市场化配置效率的实证分歧',
                },
                {
                  type: 'citation',
                  attrs: {
                    itemKey: 'WANG2024',
                    evidenceId: 'E4',
                    chunkId: 'ck-wang-1',
                    pageLabel: 'p.118',
                    excerpt: MOCK_EVIDENCE.WANG2024![0]!.text,
                  },
                },
                { type: 'text', text: '。' },
              ],
            },
          ],
        },
        updatedAt: '2026-12-25T16:30:00Z',
        wordCount: 168,
        version: 3,
      },
    };

    this.chatViews = {
      'proj-main': [
        {
          id: 'cv-1',
          createdAt: '2026-12-29T09:50:00Z',
          mode: 'library',
          prompt: '请核对张明远等(2024)关于异质性城市组的核心量化结论。',
          modelUsed: 'gemini-4-neon-xhigh',
          citations: [makeResolvedCitation('ZHANG2024', 'E2')!].filter(Boolean),
          result: {
            grounded: true,
            plainText:
              '根据所选文献，在高技能劳动力占比高于中位数且知识产权保护强度较高的城市组中，数字基础设施的边际回报显著高出对照组约41.2%。',
            styleFidelity: {
              score: 92,
              passed: true,
              aiClicheHits: [],
              lengthDeltaChars: 1.8,
              cadenceDelta: 0.06,
              deParticleDelta: 0.1,
              driftedSentences: [],
              calibrated: false,
              summary: '句长波动、用词密度与「本文」视角均贴合目标期刊范式。',
            },
            segments: [
              {
                text: '根据所选文献，在高技能劳动力占比高于中位数且知识产权保护强度较高的城市组中，数字基础设施的边际回报显著高出对照组约41.2%。',
                relation: 'direct_quote',
                evidenceIds: ['E2'],
                verified: true,
              },
            ],
            citations: [makeResolvedCitation('ZHANG2024', 'E2')!].filter(Boolean),
          },
        },
      ],
      'proj-second': [],
    };

    this.styles = [...INITIAL_STYLES];
    this.settings = {
      lastProjectId: 'proj-main',
      styleAnalysisConversationId: 'conv-style-global-01',
      styleTurnsSinceLastCompact: 0,
      styleLastCompactedAt: '2026-12-28T09:35:00Z',
      zoteroDataDirOverride: null,
      customModels: [],
      defaultTheme: { ...DEFAULT_THEME_CONFIG },
    };
  }

  getZoteroStatus(): ZoteroStatus {
    return {
      found: true,
      dataDir: '~/Zotero (预览模式)',
      detectedSource: 'default',
      collectionCount: 3,
      itemCount: MOCK_ZOTERO_ITEMS.length,
      indexedItemCount: MOCK_ZOTERO_ITEMS.length,
      indexedChunkCount: MOCK_ZOTERO_ITEMS.reduce((sum, i) => sum + i.indexedChunkCount, 0),
      lastSyncedAt: '2026-12-29T09:42:00Z',
    };
  }

  getOpenResult(): OpenWorkbenchResult {
    const activeProject =
      this.projects.find((p) => p.id === this.settings.lastProjectId) ?? this.projects[0]!;
    return {
      activeProject,
      projects: this.projects,
      settings: this.settings,
      modelCatalog: [...DEFAULT_MODEL_CATALOG, ...this.settings.customModels],
      zoteroStatus: this.getZoteroStatus(),
      sidecarReady: true,
      compactTriggered: false,
      documentWordCount: activeProject.wordCount,
    };
  }

  buildMockAiJob(req: AiJobRequest): AiJobStatus {
    const jobId = `mock-job-${this.seq++}`;
    const now = Date.now();
    const wantsWarning = /无依据|测试幻觉|warning/i.test(req.instruction);
    const original = (req.selectedText || '').trim();
    const cite1 = makeResolvedCitation('ZHANG2024', 'E1')!;
    const cite2 = makeResolvedCitation('WANG2024', 'E4')!;
    const cite3 = makeResolvedCitation('LI2023', 'E3')!;

    let finalResult: AiJobStatus;

    if (wantsWarning) {
      finalResult = {
        jobId,
        projectId: req.projectId,
        conversationId: 'conv-paper-permanent-01',
        status: 'done',
        elapsedMs: 1280,
        modelRequested: req.model || DEFAULT_MODEL_ID,
        modelUsed: req.model || DEFAULT_MODEL_ID,
        retryCount: 1,
        warnings: ['存在 1 处未匹配所选 Zotero 文献原文的段落，已在下方标红警示。'],
        createdAt: new Date(now).toISOString(),
        updatedAt: new Date(now + 1280).toISOString(),
        result: {
          grounded: false,
          hasUnverifiedSegments: true,
          missingEvidenceReason: '所选文献库中未找到支持“2026年全行业GDP额外提升2.3个百分点”的原文依据。',
          styleFidelity: {
            score: 64,
            passed: false,
            aiClicheHits: ['综上所述'],
            lengthDeltaChars: 11.4,
            cadenceDelta: 0.24,
            deParticleDelta: 1.3,
            driftedSentences: ['此外，该举措在2026年将带动全行业GDP额外提升2.3个百分点。'],
            calibrated: false,
            summary: '句长偏长且含未核验推断句，建议进一步校准。',
          },
          plainText:
            '既有研究指出，新型数字基础设施指数每提高1个标准差，地级市新质生产力综合得分平均提升0.184个标准差；此外，该举措在2026年将带动全行业GDP额外提升2.3个百分点。',
          segments: [
            {
              text: '既有研究指出，新型数字基础设施指数每提高1个标准差，地级市新质生产力综合得分平均提升0.184个标准差。',
              relation: 'paraphrase',
              evidenceIds: ['E1'],
              verified: true,
            },
            {
              text: '此外，该举措在2026年将带动全行业GDP额外提升2.3个百分点。',
              relation: 'paraphrase',
              evidenceIds: ['E99'],
              invalidEvidenceIds: ['E99'],
              verified: false,
              warning: '未匹配所选文献原文（模型引用了无效证据编号 E99）',
            },
          ],
          citations: [cite1],
        },
      };
    } else if (req.taskKind === 'caret_chat') {
      const citations = req.mode === 'library' ? [cite1, cite3] : [];
      finalResult = {
        jobId,
        projectId: req.projectId,
        conversationId: 'conv-paper-permanent-01',
        status: 'done',
        elapsedMs: 1120,
        modelRequested: req.model || DEFAULT_MODEL_ID,
        modelUsed: req.model || DEFAULT_MODEL_ID,
        createdAt: new Date(now).toISOString(),
        updatedAt: new Date(now + 1120).toISOString(),
        result: {
          grounded: true,
          plainText:
            req.mode === 'library'
              ? '依据已勾选文献，数字基础设施主要通过两条实证通道赋能生产力：一是缓解跨区域要素错配并促进共性技术联合研发，指数每上升1个标准差对应新质生产力提升0.184个标准差；二是依托国家算力枢纽压降中小制造企业训练与推理边际成本，推动TFP在政策落地两年后累计上升约4.7%。'
              : '仅基于当前稿件：引言与第三节已建立从硬件底座到CS-DID识别的逻辑主线，建议在第四节补充一条关于高技能人力资本与制度匹配度的边界条件小结，以与表1基准估计呼应。',
          segments: [
            {
              text:
                req.mode === 'library'
                  ? '依据已勾选文献，数字基础设施主要通过两条实证通道赋能生产力：一是缓解跨区域要素错配并促进共性技术联合研发，指数每上升1个标准差对应新质生产力提升0.184个标准差；'
                  : '仅基于当前稿件：引言与第三节已建立从硬件底座到CS-DID识别的逻辑主线，',
              relation: req.mode === 'library' ? 'paraphrase' : 'manuscript_only',
              evidenceIds: req.mode === 'library' ? ['E1'] : [],
              verified: true,
            },
            {
              text:
                req.mode === 'library'
                  ? '二是依托国家算力枢纽压降中小制造企业训练与推理边际成本，推动TFP在政策落地两年后累计上升约4.7%。'
                  : '建议在第四节补充一条关于高技能人力资本与制度匹配度的边界条件小结，以与表1基准估计呼应。',
              relation: req.mode === 'library' ? 'paraphrase' : 'manuscript_only',
              evidenceIds: req.mode === 'library' ? ['E3'] : [],
              verified: true,
            },
          ],
          citations,
          styleFidelity: {
            score: 91,
            passed: true,
            aiClicheHits: [],
            lengthDeltaChars: -2.1,
            cadenceDelta: 0.07,
            deParticleDelta: -0.2,
            driftedSentences: [],
            calibrated: true,
            summary: '已完成 1 次文风校准，零 AI 套话命中，句式节奏与范例池高度一致。',
          },
        },
      };
    } else {
      const revised =
        req.taskKind === 'selection_condense'
          ? (original.slice(0, Math.max(24, Math.floor(original.length * 0.65))) ||
              '既有研究证实，数字基础设施显著促进区域新质生产力跃升，且高度依赖要素配置与制度供给协同。') +
            '。'
          : req.mode === 'library'
            ? `既有文献据此表明，新型数字基础设施指数每提高1个标准差，地级市新质生产力综合得分平均提升0.184个标准差，核心路径在于缓解跨区域要素错配并激发联合研发；同时，城市级数据交易平台每新增100项合规产品挂牌，域内跨主体合作专利申请数显著增长6.3%。`
            : `${original || '该机制'}旨在通过凝练的因果链条厘清核心作用边界，据此规避过度外推与主观程度修饰。`;

      finalResult = {
        jobId,
        projectId: req.projectId,
        conversationId: 'conv-paper-permanent-01',
        status: 'done',
        elapsedMs: 1180,
        modelRequested: req.model || DEFAULT_MODEL_ID,
        modelUsed: req.model || DEFAULT_MODEL_ID,
        createdAt: new Date(now).toISOString(),
        updatedAt: new Date(now + 1180).toISOString(),
        result: {
          grounded: true,
          plainText: revised,
          segments:
            req.mode === 'library'
              ? [
                  {
                    text: '既有文献据此表明，新型数字基础设施指数每提高1个标准差，地级市新质生产力综合得分平均提升0.184个标准差，核心路径在于缓解跨区域要素错配并激发联合研发；',
                    relation: 'paraphrase',
                    evidenceIds: ['E1'],
                    verified: true,
                  },
                  {
                    text: '同时，城市级数据交易平台每新增100项合规产品挂牌，域内跨主体合作专利申请数显著增长6.3%。',
                    relation: 'paraphrase',
                    evidenceIds: ['E4'],
                    verified: true,
                  },
                ]
              : [
                  {
                    text: revised,
                    relation: 'manuscript_only',
                    evidenceIds: [],
                    verified: true,
                  },
                ],
          citations: req.mode === 'library' ? [cite1, cite2] : [],
          styleFidelity: {
            score: 94,
            passed: true,
            aiClicheHits: [],
            lengthDeltaChars: 1.2,
            cadenceDelta: 0.05,
            deParticleDelta: 0.08,
            driftedSentences: [],
            calibrated: true,
            summary: '已通过滑动窗口尾部镜像与自动校准，零 AI 套话命中。',
          },
        },
      };
    }

    const running: AiJobStatus = {
      jobId,
      projectId: req.projectId,
      conversationId: 'conv-paper-permanent-01',
      status: 'running',
      elapsedMs: 0,
      modelRequested: req.model || DEFAULT_MODEL_ID,
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    };
    this.jobs.set(jobId, { status: running, finishAt: now + 1150, final: finalResult });
    return running;
  }

  pollAiJob(jobId: string): AiJobStatus {
    const entry = this.jobs.get(jobId);
    if (!entry) {
      return {
        jobId,
        projectId: 'proj-main',
        status: 'error',
        elapsedMs: 0,
        modelRequested: DEFAULT_MODEL_ID,
        error: '任务不存在',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }
    if (entry.status.status === 'cancelled') return entry.status;
    if (Date.now() >= entry.finishAt) {
      entry.status = entry.final;
      const proj = this.projects.find((p) => p.id === entry.final.projectId);
      if (proj) proj.turnsSinceLastCompact += 1;
      return entry.final;
    }
    entry.status = {
      ...entry.status,
      elapsedMs: Date.now() - Date.parse(entry.status.createdAt),
    };
    return entry.status;
  }

  cancelAiJob(jobId: string) {
    const entry = this.jobs.get(jobId);
    if (entry) {
      entry.status = { ...entry.status, status: 'cancelled' };
    }
    return { jobId, status: 'cancelled' as const, draining: false };
  }

  getItemsMap(): Record<string, ZoteroItemRecord> {
    return Object.fromEntries(MOCK_ZOTERO_ITEMS.map((item) => [item.key, item]));
  }

  getCollections(): ZoteroCollectionNode[] {
    return MOCK_COLLECTIONS;
  }

  getItems(query?: string, collectionKey?: string): ZoteroItemRecord[] {
    const q = (query || '').trim().toLowerCase();
    return MOCK_ZOTERO_ITEMS.filter((item) => {
      if (collectionKey && !item.collectionKeys.includes(collectionKey)) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        formatAuthorsLabel(item).toLowerCase().includes(q) ||
        (item.publication || '').toLowerCase().includes(q) ||
        (item.year || '').includes(q)
      );
    });
  }

  getEvidence(itemKey: string): ZoteroEvidenceChunk[] {
    return MOCK_EVIDENCE[itemKey] ?? [];
  }
}

export const mockStore = new MockWorkbenchStore();
