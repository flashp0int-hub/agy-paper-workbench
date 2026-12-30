import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  BookOpen,
  ChevronDown,
  Download,
  FilePlus2,
  FolderOpen,
  Indent,
  Italic,
  List,
  ListOrdered,
  Moon,
  PanelLeft,
  PanelRight,
  Pencil,
  Sigma,
  Subscript,
  Sun,
  Superscript,
  Table2,
  Trash2,
  Underline,
  Upload,
} from 'lucide-react';
import type { Editor } from '@tiptap/react';
import type { DocFontFamily, PaperTint, ProjectMeta, ThemeConfig } from '../../shared/types';
import {
  makeChromePopoverGlassOpts,
  useGlassSurface,
  type GlassTone,
} from '../lib/qyin-glass-bridge';

interface GlassDropdownProps {
  tone: GlassTone;
  className?: string;
  style?: React.CSSProperties;
  innerRef: React.MutableRefObject<HTMLDivElement | null>;
  children: React.ReactNode;
}

const GlassDropdown: React.FC<GlassDropdownProps> = ({
  tone,
  className = '',
  style,
  innerRef,
  children,
}) => {
  const glassRef = useGlassSurface<HTMLDivElement>(makeChromePopoverGlassOpts(tone));
  const content = (
    <div
      ref={(node) => {
        glassRef.current = node;
        innerRef.current = node;
      }}
      className={`pw-dropdown-menu liquid-glass-strong animate-float-in-up ${className}`}
      data-glass-tone={tone}
      style={style}
    >
      {children}
    </div>
  );
  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};

interface TopBarProps {
  activeProject: ProjectMeta;
  projects: ProjectMeta[];
  wordCount: number;
  theme: ThemeConfig;
  chromeGlassTone: GlassTone;
  leftOpen: boolean;
  rightOpen: boolean;
  editor: Editor | null;
  previewMode: boolean;
  saveStatus: 'saved' | 'saving' | 'dirty';
  onSelectProject: (id: string) => void;
  onCreateProject: (name: string) => void;
  onRenameProject: (id: string, name: string) => void;
  onDeleteProject: (id: string) => void;
  onImportDocx: () => void;
  onExportDocx: () => void;
  onInsertInlineMath: () => void;
  onInsertBlockMath: () => void;
  onOpenInsertCitation: () => void;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onChangeTheme: (patch: Partial<ThemeConfig>) => void;
}

const FONT_SIZE_OPTIONS = [
  { label: '五号', value: '10.5pt' },
  { label: '小四', value: '12pt' },
  { label: '四号', value: '14pt' },
  { label: '小三', value: '15pt' },
  { label: '三号', value: '16pt' },
];

const FONT_FAMILY_OPTIONS: Array<{ label: string; value: DocFontFamily }> = [
  { label: '宋体', value: 'SimSun' },
  { label: '黑体', value: 'SimHei' },
  { label: '仿宋', value: 'FangSong' },
  { label: '楷体', value: 'KaiTi' },
  { label: 'Times New Roman', value: 'Times New Roman' },
];

const PAPER_SWATCHES: Array<{ tint: PaperTint; label: string; color: string }> = [
  { tint: 'white', label: '纯白', color: '#ffffff' },
  { tint: 'warm', label: '暖米白', color: '#faf5ea' },
  { tint: 'dark', label: '护眼暗纸', color: '#23252b' },
];

export const TopBar: React.FC<TopBarProps> = ({
  activeProject,
  projects,
  wordCount,
  theme,
  chromeGlassTone,
  leftOpen,
  rightOpen,
  editor,
  previewMode,
  saveStatus,
  onSelectProject,
  onCreateProject,
  onRenameProject,
  onDeleteProject,
  onImportDocx,
  onExportDocx,
  onInsertInlineMath,
  onInsertBlockMath,
  onOpenInsertCitation,
  onToggleLeft,
  onToggleRight,
  onChangeTheme,
}) => {
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [mathMenuOpen, setMathMenuOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState('');

  const projBtnRef = useRef<HTMLButtonElement>(null);
  const themeBtnRef = useRef<HTMLButtonElement>(null);
  const mathBtnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        menuRef.current?.contains(target) ||
        projBtnRef.current?.contains(target) ||
        themeBtnRef.current?.contains(target) ||
        mathBtnRef.current?.contains(target)
      ) {
        return;
      }
      setProjectMenuOpen(false);
      setThemeMenuOpen(false);
      setMathMenuOpen(false);
    };
    window.addEventListener('mousedown', onDocClick);
    return () => window.removeEventListener('mousedown', onDocClick);
  }, []);

  const currentHeadingValue = (() => {
    if (!editor) return 'p';
    if (editor.isActive('heading', { level: 1 })) return 'h1';
    if (editor.isActive('heading', { level: 2 })) return 'h2';
    if (editor.isActive('heading', { level: 3 })) return 'h3';
    return 'p';
  })();

  const handleHeadingChange = (val: string) => {
    if (!editor) return;
    if (val === 'p') editor.chain().focus().setParagraph().run();
    else if (val === 'h1') editor.chain().focus().setHeading({ level: 1 }).run();
    else if (val === 'h2') editor.chain().focus().setHeading({ level: 2 }).run();
    else if (val === 'h3') editor.chain().focus().setHeading({ level: 3 }).run();
  };

  const handleFontChange = (font: string) => {
    if (!editor) return;
    const cssFont =
      font === 'SimSun'
        ? 'var(--pw-font-song)'
        : font === 'SimHei'
          ? 'var(--pw-font-hei)'
          : font === 'FangSong'
            ? 'var(--pw-font-fangsong)'
            : font === 'KaiTi'
              ? '"Times New Roman", "KaiTi", "STKaiti", serif'
              : '"Times New Roman", serif';
    editor.chain().focus().setFontFamily(cssFont).run();
  };

  const handleToggleIndent = () => {
    if (!editor) return;
    const cur = editor.getAttributes('paragraph').indent !== false;
    editor.chain().focus().updateAttributes('paragraph', { indent: !cur }).run();
  };

  const handleInsertTable = () => {
    if (!editor) return;
    editor.chain().focus().insertTable({ rows: 3, cols: 4, withHeaderRow: true }).run();
  };

  const applyFontSize = (size: string) => {
    if (!editor) return;
    editor.chain().focus().setMark('textStyle', { fontSize: size }).run();
  };

  const projRect = projBtnRef.current?.getBoundingClientRect();
  const themeRect = themeBtnRef.current?.getBoundingClientRect();
  const mathRect = mathBtnRef.current?.getBoundingClientRect();

  return (
    <header className="pw-topbar frosted-chrome">
      {/* Zone 1: Project Switcher + Import / Export */}
      <div className="pw-topbar-group" style={{ flexShrink: 0 }}>
          <button
            ref={projBtnRef}
            type="button"
            className="pw-project-trigger"
            onClick={() => {
              setProjectMenuOpen((v) => !v);
              setThemeMenuOpen(false);
              setMathMenuOpen(false);
            }}
            aria-haspopup="menu"
            aria-expanded={projectMenuOpen}
            aria-label={`当前项目：${activeProject.name}，点击切换或管理`}
            title="切换或管理论文项目"
          >
            <FolderOpen size={13.5} color="var(--pw-accent)" aria-hidden="true" style={{ flexShrink: 0 }} />
            <span className="pw-project-trigger-name">{activeProject.name}</span>
            <ChevronDown size={12} aria-hidden="true" style={{ opacity: 0.65, flexShrink: 0 }} />
          </button>

        <button
          type="button"
          className="pw-tb-btn"
          onClick={onImportDocx}
          aria-label="导入 Word 文档"
          title="导入 .docx Word 文档"
        >
          <Upload size={13.5} aria-hidden="true" />
          <span className="pw-tb-label-hide-sm">导入</span>
        </button>
        <button
          type="button"
          className="pw-tb-btn"
          onClick={onExportDocx}
          aria-label="导出规范排版 Word 文档"
          title="导出规范排版 .docx（含 GB/T 7714 参考文献与 OMML 公式）"
        >
          <Download size={13.5} aria-hidden="true" />
          <span className="pw-tb-label-hide-sm">导出</span>
        </button>
      </div>

      {/* Zone 2: Scrollable Chinese Academic Formatting Controls with subtle edge fade */}
      <div className="pw-topbar-center-wrap">
        <div className="pw-topbar-center" role="toolbar" aria-label="论文排版工具栏">
          <select
            className="pw-tb-select"
            value={currentHeadingValue}
            onChange={(e) => handleHeadingChange(e.target.value)}
            aria-label="段落样式"
            style={{ width: 72 }}
          >
            <option value="p">正文</option>
            <option value="h1">标题 1</option>
            <option value="h2">标题 2</option>
            <option value="h3">标题 3</option>
          </select>

          <select
            className="pw-tb-select"
            defaultValue="SimSun"
            onChange={(e) => handleFontChange(e.target.value)}
            aria-label="字体"
            style={{ width: 78 }}
          >
            {FONT_FAMILY_OPTIONS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>

          <select
            className="pw-tb-select"
            defaultValue="12pt"
            onChange={(e) => applyFontSize(e.target.value)}
            aria-label="字号"
            style={{ width: 64 }}
          >
            {FONT_SIZE_OPTIONS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>

          <span className="pw-tb-divider" />

          <button
            type="button"
            className={`pw-tb-btn${editor?.isActive('bold') ? ' active' : ''}`}
            onClick={() => editor?.chain().focus().toggleBold().run()}
            aria-label="加粗"
            aria-pressed={Boolean(editor?.isActive('bold'))}
            title="加粗 (Ctrl+B)"
          >
            <Bold size={13.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`pw-tb-btn${editor?.isActive('italic') ? ' active' : ''}`}
            onClick={() => editor?.chain().focus().toggleItalic().run()}
            aria-label="斜体"
            aria-pressed={Boolean(editor?.isActive('italic'))}
            title="斜体 (Ctrl+I)"
          >
            <Italic size={13.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`pw-tb-btn${editor?.isActive('underline') ? ' active' : ''}`}
            onClick={() => editor?.chain().focus().toggleUnderline().run()}
            aria-label="下划线"
            aria-pressed={Boolean(editor?.isActive('underline'))}
            title="下划线 (Ctrl+U)"
          >
            <Underline size={13.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`pw-tb-btn${editor?.isActive('superscript') ? ' active' : ''}`}
            onClick={() => editor?.chain().focus().toggleSuperscript().run()}
            aria-label="上标"
            aria-pressed={Boolean(editor?.isActive('superscript'))}
            title="上标"
          >
            <Superscript size={13.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`pw-tb-btn${editor?.isActive('subscript') ? ' active' : ''}`}
            onClick={() => editor?.chain().focus().toggleSubscript().run()}
            aria-label="下标"
            aria-pressed={Boolean(editor?.isActive('subscript'))}
            title="下标"
          >
            <Subscript size={13.5} aria-hidden="true" />
          </button>

          <span className="pw-tb-divider" />

          <button
            type="button"
            className={`pw-tb-btn${editor?.getAttributes('paragraph').indent !== false ? ' active' : ''}`}
            onClick={handleToggleIndent}
            aria-label="首行缩进两字符"
            aria-pressed={editor?.getAttributes('paragraph').indent !== false}
            title="首行缩进两字符 (2em)"
          >
            <Indent size={13.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`pw-tb-btn${editor?.isActive({ textAlign: 'left' }) ? ' active' : ''}`}
            onClick={() => editor?.chain().focus().setTextAlign('left').run()}
            aria-label="左对齐"
            aria-pressed={Boolean(editor?.isActive({ textAlign: 'left' }))}
            title="左对齐"
          >
            <AlignLeft size={13.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`pw-tb-btn${editor?.isActive({ textAlign: 'center' }) ? ' active' : ''}`}
            onClick={() => editor?.chain().focus().setTextAlign('center').run()}
            aria-label="居中"
            aria-pressed={Boolean(editor?.isActive({ textAlign: 'center' }))}
            title="居中"
          >
            <AlignCenter size={13.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`pw-tb-btn${editor?.isActive({ textAlign: 'right' }) ? ' active' : ''}`}
            onClick={() => editor?.chain().focus().setTextAlign('right').run()}
            aria-label="右对齐"
            aria-pressed={Boolean(editor?.isActive({ textAlign: 'right' }))}
            title="右对齐"
          >
            <AlignRight size={13.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`pw-tb-btn${editor?.isActive({ textAlign: 'justify' }) ? ' active' : ''}`}
            onClick={() => editor?.chain().focus().setTextAlign('justify').run()}
            aria-label="两端对齐"
            aria-pressed={Boolean(editor?.isActive({ textAlign: 'justify' }))}
            title="两端对齐"
          >
            <AlignJustify size={13.5} aria-hidden="true" />
          </button>

          <span className="pw-tb-divider" />

          <button
            type="button"
            className={`pw-tb-btn${editor?.isActive('bulletList') ? ' active' : ''}`}
            onClick={() => editor?.chain().focus().toggleBulletList().run()}
            aria-label="无序列表"
            aria-pressed={Boolean(editor?.isActive('bulletList'))}
            title="无序列表"
          >
            <List size={13.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`pw-tb-btn${editor?.isActive('orderedList') ? ' active' : ''}`}
            onClick={() => editor?.chain().focus().toggleOrderedList().run()}
            aria-label="有序列表"
            aria-pressed={Boolean(editor?.isActive('orderedList'))}
            title="有序列表"
          >
            <ListOrdered size={13.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="pw-tb-btn"
            onClick={handleInsertTable}
            aria-label="插入三线学术表格"
            title="插入三线学术表格"
          >
            <Table2 size={13.5} aria-hidden="true" />
          </button>
          <button
            ref={mathBtnRef}
            type="button"
            className={`pw-tb-btn${mathMenuOpen ? ' active' : ''}`}
            onClick={() => {
              setMathMenuOpen((v) => !v);
              setProjectMenuOpen(false);
              setThemeMenuOpen(false);
            }}
            aria-haspopup="menu"
            aria-expanded={mathMenuOpen}
            aria-label="插入 LaTeX 公式"
            title="插入 LaTeX / KaTeX 公式"
          >
            <Sigma size={13.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="pw-tb-btn"
            onClick={onOpenInsertCitation}
            aria-label="手动插入 Zotero 引文"
            title="手动插入 Zotero 引文 (GB/T 7714)"
          >
            <BookOpen size={13.5} aria-hidden="true" />
            <span className="pw-tb-label-hide-sm">引文</span>
          </button>
        </div>
      </div>

      {/* Zone 3: Word Count + Theme/Paper + Panel Toggles */}
      <div className="pw-topbar-group" style={{ flexShrink: 0 }}>
        {previewMode && (
          <span className="pw-preview-badge pw-tb-label-hide-sm" title="独立预览模式（Mock 数据）">
            预览
          </span>
        )}
        <span
          className="pw-wordcount-pill"
          title={
            saveStatus === 'saving'
              ? '正在自动保存…'
              : saveStatus === 'dirty'
                ? '待保存'
                : '已实时持久化'
          }
        >
          <span>{wordCount.toLocaleString()} 字</span>
          {saveStatus === 'saving' && <span style={{ opacity: 0.7 }}>· 保存中</span>}
        </span>

        <button
          ref={themeBtnRef}
          type="button"
          className={`pw-tb-btn${themeMenuOpen ? ' active' : ''}`}
          onClick={() => {
            setThemeMenuOpen((v) => !v);
            setProjectMenuOpen(false);
            setMathMenuOpen(false);
          }}
          aria-haspopup="menu"
          aria-expanded={themeMenuOpen}
          aria-label="外观与纸张底色"
          title="外观与纸张底色"
        >
          {theme.mode === 'ivory' ? <Sun size={14} aria-hidden="true" /> : <Moon size={14} aria-hidden="true" />}
        </button>

        <button
          type="button"
          className={`pw-tb-btn${leftOpen ? ' active' : ''}`}
          onClick={onToggleLeft}
          aria-label={leftOpen ? '收起左侧栏' : '展开左侧栏'}
          aria-pressed={leftOpen}
          title="展开/收起左侧栏（页面浏览 / 大纲）"
        >
          <PanelLeft size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`pw-tb-btn${rightOpen ? ' active' : ''}`}
          onClick={onToggleRight}
          aria-label={rightOpen ? '收起右侧栏' : '展开右侧栏'}
          aria-pressed={rightOpen}
          title="展开/收起右侧栏（文风模拟 / 文献库藏）"
        >
          <PanelRight size={14} aria-hidden="true" />
        </button>
      </div>

      {/* Project Switcher Dropdown */}
      {projectMenuOpen && projRect && (
        <GlassDropdown
          tone={chromeGlassTone}
          innerRef={menuRef}
          className="origin-top-left"
          style={{
            top: projRect.bottom + 6,
            left: Math.max(8, projRect.left),
            width: 284,
          }}
        >
          <div className="pw-model-group-label">论文项目（每篇永久绑定独立会话）</div>
          {projects.map((proj) => (
            <div key={proj.id} style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
              {renamingId === proj.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (renameVal.trim()) onRenameProject(proj.id, renameVal.trim());
                    setRenamingId(null);
                  }}
                  style={{ display: 'flex', flex: 1, gap: 4 }}
                >
                  <input
                    className="pw-input"
                    style={{ height: 28, fontSize: 12 }}
                    aria-label="重命名论文项目"
                    autoFocus
                    value={renameVal}
                    onChange={(e) => setRenameVal(e.target.value)}
                    onBlur={() => setRenamingId(null)}
                  />
                </form>
              ) : (
                <>
                  <button
                    type="button"
                    className={`pw-menu-item${proj.id === activeProject.id ? ' active' : ''}`}
                    style={{ flex: 1, minWidth: 0 }}
                    onClick={() => {
                      onSelectProject(proj.id);
                      setProjectMenuOpen(false);
                    }}
                  >
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {proj.name}
                    </span>
                    <span style={{ fontSize: 10.5, opacity: 0.7, flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
                      {proj.wordCount}字
                    </span>
                  </button>
                  <button
                    type="button"
                    className="pw-tb-btn"
                    style={{ width: 26, height: 26, minWidth: 26, padding: 0 }}
                    onClick={() => {
                      setRenamingId(proj.id);
                      setRenameVal(proj.name);
                    }}
                    aria-label={`重命名项目 ${proj.name}`}
                    title="重命名"
                  >
                    <Pencil size={11.5} aria-hidden="true" />
                  </button>
                  {projects.length > 1 && (
                    <button
                      type="button"
                      className="pw-tb-btn"
                      style={{
                        width: 26,
                        height: 26,
                        minWidth: 26,
                        padding: 0,
                        color: 'var(--pw-danger)',
                      }}
                      onClick={() => onDeleteProject(proj.id)}
                      aria-label={`删除项目 ${proj.name}`}
                      title="删除项目"
                    >
                      <Trash2 size={11.5} aria-hidden="true" />
                    </button>
                  )}
                </>
              )}
            </div>
          ))}
          <div className="pw-menu-sep" />
          {creating ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (newName.trim()) {
                  onCreateProject(newName.trim());
                  setNewName('');
                  setCreating(false);
                  setProjectMenuOpen(false);
                }
              }}
              style={{ display: 'flex', gap: 5 }}
            >
              <input
                className="pw-input"
                style={{ height: 28, fontSize: 12 }}
                aria-label="新论文项目标题"
                placeholder="新论文标题…"
                autoFocus
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <button
                type="submit"
                className="glass-btn glass-btn-primary"
                style={{ height: 28, padding: '0 10px', flexShrink: 0 }}
              >
                创建
              </button>
            </form>
          ) : (
            <button type="button" className="pw-menu-item" onClick={() => setCreating(true)}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <FilePlus2 size={13} color="var(--pw-accent)" />
                新建论文项目
              </span>
            </button>
          )}
        </GlassDropdown>
      )}

      {/* Math Menu */}
      {mathMenuOpen && mathRect && (
        <GlassDropdown
          tone={chromeGlassTone}
          innerRef={menuRef}
          className="origin-top"
          style={{ top: mathRect.bottom + 6, left: Math.max(8, mathRect.left - 40), minWidth: 174 }}
        >
          <button
            type="button"
            className="pw-menu-item"
            onClick={() => {
              onInsertInlineMath();
              setMathMenuOpen(false);
            }}
          >
            <span>行内公式</span>
            <span style={{ fontSize: 10.5, opacity: 0.65 }}>$x_i$</span>
          </button>
          <button
            type="button"
            className="pw-menu-item"
            onClick={() => {
              onInsertBlockMath();
              setMathMenuOpen(false);
            }}
          >
            <span>独立块级公式</span>
            <span style={{ fontSize: 10.5, opacity: 0.65 }}>$$…$$</span>
          </button>
        </GlassDropdown>
      )}

      {/* Theme & Paper Tint Popover */}
      {themeMenuOpen && themeRect && (
        <GlassDropdown
          tone={chromeGlassTone}
          innerRef={menuRef}
          className="origin-top-right"
          style={{
            top: themeRect.bottom + 6,
            right: Math.max(8, window.innerWidth - themeRect.right),
            width: 272,
            gap: 6,
          }}
        >
          <div className="pw-model-group-label">界面主题</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <button
              type="button"
              className={`pw-menu-item${theme.mode === 'ivory' ? ' active' : ''}`}
              onClick={() => onChangeTheme({ mode: 'ivory' })}
            >
              <span>昼间象牙纸感</span>
              <span style={{ fontSize: 10, opacity: 0.7 }}>默认</span>
            </button>
            <button
              type="button"
              className={`pw-menu-item${theme.mode === 'host' ? ' active' : ''}`}
              onClick={() => onChangeTheme({ mode: 'host' })}
            >
              <span>跟随 Antigravity 主题</span>
              <span style={{ fontSize: 10, opacity: 0.7 }}>含暗夜玻璃</span>
            </button>
          </div>
          <div className="pw-menu-sep" />
          <div className="pw-model-group-label">A4 纸张底色（独立可调）</div>
          <div className="pw-swatch-row">
            {PAPER_SWATCHES.map((s) => (
              <button
                key={s.tint}
                type="button"
                className={`pw-paper-swatch${theme.paperTint === s.tint ? ' active' : ''}`}
                onClick={() => onChangeTheme({ paperTint: s.tint })}
              >
                <span className="pw-swatch-dot" style={{ background: s.color }} />
                <span>{s.label}</span>
              </button>
            ))}
          </div>
        </GlassDropdown>
      )}
    </header>
  );
};
