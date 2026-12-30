import React from 'react';
import { AlertTriangle, RefreshCw, X } from 'lucide-react';

interface SidecarBannerProps {
  message?: string;
  checking?: boolean;
  onRetry: () => void;
  onDismiss: () => void;
}

/**
 * Pure in-UI Sidecar guidance banner.
 * Never renders broken customization:// links inside sandboxed MCP App iframe.
 */
export const SidecarBanner: React.FC<SidecarBannerProps> = ({
  message,
  checking,
  onRetry,
  onDismiss,
}) => (
  <div className="pw-sidecar-banner" role="alert">
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
      <AlertTriangle size={14} color="var(--pw-warning)" style={{ flexShrink: 0 }} />
      <span style={{ lineHeight: 1.4 }}>
        <strong>AI 会话桥接未就绪：</strong>
        {message ||
          '请在 Antigravity 左侧「插件 → 已安装 → 论文工作台」启用本插件并确认权限，然后点击重新检测。文档编辑与 Zotero 浏览可正常使用。'}
      </span>
    </div>
    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
      <button
        type="button"
        className="glass-btn"
        style={{ padding: '3px 8px', fontSize: 11.5 }}
        onClick={onRetry}
        disabled={checking}
      >
        <RefreshCw size={12} className={checking ? 'luminous-ring-spin' : undefined} />
        {checking ? '检测中…' : '重新检测'}
      </button>
      <button
        type="button"
        className="glass-btn glass-btn-ghost"
        style={{ padding: '3px 5px' }}
        onClick={onDismiss}
        title="暂隐提示"
      >
        <X size={13} />
      </button>
    </div>
  </div>
);
