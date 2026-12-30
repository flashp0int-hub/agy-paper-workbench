import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, ChevronDown, Plus, RefreshCw, Sparkles } from 'lucide-react';
import type { ModelGroup, ModelOption, ProjectMeta } from '../../shared/types';
import {
  makeChromePopoverGlassOpts,
  useGlassButton,
  useGlassSurface,
  type GlassTone,
} from '../lib/qyin-glass-bridge';
import { LuminousRingSpinner } from './LuminousRing';

interface ModelCapsuleProps {
  project: ProjectMeta;
  modelCatalog: ModelOption[];
  glassTone: GlassTone;
  sidecarReady: boolean;
  sidecarMessage?: string;
  checkingSidecar?: boolean;
  compacting: boolean;
  compactWarning?: string;
  onSelectModel: (modelId: string) => void;
  onAddCustomModel: (modelId: string) => void;
  onCompactNow: () => void;
  onRetrySidecar?: () => void;
}

const GROUP_LABELS: Record<ModelGroup, string> = {
  flagship: '旗舰推理',
  balanced: '均衡高速',
  partner: '合作模型',
  alias: '通用档位别名',
  custom: '自定义模型',
};

function formatTime(iso: string | null): string {
  if (!iso) return '尚未压缩';
  try {
    const d = new Date(iso);
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(
      d.getHours()
    ).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return iso;
  }
}

/**
 * ONLY persistent AI chrome in the entire workbench.
 * Houses calm Sidecar readiness guidance inside its popover (zero top yellow banner).
 */
export const ModelCapsule: React.FC<ModelCapsuleProps> = ({
  project,
  modelCatalog,
  glassTone,
  sidecarReady,
  sidecarMessage,
  checkingSidecar,
  compacting,
  compactWarning,
  onSelectModel,
  onAddCustomModel,
  onCompactNow,
  onRetrySidecar,
}) => {
  const [open, setOpen] = useState(false);
  const [customId, setCustomId] = useState('');
  const anchorRef = useRef<HTMLDivElement>(null);

  const capsuleRef = useGlassButton<HTMLButtonElement>({
    keepHostPaint: true,
    reflection: 'soft',
    theme: glassTone,
    darkInk: glassTone === 'light',
  });
  const popoverRef = useGlassSurface<HTMLDivElement>(
    makeChromePopoverGlassOpts(glassTone),
    open
  );

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const currentModel =
    modelCatalog.find((m) => m.id === project.selectedModel) ?? {
      id: project.selectedModel,
      label: project.selectedModel,
      shortLabel: project.selectedModel,
      group: 'custom' as const,
    };

  const grouped = (['flagship', 'balanced', 'partner', 'alias', 'custom'] as ModelGroup[])
    .map((group) => ({
      group,
      label: GROUP_LABELS[group],
      items: modelCatalog.filter((m) => m.group === group),
    }))
    .filter((g) => g.items.length > 0);

  return (
    <div ref={anchorRef} className="pw-model-capsule-anchor">
      {open && (
        <div
          ref={popoverRef}
          className="pw-capsule-popover liquid-glass-strong animate-float-in origin-bottom-left"
          data-glass-tone={glassTone}
          role="dialog"
          aria-label="模型与永久会话设置"
        >
          {/* Tranquil Sidecar status guidance (replaces intrusive full-width top yellow banner) */}
          {!sidecarReady && (
            <div className="pw-sidecar-inline-card">
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
                <AlertTriangle size={13} color="var(--pw-warning)" style={{ flexShrink: 0, marginTop: 2 }} />
                <span>
                  <strong>AI 会话桥接待连接：</strong>
                  {sidecarMessage ||
                    '请在左侧「插件 → 已安装 → 论文工作台」启用并确认权限；写作与 Zotero 浏览不受影响。'}
                </span>
              </div>
              {onRetrySidecar && (
                <button
                  type="button"
                  className="glass-btn"
                  style={{ alignSelf: 'flex-end', padding: '3px 9px', fontSize: 11 }}
                  onClick={onRetrySidecar}
                  disabled={checkingSidecar}
                >
                  <RefreshCw size={11} className={checkingSidecar ? 'luminous-ring-spin' : undefined} />
                  <span>{checkingSidecar ? '检测中…' : '重新检测'}</span>
                </button>
              )}
            </div>
          )}

          {grouped.map((g) => (
            <div key={g.group}>
              <div className="pw-model-group-label">{g.label}</div>
              {g.items.map((opt) => {
                const active = opt.id === project.selectedModel;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`pw-model-option${active ? ' active' : ''}`}
                    onClick={() => {
                      onSelectModel(opt.id);
                      setOpen(false);
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                      <span style={{ fontSize: 12 }}>{opt.label}</span>
                      {opt.description && (
                        <span
                          style={{
                            fontSize: 10.5,
                            color: 'var(--pw-text-tertiary)',
                            fontWeight: 400,
                          }}
                        >
                          {opt.description}
                        </span>
                      )}
                    </div>
                    {active && <Check size={14} />}
                  </button>
                );
              })}
            </div>
          ))}

          {/* Custom model ID input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const val = customId.trim();
              if (!val) return;
              onAddCustomModel(val);
              onSelectModel(val);
              setCustomId('');
              setOpen(false);
            }}
            style={{ display: 'flex', gap: 5, paddingTop: 2 }}
          >
            <input
              className="pw-input"
              style={{ height: 28, fontSize: 11.5 }}
              aria-label="输入自定义模型 ID"
              placeholder="输入自定义模型 ID…"
              value={customId}
              onChange={(e) => setCustomId(e.target.value)}
            />
            <button
              type="submit"
              className="glass-btn"
              style={{ padding: '0 8px', height: 28 }}
              aria-label="添加并切换自定义模型"
              title="添加并切换"
            >
              <Plus size={13} aria-hidden="true" />
            </button>
          </form>

          {/* Permanent session info & manual /compact */}
          <div className="pw-model-session-box">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: 11,
                color: 'var(--pw-text-secondary)',
              }}
            >
              <span>永久会话</span>
              <span
                style={{
                  fontFamily: 'var(--pw-font-mono)',
                  fontSize: 10.5,
                  color: project.conversationId ? 'var(--pw-success)' : 'var(--pw-text-tertiary)',
                }}
              >
                {project.conversationId ? '已绑定 · 永不归档' : '首次提问时自动创建'}
              </span>
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: 11,
                color: 'var(--pw-text-tertiary)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <span>上次 /compact</span>
              <span>
                {formatTime(project.lastCompactedAt)}
                {project.turnsSinceLastCompact > 0
                  ? `（待压 ${project.turnsSinceLastCompact} 轮）`
                  : ''}
              </span>
            </div>
            {compactWarning && (
              <div style={{ fontSize: 11, color: 'var(--pw-warning)', lineHeight: 1.38 }}>
                {compactWarning}
              </div>
            )}
            <button
              type="button"
              className="glass-btn"
              style={{ width: '100%', marginTop: 2, padding: '5px 8px' }}
              disabled={compacting || !project.conversationId}
              onClick={onCompactNow}
            >
              {compacting ? (
                <>
                  <LuminousRingSpinner size={13} thickness={1.8} glow={false} />
                  <span>正在保活压缩上下文…</span>
                </>
              ) : (
                <>
                  <RefreshCw size={12} />
                  <span>立即压缩上下文</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      <button
        ref={capsuleRef}
        type="button"
        className={`pw-model-capsule liquid-glass-pill${compacting ? ' capsule-compacting' : ''}`}
        data-glass-tone={glassTone}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title={
          !sidecarReady
            ? 'AI 会话桥接待连接（点击查看启用指引或重新检测）'
            : compacting
              ? '上下文保活压缩中…'
              : `当前模型：${currentModel.label}（点击切换模型或管理永久会话）`
        }
      >
        {compacting ? (
          <LuminousRingSpinner size={13.5} thickness={2} glow={false} />
        ) : (
          <Sparkles size={13} color="var(--pw-accent)" />
        )}
        <span data-qg-glyph="">
          {compacting ? '上下文保活压缩中…' : currentModel.shortLabel}
        </span>
        <span
          className={`pw-status-dot ${
            !sidecarReady
              ? 'offline'
              : project.turnsSinceLastCompact > 0
                ? 'pending'
                : 'ready'
          }`}
          title={
            !sidecarReady
              ? 'AI 会话桥接待连接'
              : project.turnsSinceLastCompact > 0
                ? `有 ${project.turnsSinceLastCompact} 轮新增对话，下次打开自动压缩`
                : '永久会话状态良好'
          }
        />
        <ChevronDown size={12} style={{ opacity: 0.6 }} />
      </button>
    </div>
  );
};
