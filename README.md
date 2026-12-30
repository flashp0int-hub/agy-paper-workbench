# 论文工作台（`agy-paper-workbench`）

面向中文学术论文写作的 **Antigravity 原生插件**：点击左侧边栏「插件」下方的 **「论文工作台」**，即刻进入纯净美观的 Word 仿真 A4 写作画布——无底部大聊天框、无 `/` 或 `@` 命令、永久绑定 Antigravity 单一会话、内置本地 Zotero「文献库藏」零造句防线与「文风模拟」基因卡。

## 核心特性

- **纯净中文学术 Word 体验**：昼间温润象牙纸感（默认）/ 跟随 Antigravity 主题（含暗夜液态玻璃）+ 三档纸色（纯白 / 暖米白 / 护眼暗纸）；左侧「页面浏览 / 大纲」切换；宋体/黑体/仿宋 + Times New Roman、小四 1.5 倍行距、首行缩进两字符。
- **零命令 Liquid Glass AI 交互**：
  - **选中文本** → 浮出 Apple Liquid Glass 优化条（`文献支撑改写` / `文风重塑` / `强化逻辑链` / `精简凝练` / `扩写论证` + 一行自由指令）→ 流光圆环跑马灯 → 红绿词级 Diff 审阅确认。
  - **光标右键** → 极简液态玻璃悬浮对话框（剪切/复制/粘贴快捷图标 + `文献库藏 [默认]` / `仅基于本稿` 切换胶囊 + 一键插入光标处）。
  - **左下角唯一常驻控件** → Liquid Glass 模型胶囊，同会话随时切换模型并自动执行打开保活 `/compact`。
- **本地 Zotero「文献库藏」与零造句防线**：纯 Node.js WAL 安全只读快照直连本地 Zotero（Zotero 关闭亦可用），`pdfjs-dist`（附中文 CMap）解析 PDF 全文、笔记与批注，内置 `node:sqlite` FTS5 `trigram` 毫秒级中文检索；后端程序化核验 `[E1..Ek]` 溯源编号，违规自动纠偏重试一次，仍未核验段显著标红。
- **「文风模拟」基因卡**：支持 Zotero 范文 + 本地 `.docx/.pdf/.txt/.md` 上传；本地统计整句/分句字数与短中长句节奏，结合独立永久「文风分析」会话提炼用词偏好、避讳词与论证骨架。
- **GB/T 7714-2015 与 `.docx` 互通**：顺序编码 `[1]` / `[2-4]` 与著者-出版年 `(张三, 2024)` 一键切换实时重排；`.docx` 导入导出支持标题、表格、列表、GB/T 7714 参考文献与 Word 原生可编辑 OMML 公式（`m:oMath`，异常时安全回退为 `$...$`）。*注：v1 不包含论文插图/图片导入导出。*

## 环境要求

- **Antigravity Desktop**（已内置 Node 运行时）
- 本地构建或运行安装脚本建议 **Node.js ≥ 22.13.0**（零原生 C++ 编译依赖，无需 Visual Studio Build Tools / Xcode Command Line Tools / Rust）

## 一键安装

仓库地址：`https://github.com/flashp0int-hub/agy-paper-workbench`

### Windows（PowerShell）

```powershell
git clone https://github.com/flashp0int-hub/agy-paper-workbench.git
cd agy-paper-workbench
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

### macOS（Bash / Zsh）

```bash
git clone https://github.com/flashp0int-hub/agy-paper-workbench.git
cd agy-paper-workbench
bash ./install.sh
```

或直接使用跨平台命令：

```bash
node install.mjs
```

安装脚本会自动将运行包部署至：
- Windows: `%USERPROFILE%\.gemini\config\plugins\agy-paper-workbench\`
- macOS: `~/.gemini/config/plugins/agy-paper-workbench/`

## 首次启用指引

1. 打开 Antigravity，进入左侧 **「插件（Plugins / Customizations）→ 已安装」**。
2. 找到 **「论文工作台（agy-paper-workbench）」** 并切换为启用。
3. 如弹出 Sidecar **「论文工作台 AI 会话桥接」** 标准权限确认框，请点击 **「启用 / 允许」**（用于通过官方 `agentapi` 维持永久单会话与模型切换）。
4. 随后即可在左侧边栏「插件」下方直接点开 **「论文工作台」**。
   *若首次安装后列表尚未刷新，请重启一次 Antigravity。*

## 卸载

```bash
node uninstall.mjs            # 仅移除插件，保留所有论文与文风数据
node uninstall.mjs --purge-data  # 同时清理本地持久化数据目录
```

## 源码开发与测试

```bash
npm install
npm run typecheck
npm test
npm run build
```

---

## English Quick Start

**Paper Workbench (`agy-paper-workbench`)** is a native Antigravity plugin providing a Word-style A4 Chinese academic writing canvas with zero bottom chat box, permanent single-session binding via Antigravity Sidecar (`agentapi`), local read-only Zotero WAL snapshot + FTS5 trigram search with deterministic `[E1..Ek]` anti-fabrication validation, two-stage Chinese Style DNA extraction, GB/T 7714-2015 citation formatting, and `.docx` import/export with native OMML math formulas (no embedded images in v1).

- **Install (Windows)**:
  ```powershell
  git clone https://github.com/flashp0int-hub/agy-paper-workbench.git
  cd agy-paper-workbench
  powershell -ExecutionPolicy Bypass -File .\install.ps1
  ```
- **Install (macOS)**:
  ```bash
  git clone https://github.com/flashp0int-hub/agy-paper-workbench.git
  cd agy-paper-workbench
  bash ./install.sh
  ```
- **Build & Test**: `npm install && npm test && npm run build`
- **First Enable**: Open Antigravity → **Plugins → Installed**, enable **论文工作台 (`agy-paper-workbench`)**, approve the Sidecar bridge if prompted, then launch **论文工作台** from the left sidebar.
