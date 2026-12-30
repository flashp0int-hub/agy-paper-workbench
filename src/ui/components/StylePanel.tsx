import React, { useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Plus, ShieldCheck, Sparkles, Upload, X } from 'lucide-react';
import type {
  StyleDNA,
  StyleExemplarRole,
  StyleExtractJobStatus,
  StyleStrength,
  VoiceSignature,
  ZoteroItemRecord,
} from '../../shared/types';
import { useGlassButton, useGlassSlider, useGlassSwitch } from '../lib/qyin-glass-bridge';
import { LuminousRingCard } from './LuminousRing';

const VOICE_SHORT: Record<VoiceSignature, string> = {
  impersonal: '无主句',
  benwen: '「本文」',
  benyanjiu: '本研究',
  bizhe: '「笔者」',
  mixed: '混合',
};

const ROLE_LABELS: Record<StyleExemplarRole, string> = {
  intro: '引言',
  literature: '文献',
  theory: '理论',
  empirical: '实证',
  conclusion: '结论',
  general: '通用',
};

interface StylePanelProps {
  styles: StyleDNA[];
  activeStyleId: string | null;
  styleEnabled: boolean;
  styleStrength: StyleStrength;
  selectedZoteroKeys: string[];
  zoteroItems: ZoteroItemRecord[];
  extractJob: StyleExtractJobStatus | null;
  onSelectStyle: (id: string) => void;
  onToggleEnabled: (enabled: boolean) => void;
  onChangeStrength: (strength: StyleStrength) => void;
  onUpdateStyle: (style: StyleDNA) => void;
  onUploadFile: (file: File) => Promise<void>;
  uploadedLabels: string[];
  onStartExtract: (name: string, scope: 'global' | 'project') => void;
}

const STRENGTH_MAP: Array<{ value: StyleStrength; label: string }> = [
  { value: 'light', label: '轻度借鉴' },
  { value: 'standard', label: '标准复刻' },
  { value: 'strict', label: '高度贴合' },
];

/**
 * Continuous hairline-divided editorial Style DNA inspector.
 * Uses real Qyin Liquid Glass 3.0.1 switch, slider, and CTA button.
 */
export const StylePanel: React.FC<StylePanelProps> = ({
  styles,
  activeStyleId,
  styleEnabled,
  styleStrength,
  selectedZoteroKeys,
  extractJob,
  onSelectStyle,
  onToggleEnabled,
  onChangeStrength,
  onUpdateStyle,
  onUploadFile,
  uploadedLabels,
  onStartExtract,
}) => {
  const [newPref, setNewPref] = useState('');
  const [newAvoid, setNewAvoid] = useState('');
  const [newStep, setNewStep] = useState('');
  const [extractName, setExtractName] = useState('');
  const [dragging, setDragging] = useState(false);
  const [exemplarsOpen, setExemplarsOpen] = useState(false);
  const [expandedExemplarIds, setExpandedExemplarIds] = useState<Record<string, boolean>>({});
  const [extractOpen, setExtractOpen] = useState(false);
  const [showAllAvoid, setShowAllAvoid] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const activeStyle = styles.find((s) => s.id === activeStyleId) ?? styles[0] ?? null;
  const isExtracting =
    !!extractJob &&
    ['queued', 'running', 'compacting', 'draining_previous'].includes(extractJob.status);

  const shortPct = Math.round((activeStyle?.stats.shortRatio ?? 0.2) * 100);
  const medPct = Math.round((activeStyle?.stats.mediumRatio ?? 0.5) * 100);
  const longPct = Math.max(0, 100 - shortPct - medPct);

  const strengthIdx = Math.max(
    0,
    STRENGTH_MAP.findIndex((s) => s.value === styleStrength)
  );

  // Real Qyin Liquid Glass 3.0.1 native controls
  const switchRef = useGlassSwitch(styleEnabled, { reflection: 'soft' });
  const sliderRef = useGlassSlider(strengthIdx, {
    reflection: 'soft',
    shine: 0.85,
    thumbWidth: 24,
    thumbHeight: 16,
  });
  const extractBtnRef = useGlassButton<HTMLButtonElement>(
    {
      keepHostPaint: true,
      reflection: 'soft',
    },
    extractOpen && !isExtracting
  );

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    for (let i = 0; i < files.length; i++) {
      await onUploadFile(files[i]!);
    }
  };

  // Merge lexicalAvoidances + aiClicheBlacklist into ONE clean deduplicated list
  const mergedAvoid = (() => {
    if (!activeStyle) return { user: [] as string[], ai: [] as string[] };
    const user = activeStyle.lexicalAvoidances;
    const userSet = new Set(user);
    const ai = (activeStyle.stats.aiClicheBlacklist ?? []).filter((w) => !userSet.has(w));
    return { user, ai };
  })();
  const totalAvoidCount = mergedAvoid.user.length + mergedAvoid.ai.length;
  const visibleAiChips = showAllAvoid ? mergedAvoid.ai : mergedAvoid.ai.slice(0, 4);

  return (
    <div>
      {/* Section 1: Active Style Card + Qyin Switch + Qyin Slider */}
      <section className="pw-inspector-section">
        <div className="pw-section-head">
          <span className="pw-section-title">当前文风基因卡</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <span
              style={{
                fontSize: 11,
                fontWeight: 500,
                color: styleEnabled ? 'var(--pw-accent)' : 'var(--pw-text-tertiary)',
              }}
            >
              {styleEnabled ? '已启用' : '已暂停'}
            </span>
            <div className="pw-glass-control-host pw-switch-host">
              <input
                ref={switchRef}
                type="checkbox"
                role="switch"
                aria-checked={styleEnabled}
                checked={styleEnabled}
                onChange={(e) => onToggleEnabled(e.target.checked)}
                aria-label="启用文风模拟"
              />
            </div>
          </div>
        </div>

        <select
          className="pw-select"
          aria-label="选择当前文风基因卡"
          value={activeStyle?.id ?? ''}
          onChange={(e) => onSelectStyle(e.target.value)}
        >
          {styles.length === 0 ? (
            <option value="">暂无文风卡</option>
          ) : (
            styles.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}（{s.scope === 'global' ? '全局' : '本项目'}）
              </option>
            ))
          )}
        </select>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
            <span style={{ color: 'var(--pw-text-secondary)' }}>贴合强度</span>
            <span style={{ color: 'var(--pw-accent)', fontWeight: 600 }}>
              {STRENGTH_MAP[strengthIdx]?.label}
            </span>
          </div>
          <div className="pw-glass-control-host pw-slider-host">
            <input
              ref={sliderRef}
              type="range"
              min={0}
              max={2}
              step={1}
              value={strengthIdx}
              onChange={(e) => {
                const item = STRENGTH_MAP[Number(e.target.value)];
                if (item) onChangeStrength(item.value);
              }}
              aria-label="文风贴合强度"
            />
          </div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: 10,
              color: 'var(--pw-text-muted)',
            }}
          >
            <span>轻度借鉴</span>
            <span>标准复刻</span>
            <span>高度贴合</span>
          </div>
        </div>
      </section>

      {activeStyle && (
        <>
          {/* Section 2: Sentence Cadence + Single Horizontal 4-Metric Hairline Strip */}
          <section className="pw-inspector-section">
            <div className="pw-section-head">
              <span className="pw-section-title">句长节奏指纹</span>
              <span
                style={{
                  fontSize: 10.5,
                  color: 'var(--pw-text-muted)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                分句 {activeStyle.stats.meanClauseLen.toFixed(1)} 字
              </span>
            </div>

            <div className="pw-cadence-bar" aria-label="短中长句占比">
              <div
                className="pw-cadence-seg-short"
                style={{ width: `${shortPct}%` }}
                title={`短句(<15字): ${shortPct}%`}
              />
              <div
                className="pw-cadence-seg-med"
                style={{ width: `${medPct}%` }}
                title={`中句(15-35字): ${medPct}%`}
              />
              <div
                className="pw-cadence-seg-long"
                style={{ width: `${longPct}%` }}
                title={`长句(>35字): ${longPct}%`}
              />
            </div>
            <div className="pw-cadence-legend">
              <span>短句 {shortPct}%</span>
              <span>中句 {medPct}%</span>
              <span>长句 {longPct}%</span>
            </div>

            <div className="pw-stat-strip">
              <div className="pw-stat-cell" title="平均整句长度">
                <span className="pw-stat-label">均句长</span>
                <span className="pw-stat-val">{activeStyle.stats.meanSentenceLen.toFixed(1)}</span>
              </div>
              <div className="pw-stat-cell" title="句长标准差">
                <span className="pw-stat-label">波动 σ</span>
                <span className="pw-stat-val">
                  {(activeStyle.stats.sentenceLengthStdDev ?? 0).toFixed(1)}
                </span>
              </div>
              <div className="pw-stat-cell" title="每百字「的」字频率">
                <span className="pw-stat-label">「的」/百字</span>
                <span className="pw-stat-val">
                  {typeof activeStyle.stats.deParticlePer100Chars === 'number'
                    ? activeStyle.stats.deParticlePer100Chars.toFixed(1)
                    : '—'}
                </span>
              </div>
              <div className="pw-stat-cell" title="作者主语/叙述视角签名">
                <span className="pw-stat-label">视角</span>
                <span className="pw-stat-val">
                  {activeStyle.stats.voiceSignature
                    ? VOICE_SHORT[activeStyle.stats.voiceSignature]
                    : '无主句'}
                </span>
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 10.5,
                color: 'var(--pw-success)',
                fontWeight: 500,
              }}
              title="长选区自动滑动窗口切分，尾部镜像动态锚定并执行自动校准"
            >
              <ShieldCheck size={12} style={{ flexShrink: 0 }} />
              <span>长文本防漂移已开启</span>
            </div>
          </section>

          {/* Section 3: Preferred Expressions */}
          <section className="pw-inspector-section">
            <span className="pw-section-title">偏好用词与连接词</span>
            <div className="pw-chip-wrap">
              {activeStyle.lexicalPreferences.map((word) => (
                <span key={word} className="pw-chip pref">
                  <span>{word}</span>
                  <button
                    type="button"
                    className="pw-chip-x"
                    onClick={() =>
                      onUpdateStyle({
                        ...activeStyle,
                        lexicalPreferences: activeStyle.lexicalPreferences.filter((w) => w !== word),
                      })
                    }
                    aria-label={`移除偏好表达 ${word}`}
                    title="移除"
                  >
                    <X size={10} aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const w = newPref.trim();
                if (!w || activeStyle.lexicalPreferences.includes(w)) return;
                onUpdateStyle({
                  ...activeStyle,
                  lexicalPreferences: [...activeStyle.lexicalPreferences, w],
                });
                setNewPref('');
              }}
              className="pw-inline-form"
            >
              <input
                aria-label="添加偏好表达"
                placeholder="添加偏好表达…"
                value={newPref}
                onChange={(e) => setNewPref(e.target.value)}
              />
              <button
                type="submit"
                className="pw-inline-add-btn"
                aria-label="添加偏好表达"
                title="添加偏好表达"
              >
                <Plus size={12.5} aria-hidden="true" />
              </button>
            </form>
          </section>

          {/* Section 4: Unified Merged Avoidance & AI Cliché Blacklist (Calm Editorial Hairline) */}
          <section className="pw-inspector-section">
            <div className="pw-section-head">
              <span className="pw-section-title">避讳词 &amp; AI 禁词</span>
              <span className="pw-badge pw-badge-neutral">{totalAvoidCount} 项</span>
            </div>
            <div className="pw-chip-wrap">
              {mergedAvoid.user.map((word) => (
                <span key={`u-${word}`} className="pw-chip avoid">
                  <span>{word}</span>
                  <button
                    type="button"
                    className="pw-chip-x"
                    onClick={() =>
                      onUpdateStyle({
                        ...activeStyle,
                        lexicalAvoidances: activeStyle.lexicalAvoidances.filter((w) => w !== word),
                      })
                    }
                    aria-label={`移除避讳词 ${word}`}
                    title="移除"
                  >
                    <X size={10} aria-hidden="true" />
                  </button>
                </span>
              ))}
              {visibleAiChips.map((word) => (
                <span
                  key={`a-${word}`}
                  className="pw-chip avoid-system"
                  title="系统自动识别的 AI 套话禁词"
                >
                  {word}
                </span>
              ))}
              {mergedAvoid.ai.length > 4 && (
                <button
                  type="button"
                  className="pw-chip pw-chip-more"
                  onClick={() => setShowAllAvoid((v) => !v)}
                >
                  {showAllAvoid ? '收起' : `+${mergedAvoid.ai.length - 4} 项`}
                </button>
              )}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const w = newAvoid.trim();
                if (!w || activeStyle.lexicalAvoidances.includes(w)) return;
                onUpdateStyle({
                  ...activeStyle,
                  lexicalAvoidances: [...activeStyle.lexicalAvoidances, w],
                });
                setNewAvoid('');
              }}
              className="pw-inline-form"
            >
              <input
                aria-label="添加禁用套话"
                placeholder="添加禁用套话…"
                value={newAvoid}
                onChange={(e) => setNewAvoid(e.target.value)}
              />
              <button
                type="submit"
                className="pw-inline-add-btn"
                aria-label="添加禁用套话"
                title="添加禁用套话"
              >
                <Plus size={12.5} aria-hidden="true" />
              </button>
            </form>
          </section>

          {/* Section 5: Logical Reasoning Chain */}
          <section className="pw-inspector-section">
            <span className="pw-section-title">逻辑推理链条</span>
            <div>
              {activeStyle.reasoningChain.map((step, i) => (
                <div key={`${step}-${i}`} className="pw-reasoning-step">
                  <span className="pw-reasoning-num">{i + 1}</span>
                  <span style={{ flex: 1 }}>{step}</span>
                  <button
                    type="button"
                    className="pw-chip-x"
                    onClick={() =>
                      onUpdateStyle({
                        ...activeStyle,
                        reasoningChain: activeStyle.reasoningChain.filter((_, idx) => idx !== i),
                      })
                    }
                    aria-label={`删除推理步骤：${step}`}
                    title="删除步骤"
                  >
                    <X size={11} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const s = newStep.trim();
                if (!s) return;
                onUpdateStyle({
                  ...activeStyle,
                  reasoningChain: [...activeStyle.reasoningChain, s],
                });
                setNewStep('');
              }}
              className="pw-inline-form"
            >
              <input
                aria-label="补充论证骨架步骤"
                placeholder="补充论证骨架步骤…"
                value={newStep}
                onChange={(e) => setNewStep(e.target.value)}
              />
              <button
                type="submit"
                className="pw-inline-add-btn"
                aria-label="添加论证骨架步骤"
                title="添加步骤"
              >
                <Plus size={12.5} aria-hidden="true" />
              </button>
            </form>
          </section>

          {/* Section 6: Collapsed Disclosure — Author Exemplar Anchor Pool */}
          <section className="pw-inspector-section" style={{ gap: exemplarsOpen ? 9 : 0 }}>
            <button
              type="button"
              className="pw-disclosure-trigger"
              onClick={() => setExemplarsOpen((v) => !v)}
              aria-expanded={exemplarsOpen}
            >
              <span
                className="pw-section-title"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--pw-text-secondary)' }}
              >
                {exemplarsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <span>原作者范例锚点池 ({activeStyle.exemplars?.length ?? 0} 段)</span>
              </span>
              <span className="pw-badge pw-badge-accent">动态匹配</span>
            </button>

            {exemplarsOpen && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: 10.5, color: 'var(--pw-text-tertiary)', lineHeight: 1.45 }}>
                  生成时按章节角色抽取 3–4 段置于指令尾部；仅模仿句法与韵律，严禁借用范例事实。
                </div>
                {!activeStyle.exemplars || activeStyle.exemplars.length === 0 ? (
                  <div style={{ fontSize: 11, color: 'var(--pw-text-tertiary)', padding: '4px 0' }}>
                    重新执行「提炼文风」后将自动建立分段范例锚点池。
                  </div>
                ) : (
                  activeStyle.exemplars.slice(0, 6).map((ex) => {
                    const isExpanded = Boolean(expandedExemplarIds[ex.id]);
                    return (
                      <button
                        key={ex.id}
                        type="button"
                        className="pw-exemplar-item"
                        aria-expanded={isExpanded}
                        onClick={() =>
                          setExpandedExemplarIds((prev) => ({ ...prev, [ex.id]: !prev[ex.id] }))
                        }
                        title={isExpanded ? '点击收起范例全文' : '点击展开范例全文'}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 6,
                            width: '100%',
                          }}
                        >
                          <span className="pw-badge pw-badge-accent" style={{ fontSize: 9.5 }}>
                            {ROLE_LABELS[ex.role] || '通用'}
                          </span>
                          <span
                            style={{
                              fontSize: 10,
                              color: 'var(--pw-text-muted)',
                              fontVariantNumeric: 'tabular-nums',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {ex.sourceLabel} · {ex.charCount}字
                          </span>
                        </div>
                        <div
                          style={
                            isExpanded
                              ? {
                                  fontFamily: 'var(--pw-font-song)',
                                  color: 'var(--pw-text-primary)',
                                  width: '100%',
                                }
                              : {
                                  fontFamily: 'var(--pw-font-song)',
                                  color: 'var(--pw-text-secondary)',
                                  display: '-webkit-box',
                                  WebkitLineClamp: 3,
                                  WebkitBoxOrient: 'vertical',
                                  overflow: 'hidden',
                                  width: '100%',
                                }
                          }
                        >
                          {ex.text}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </section>
        </>
      )}

      {/* Section 7: Collapsed Disclosure — Dual-Source Sample Extraction */}
      <section className="pw-inspector-section" style={{ gap: extractOpen || isExtracting ? 9 : 0 }}>
        <button
          type="button"
          className="pw-disclosure-trigger"
          onClick={() => setExtractOpen((v) => !v)}
          aria-expanded={extractOpen || isExtracting}
        >
          <span
            className="pw-section-title"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--pw-text-secondary)' }}
          >
            {extractOpen || isExtracting ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span>双源范文提炼</span>
          </span>
          <span className="pw-badge pw-badge-accent">Zotero {selectedZoteroKeys.length} 篇</span>
        </button>

        {(extractOpen || isExtracting) && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div
              className={`pw-dropzone${dragging ? ' dragging' : ''}`}
              onClick={() => fileRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                void handleFiles(e.dataTransfer.files);
              }}
            >
              <Upload size={14} style={{ marginBottom: 4, opacity: 0.78 }} />
              <div>拖入或点击上传范文</div>
              <div style={{ fontSize: 10.5, opacity: 0.72, marginTop: 2 }}>
                支持 .docx / .pdf / .txt / .md
              </div>
              <input
                ref={fileRef}
                type="file"
                multiple
                accept=".docx,.pdf,.txt,.md"
                style={{ display: 'none' }}
                onChange={(e) => {
                  void handleFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </div>

            {uploadedLabels.length > 0 && (
              <div className="pw-chip-wrap">
                {uploadedLabels.map((lbl) => (
                  <span key={lbl} className="pw-chip">
                    {lbl}
                  </span>
                ))}
              </div>
            )}

            {isExtracting ? (
              <LuminousRingCard
                size={20}
                thickness={2.2}
                label="独立会话提炼文风 DNA 中…"
                showTimer
              />
            ) : (
              <div style={{ display: 'flex', gap: 5 }}>
                <input
                  className="pw-input"
                  style={{ height: 30, fontSize: 11.5 }}
                  aria-label="新文风卡名称"
                  placeholder="新文风卡名称（可选）…"
                  value={extractName}
                  onChange={(e) => setExtractName(e.target.value)}
                />
                <button
                  ref={extractBtnRef}
                  type="button"
                  className="glass-btn glass-btn-primary"
                  style={{ height: 30, flexShrink: 0 }}
                  onClick={() => {
                    onStartExtract(extractName.trim() || '新提炼文风卡', 'global');
                    setExtractName('');
                  }}
                >
                  <Sparkles size={12} aria-hidden="true" />
                  <span data-qg-glyph="">提炼文风</span>
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
