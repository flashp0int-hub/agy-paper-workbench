import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderCog,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type {
  ZoteroCollectionNode,
  ZoteroItemRecord,
  ZoteroStatus,
} from '../../shared/types';
import { formatAuthorsLabel } from '../../shared/gbt7714';

interface ZoteroPanelProps {
  status: ZoteroStatus;
  collections: ZoteroCollectionNode[];
  items: ZoteroItemRecord[];
  selectedItemKeys: string[];
  syncing: boolean;
  onToggleItem: (itemKey: string) => void;
  onSetSelectedItems: (itemKeys: string[]) => void;
  onSync: () => void;
  onPickZoteroDir: () => void;
  onSetManualDir: (dir: string) => void;
}

function collectNodeItemKeys(node: ZoteroCollectionNode): string[] {
  const keys = [...node.itemKeys];
  for (const child of node.children) {
    keys.push(...collectNodeItemKeys(child));
  }
  return Array.from(new Set(keys));
}

/**
 * Continuous hairline-divided Zotero editorial inspector (zero stacked card bloat).
 */
export const ZoteroPanel: React.FC<ZoteroPanelProps> = ({
  status,
  collections,
  items,
  selectedItemKeys,
  syncing,
  onToggleItem,
  onSetSelectedItems,
  onSync,
  onPickZoteroDir,
  onSetManualDir,
}) => {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    collections.forEach((c) => {
      init[c.key] = true;
    });
    return init;
  });
  const [showManualDir, setShowManualDir] = useState(false);
  const [manualDir, setManualDir] = useState(status.dataDir || '');

  const selectedSet = useMemo(() => new Set(selectedItemKeys), [selectedItemKeys]);
  const itemsByKey = useMemo(
    () => Object.fromEntries(items.map((item) => [item.key, item])),
    [items]
  );

  const normalizedQ = query.trim().toLowerCase();
  const matchesQuery = (item: ZoteroItemRecord) => {
    if (!normalizedQ) return true;
    return (
      item.title.toLowerCase().includes(normalizedQ) ||
      formatAuthorsLabel(item).toLowerCase().includes(normalizedQ) ||
      (item.publication || '').toLowerCase().includes(normalizedQ) ||
      (item.year || '').includes(normalizedQ)
    );
  };

  const toggleCollection = (node: ZoteroCollectionNode) => {
    const keys = collectNodeItemKeys(node);
    const allSelected = keys.length > 0 && keys.every((k) => selectedSet.has(k));
    const next = new Set(selectedSet);
    if (allSelected) {
      keys.forEach((k) => next.delete(k));
    } else {
      keys.forEach((k) => next.add(k));
    }
    onSetSelectedItems(Array.from(next));
  };

  const renderCollection = (node: ZoteroCollectionNode, depth = 0) => {
    const allKeys = collectNodeItemKeys(node);
    const selectedCount = allKeys.filter((k) => selectedSet.has(k)).length;
    const isChecked = allKeys.length > 0 && selectedCount === allKeys.length;
    const isIndeterminate = selectedCount > 0 && selectedCount < allKeys.length;
    const isOpen = expanded[node.key] ?? depth === 0;

    const directItems = node.itemKeys
      .map((k) => itemsByKey[k])
      .filter((x): x is ZoteroItemRecord => !!x && matchesQuery(x));

    if (normalizedQ && directItems.length === 0 && node.children.length === 0) {
      return null;
    }

    return (
      <div key={node.key} style={{ marginLeft: depth * 12 }}>
        <div className="pw-tree-node">
          <button
            type="button"
            className="pw-chip-x"
            style={{ width: 16, height: 16, justifyContent: 'center' }}
            onClick={() => setExpanded((prev) => ({ ...prev, [node.key]: !isOpen }))}
            aria-label={isOpen ? '折叠' : '展开'}
          >
            {isOpen ? <ChevronDown size={12.5} /> : <ChevronRight size={12.5} />}
          </button>
          <input
            type="checkbox"
            className="pw-checkbox"
            checked={isChecked}
            ref={(el) => {
              if (el) el.indeterminate = isIndeterminate;
            }}
            onChange={() => toggleCollection(node)}
            aria-label={`勾选集合 ${node.name}`}
          />
          <Folder size={13} color="var(--pw-accent)" style={{ flexShrink: 0 }} />
          <span
            style={{
              flex: 1,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              fontWeight: 500,
            }}
            onClick={() => setExpanded((prev) => ({ ...prev, [node.key]: !isOpen }))}
          >
            {node.name}
          </span>
          <span
            style={{
              fontSize: 10.5,
              color: 'var(--pw-text-tertiary)',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {selectedCount}/{allKeys.length}
          </span>
        </div>

        {isOpen && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            {directItems.map((item) => (
              <label key={`${node.key}-${item.key}`} className="pw-paper-row" style={{ marginLeft: 18 }}>
                <input
                  type="checkbox"
                  className="pw-checkbox"
                  checked={selectedSet.has(item.key)}
                  onChange={() => onToggleItem(item.key)}
                  style={{ marginTop: 2 }}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="pw-paper-row-title">{item.title}</div>
                  <div className="pw-paper-row-meta">
                    {formatAuthorsLabel(item)} · {item.year || 'n.d.'}
                    {item.publication ? ` · ${item.publication}` : ''}
                    {item.indexedChunkCount > 0 ? ` · ${item.indexedChunkCount}块` : ''}
                  </div>
                </div>
              </label>
            ))}
            {node.children.map((child) => renderCollection(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div>
      {/* Section 1: Connection Status & Actions */}
      <section className="pw-inspector-section">
        <div className="pw-section-head">
          <span className="pw-section-title">本地库连接</span>
          <span className={`pw-badge ${status.found ? 'pw-badge-success' : 'pw-badge-warning'}`}>
            {status.found ? `已索引 ${status.indexedChunkCount} 块` : '未定位目录'}
          </span>
        </div>
        <div style={{ fontSize: 11, color: 'var(--pw-text-tertiary)', wordBreak: 'break-all' }}>
          {status.dataDir || '尚未检测到 Zotero 数据目录'}
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="glass-btn"
            style={{ flex: 1, padding: '5px 8px', fontSize: 11.5 }}
            onClick={onSync}
            disabled={syncing}
          >
            <RefreshCw size={12} className={syncing ? 'luminous-ring-spin' : undefined} />
            <span>{syncing ? '刷新中…' : '刷新本地库'}</span>
          </button>
          <button
            type="button"
            className="glass-btn"
            style={{ flex: 1, padding: '5px 8px', fontSize: 11.5 }}
            onClick={() => {
              onPickZoteroDir();
              setShowManualDir(true);
            }}
          >
            <FolderCog size={12} />
            <span>设置目录</span>
          </button>
        </div>

        {showManualDir && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (manualDir.trim()) {
                onSetManualDir(manualDir.trim());
                setShowManualDir(false);
              }
            }}
            style={{ display: 'flex', gap: 5, paddingTop: 2 }}
          >
            <input
              className="pw-input"
              style={{ height: 28, fontSize: 11 }}
              aria-label="Zotero 数据目录路径"
              placeholder="手动粘贴 Zotero 目录路径…"
              value={manualDir}
              onChange={(e) => setManualDir(e.target.value)}
            />
            <button
              type="submit"
              className="glass-btn glass-btn-primary"
              style={{ height: 28, padding: '0 9px' }}
            >
              应用
            </button>
            <button
              type="button"
              className="pw-close-btn"
              style={{ width: 28, height: 28, minWidth: 28 }}
              onClick={() => setShowManualDir(false)}
              aria-label="取消设置目录"
              title="取消"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </form>
        )}
      </section>

      {/* Section 2: Empty Onboarding OR Searchable Tree */}
      {!status.found || items.length === 0 ? (
        <section
          className="pw-inspector-section"
          style={{ alignItems: 'center', textAlign: 'center', padding: '28px 6px' }}
        >
          <Folder size={22} color="var(--pw-accent)" style={{ opacity: 0.72 }} />
          <div style={{ fontSize: 12.5, fontWeight: 600 }}>暂未读取到本地文献</div>
          <div style={{ fontSize: 11.5, color: 'var(--pw-text-secondary)', lineHeight: 1.55 }}>
            请确认已安装 Zotero，或点击上方「设置目录」指定包含 <code>zotero.sqlite</code> 的路径；
            即使关闭 Zotero 也可安全只读读取。
          </div>
          <button
            type="button"
            className="glass-btn glass-btn-primary"
            onClick={() => setShowManualDir(true)}
          >
            指定 Zotero 数据目录
          </button>
        </section>
      ) : (
        <section className="pw-inspector-section">
          <div className="pw-search-box">
            <Search size={13} color="var(--pw-text-tertiary)" aria-hidden="true" />
            <input
              aria-label="检索本地 Zotero 文献"
              placeholder="检索标题、作者、期刊或年份…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="pw-search-clear"
                onClick={() => setQuery('')}
                aria-label="清空文献检索词"
                title="清空"
              >
                <X size={11} aria-hidden="true" />
              </button>
            )}
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 11,
              color: 'var(--pw-text-secondary)',
            }}
          >
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>
              零造句范围：<strong style={{ color: 'var(--pw-accent)' }}>{selectedItemKeys.length}</strong> 篇
            </span>
            <button
              type="button"
              className="pw-tb-btn"
              style={{ height: 22, padding: '0 6px', fontSize: 11 }}
              onClick={() =>
                onSetSelectedItems(
                  selectedItemKeys.length === items.length ? [] : items.map((i) => i.key)
                )
              }
            >
              {selectedItemKeys.length === items.length ? '清空' : '全选'}
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {collections.length > 0
              ? collections.map((col) => renderCollection(col))
              : items.filter(matchesQuery).map((item) => (
                  <label key={item.key} className="pw-paper-row">
                    <input
                      type="checkbox"
                      className="pw-checkbox"
                      checked={selectedSet.has(item.key)}
                      onChange={() => onToggleItem(item.key)}
                      style={{ marginTop: 2 }}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="pw-paper-row-title">{item.title}</div>
                      <div className="pw-paper-row-meta">
                        {formatAuthorsLabel(item)} · {item.year || 'n.d.'}
                      </div>
                    </div>
                  </label>
                ))}
          </div>
        </section>
      )}
    </div>
  );
};
