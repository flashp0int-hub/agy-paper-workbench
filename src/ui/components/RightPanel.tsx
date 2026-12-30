import React, { useState } from 'react';
import type {
  StyleDNA,
  StyleExtractJobStatus,
  StyleStrength,
  ZoteroCollectionNode,
  ZoteroItemRecord,
  ZoteroStatus,
} from '../../shared/types';
import { useGlassTabs } from '../lib/qyin-glass-bridge';
import { StylePanel } from './StylePanel';
import { ZoteroPanel } from './ZoteroPanel';

interface RightPanelProps {
  open: boolean;
  styles: StyleDNA[];
  activeStyleId: string | null;
  styleEnabled: boolean;
  styleStrength: StyleStrength;
  extractJob: StyleExtractJobStatus | null;
  uploadedLabels: string[];
  zoteroStatus: ZoteroStatus;
  collections: ZoteroCollectionNode[];
  zoteroItems: ZoteroItemRecord[];
  selectedZoteroKeys: string[];
  syncingZotero: boolean;
  onSelectStyle: (id: string) => void;
  onToggleStyleEnabled: (enabled: boolean) => void;
  onChangeStyleStrength: (strength: StyleStrength) => void;
  onUpdateStyle: (style: StyleDNA) => void;
  onUploadStyleFile: (file: File) => Promise<void>;
  onStartStyleExtract: (name: string, scope: 'global' | 'project') => void;
  onToggleZoteroItem: (itemKey: string) => void;
  onSetSelectedZoteroItems: (keys: string[]) => void;
  onSyncZotero: () => void;
  onPickZoteroDir: () => void;
  onSetManualZoteroDir: (dir: string) => void;
}

export const RightPanel: React.FC<RightPanelProps> = (props) => {
  const [tab, setTab] = useState<'style' | 'zotero'>('style');
  const tabsRef = useGlassTabs<HTMLDivElement>(tab, {
    keyboard: true,
    inset: 3,
    reflection: 'soft',
  });

  return (
    <aside className={`pw-right-panel frosted-panel${props.open ? '' : ' collapsed'}`}>
      <div className="pw-panel-header">
        <div ref={tabsRef} className="segmented-control" role="tablist" aria-label="右侧检查器">
          <button
            type="button"
            role="tab"
            data-qg-tab=""
            aria-selected={tab === 'style'}
            className={`segmented-btn${tab === 'style' ? ' active' : ''}`}
            onClick={() => setTab('style')}
          >
            <span data-qg-text="">文风模拟</span>
          </button>
          <button
            type="button"
            role="tab"
            data-qg-tab=""
            aria-selected={tab === 'zotero'}
            className={`segmented-btn${tab === 'zotero' ? ' active' : ''}`}
            onClick={() => setTab('zotero')}
          >
            <span data-qg-text="">文献库藏</span>
          </button>
        </div>
      </div>

      <div className="pw-panel-scroll">
        {tab === 'style' ? (
          <StylePanel
            styles={props.styles}
            activeStyleId={props.activeStyleId}
            styleEnabled={props.styleEnabled}
            styleStrength={props.styleStrength}
            selectedZoteroKeys={props.selectedZoteroKeys}
            zoteroItems={props.zoteroItems}
            extractJob={props.extractJob}
            uploadedLabels={props.uploadedLabels}
            onSelectStyle={props.onSelectStyle}
            onToggleEnabled={props.onToggleStyleEnabled}
            onChangeStrength={props.onChangeStyleStrength}
            onUpdateStyle={props.onUpdateStyle}
            onUploadFile={props.onUploadStyleFile}
            onStartExtract={props.onStartStyleExtract}
          />
        ) : (
          <ZoteroPanel
            status={props.zoteroStatus}
            collections={props.collections}
            items={props.zoteroItems}
            selectedItemKeys={props.selectedZoteroKeys}
            syncing={props.syncingZotero}
            onToggleItem={props.onToggleZoteroItem}
            onSetSelectedItems={props.onSetSelectedZoteroItems}
            onSync={props.onSyncZotero}
            onPickZoteroDir={props.onPickZoteroDir}
            onSetManualDir={props.onSetManualZoteroDir}
          />
        )}
      </div>
    </aside>
  );
};
