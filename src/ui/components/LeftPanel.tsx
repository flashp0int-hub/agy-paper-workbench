import React, { useState } from 'react';
import type { OutlineItem } from '../../shared/types';
import type { PageThumbnailSnippet } from '../lib/paper-pagination';
import { useGlassTabs } from '../lib/qyin-glass-bridge';

interface LeftPanelProps {
  open: boolean;
  pageSnippets: PageThumbnailSnippet[];
  activePage: number;
  outline: OutlineItem[];
  activeHeadingId?: string;
  onJumpToPage: (pageNumber: number) => void;
  onJumpToHeading: (item: OutlineItem) => void;
}

export const LeftPanel: React.FC<LeftPanelProps> = ({
  open,
  pageSnippets,
  activePage,
  outline,
  activeHeadingId,
  onJumpToPage,
  onJumpToHeading,
}) => {
  const [tab, setTab] = useState<'pages' | 'outline'>('pages');
  const tabsRef = useGlassTabs<HTMLDivElement>(tab, {
    keyboard: true,
    inset: 3,
    reflection: 'soft',
  });

  return (
    <aside className={`pw-left-panel frosted-panel${open ? '' : ' collapsed'}`}>
      <div className="pw-panel-header">
        <div ref={tabsRef} className="segmented-control" role="tablist" aria-label="左侧导航">
          <button
            type="button"
            role="tab"
            data-qg-tab=""
            aria-selected={tab === 'pages'}
            className={`segmented-btn${tab === 'pages' ? ' active' : ''}`}
            onClick={() => setTab('pages')}
          >
            <span data-qg-text="">页面浏览</span>
          </button>
          <button
            type="button"
            role="tab"
            data-qg-tab=""
            aria-selected={tab === 'outline'}
            className={`segmented-btn${tab === 'outline' ? ' active' : ''}`}
            onClick={() => setTab('outline')}
          >
            <span data-qg-text="">大纲</span>
          </button>
        </div>
      </div>

      <div className="pw-panel-scroll">
        {tab === 'pages' ? (
          <div className="pw-thumb-list">
            {pageSnippets.map((snippet) => (
              <button
                key={snippet.pageNumber}
                type="button"
                className={`pw-thumb-item${activePage === snippet.pageNumber ? ' active' : ''}`}
                onClick={() => onJumpToPage(snippet.pageNumber)}
              >
                <div className="pw-thumb-frame">
                  {snippet.empty ? (
                    <div
                      style={{
                        flex: 1,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 9.5,
                        color: 'var(--pw-paper-muted)',
                        opacity: 0.55,
                      }}
                    >
                      空白页
                    </div>
                  ) : (
                    <div className="pw-thumb-preview-text">
                      {snippet.lines.map((line, i) =>
                        line.text ? (
                          <div
                            key={i}
                            style={{
                              fontWeight: line.isHeading ? 700 : 400,
                              fontSize: line.isHeading ? 4.3 : 3.4,
                              marginTop: line.isHeading ? 2 : 0,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              opacity: line.isHeading ? 0.92 : 0.68,
                            }}
                          >
                            {line.text}
                          </div>
                        ) : (
                          <div
                            key={i}
                            className={`pw-thumb-line${line.isHeading ? ' heading' : ''}`}
                            style={{ width: `${line.widthPct}%` }}
                          />
                        )
                      )}
                    </div>
                  )}
                  <div
                    style={{
                      position: 'absolute',
                      bottom: 5,
                      left: 0,
                      right: 0,
                      textAlign: 'center',
                      fontSize: 6.5,
                      fontVariantNumeric: 'tabular-nums',
                      color: 'var(--pw-paper-muted)',
                      opacity: 0.62,
                    }}
                  >
                    {snippet.pageNumber}
                  </div>
                </div>
                <span className="pw-thumb-label">第 {snippet.pageNumber} 页</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="pw-outline-list">
            {outline.length === 0 ? (
              <div
                style={{
                  fontSize: 12,
                  color: 'var(--pw-text-tertiary)',
                  padding: '20px 8px',
                  textAlign: 'center',
                  lineHeight: 1.55,
                }}
              >
                添加 H1–H4 标题后
                <br />
                此处将自动生成论文大纲
              </div>
            ) : (
              outline.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`pw-outline-item level-${item.level}${
                    activeHeadingId === item.id ? ' active' : ''
                  }`}
                  aria-current={activeHeadingId === item.id ? 'location' : undefined}
                  onClick={() => onJumpToHeading(item)}
                  title={`${item.text}（约 ${item.charCount} 字）`}
                >
                  <span className="pw-outline-text">{item.text}</span>
                  <span className="pw-outline-count">{item.charCount}</span>
                </button>
              ))
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
