import React, { useEffect, useState } from 'react';

export interface LuminousRingProps {
  size?: number;
  thickness?: number;
  glow?: boolean;
  label?: string;
  sublabel?: string;
  showTimer?: boolean;
  startedAt?: number;
  onCancel?: () => void;
  cancelLabel?: string;
}

/**
 * Conic-gradient luminous ring marquee (圆环跑马灯).
 * Replaces all raw thinking traces with a serene, jewel-like spinning ring.
 */
export const LuminousRingSpinner: React.FC<{
  size?: number;
  thickness?: number;
  glow?: boolean;
}> = ({ size = 20, thickness = 2.4, glow = true }) => (
  <span
    className="luminous-ring-wrap"
    style={{ width: size, height: size }}
    aria-hidden="true"
  >
    {glow && <span className="luminous-ring-glow" />}
    <span
      className="luminous-ring-track"
      style={{ '--pw-ring-thickness': `${thickness}px` } as React.CSSProperties}
    />
    <span
      className="luminous-ring"
      style={
        {
          width: size,
          height: size,
          '--pw-ring-thickness': `${thickness}px`,
        } as React.CSSProperties
      }
    />
  </span>
);

export const LuminousRingCard: React.FC<LuminousRingProps> = ({
  size = 24,
  thickness = 2.6,
  glow = true,
  label = '正在研读所选文献并生成…',
  sublabel,
  showTimer = true,
  startedAt,
  onCancel,
  cancelLabel = '取消',
}) => {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!showTimer) return;
    const base = startedAt ?? Date.now();
    const tick = () => setElapsedSec(Math.max(0, (Date.now() - base) / 1000));
    tick();
    const id = window.setInterval(tick, 100);
    return () => window.clearInterval(id);
  }, [showTimer, startedAt]);

  return (
    <div className="marquee-row" role="status" aria-live="polite">
      <LuminousRingSpinner size={size} thickness={thickness} glow={glow} />
      <div className="marquee-meta">
        <div className="marquee-label">
          <span>{label}</span>
        </div>
        <div className="marquee-sub">
          {sublabel ? `${sublabel} · ` : ''}
          {showTimer ? `${elapsedSec.toFixed(1)}s` : ''}
        </div>
      </div>
      {onCancel && (
        <button
          type="button"
          className="glass-btn"
          style={{ padding: '3.5px 9px', fontSize: 11.5 }}
          onClick={onCancel}
        >
          {cancelLabel}
        </button>
      )}
    </div>
  );
};
