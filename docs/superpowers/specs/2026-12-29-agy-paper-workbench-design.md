# 论文工作台（`agy-paper-workbench`）设计规范

- **日期**：2026-12-29
- **状态**：已完成独立 Builder 审查与边界收口，待用户最终审批
- **插件 ID / 目录名**：`agy-paper-workbench`
- **侧边栏展示名**：`论文工作台`（挂载于 Antigravity 左侧「插件」下方）
- **源码仓库路径**：`e:\AI app\Antigravity\agy-paper-workbench`（同步支持 Windows 与 macOS 双端一键安装，验收后推送至用户 GitHub）

---

## 1. 核心定位与设计意图（Intent & Why）

在通用 AI 聊天窗口里写中文学术论文存在四个结构性痛点：
1. **上下文割裂与对话噪音**：用户要在 Word 和聊天框之间反复复制粘贴，满屏的 `/` 命令、`@` 引用与长篇思考过程持续打断写作心流。
2. **学术幻觉与凭空造句**：通用模型习惯自行补全论点、捏造参考文献或编造文献中不存在的过渡判断，学术风险极高。
3. **“AI 味”过重**：缺乏对目标期刊、导师论文或作者自身既定文风（中文用词偏好、分句长度、长短句节奏、逻辑推理链条）的定量约束。
4. **长会话退化**：论文往往持续撰写数周，单个会话不断堆积历史后模型注意力涣散，但频繁新建/归档会话又会丢失整篇论文的统一记忆。

**论文工作台**将上述痛点一次收敛到 Antigravity 内部：点开左侧「插件」下方的「论文工作台」，即刻进入一片纯粹、美观的 Word 仿真 A4 写作画布——**无传统底部聊天框、无 `/` 或 `@` 命令、左下角仅有一枚 Liquid Glass 模型胶囊**；所有 AI 协助只通过**选中文本后的优化浮条**和**光标闪烁处右键的极简 Liquid Glass 悬浮对话框**触发；底层永久绑定 Antigravity 单一会话、自动保活压缩，并由本地 Zotero「文献库藏」零造句防线与「文风模拟」基因卡双重护航。

---

## 2. 目标、非目标与反目标

### 2.1 核心目标（Goals）
- **原生全屏入口**：通过 Antigravity 官方 MCP App `global` 入口，在左侧边栏「插件」下方直接呈现「论文工作台」全宽视图。
- **纯净中文学术 Word 体验**：Apple Pages 级单行毛玻璃顶栏、仿真 A4 分页纸张、左侧「页面浏览（真实分页缩略图）/ 大纲」切换、默认昼间温润象牙纸感 + 可切跟随 Antigravity 暗夜玻璃主题；中文排版优先（宋体/黑体/仿宋 + Times New Roman、首行缩进两字符、默认 GB/T 7714-2015 引文与参考文献），支持 `.docx` 双向导入与规范排版导出。
- **Antigravity 原生永久单会话**：每篇论文项目独占 1 个永久 Antigravity 会话，**严禁自动归档**；通过官方 Sidecar `agentapi --as-user --model=<id>` 在同一会话内随时由左下角模型胶囊切换模型；每次打开工作台时若自上次压缩后有新增轮次则自动触发官方 `/compact`；推理期间仅显示精致流光圆环跑马灯，彻底隐藏思考过程，只输出最终结果。
- **Zotero「文献库藏」与分层零造句防线**：纯 Node.js 只读快照直连本地 Zotero（Zotero 关闭也可用，兼容 Windows/macOS 默认与自定义 `prefs.js` 目录），解析 PDF 全文、Zotero 笔记与批注；所有问答、扩写与文献论述严格源自勾选文献的直接引用或忠实改写，缺证据即拒答并指出缺口，每句附带可点击溯源角标对照原文；仅对用户选中自写句做润色/文风重塑时允许在不引入库外新事实的前提下改写。
- **「文风模拟」基因卡**：支持从 Zotero 选范文 + 上传本地 `.docx/.pdf/.txt` 双源建库；本地精准统计中文句长、分句长与长短句节奏，结合模型提炼用词偏好与文章内在逻辑推理链条，形成可视可调、可多套切换的「文风基因卡」。
- **轻量、快速、跨平台**：全栈纯 Node.js 精简打包（利用 Antigravity 内置 Node 运行时与原生 C++ `node:sqlite` + FTS5 trigram），零原生 C++ 编译依赖，Windows 与 macOS 一键即装。

### 2.2 明确非目标（Non-Goals）
- 不内置外部第三方 API Key 管理系统（严格只使用 Antigravity 内置模型与账号体系）。
- **v1 不包含论文图片/插图的插入与导入导出**（聚焦把文字、表格、公式、GB/T 7714 引文与 Zotero/文风链路打磨到极致；图片图表留待 Word 终排或 v2 迭代）。
- 不做多人实时协同编辑、云端同步账号体系或在线文献抓取/盗版 PDF 下载。
- 不追求 100% 复刻 Microsoft Word 的全部桌面级复杂功能（如宏 VBA、邮件合并、复杂多栏混排浮动文本框），也不在 v1 中反解外部 `.docx` 中旧版 Zotero Word 插件的专有域代码（`ADDIN ZOTERO_ITEM` 先按普通文本导入，后续可在工作台内重绑）。
- 不通过修改 Antigravity 安装目录文件、注入主窗口 DOM 或探测未公开内部 RPC 来实现功能。

### 2.3 明确反目标（Anti-Goals，出现即视为失败）
- 出现传统底部大聊天输入框，或要求用户输入 `/` / `@` 命令才能触发功能。
- 自动归档或私自删除项目绑定的永久 Antigravity 会话，或每次提问新建一堆零散会话。
- 在界面里暴露冗长的模型原始思考链路（Thinking trace）破坏写作沉浸感。
- 未经用户 Diff 确认就静默覆盖用户正在编辑的论文正文。
- 模型在所选 Zotero 文献库无依据的情况下“顺口编造”学术论断、数据或虚假引文。
- 安装过程要求用户安装 Rust / Visual Studio Build Tools / Xcode Command Line Tools 编译原生插件。

---

## 3. 技术架构方案对比与最终选型

### 3.1 备选方案对比

| 维度 | 方案 A（选定）：官方 MCP App (`global`) + Bundled Sidecar (`agentapi`) + 轻量 Node 24 打包 | 方案 A-Rust（放弃）：Rust 编译二进制后端 | 方案 B（放弃）：纯单进程 Sidecar Web UI | 方案 C（放弃）：独立外部浏览器/Electron 窗口 |
| --- | --- | --- | --- | --- |
| 侧边栏全屏入口 | 官方 `mcp-apps` 正式保证的 `global` 入口，稳挂「插件」下方 | 同左 | `sidecar.json` 官方仅明确声明 `AUX_PANE` 副面板，全屏契约不稳 | 脱离 Antigravity 侧边栏，违背核心体验 |
| 永久单会话 + 切模 | Sidecar 原生享有 `agentapi send-message --as-user --model=<id>` 权限 | 同左 | 同左 | 无法原生获得 Sidecar `--as-user` 权限 |
| 轻量与性能 | `esbuild` 单文件打包，冷启动 <80ms、内存 ~40MB；Node 内置 C++ `node:sqlite` + FTS5 毫秒检索 | 冷启动 ~15ms、内存 ~20MB，但对 Chromium 渲染和模型耗时 0 加速 | 同方案 A | 额外吃掉一个浏览器进程内存 |
| 中文 PDF 兼容性 | Mozilla `pdfjs-dist`（完整 CJK CMap），知网/中文期刊解析最稳 | 纯 Rust PDF 库遇中文 CID 字体易乱码，需外挂数十 MB `pdfium` 动态库 | 同方案 A | 同方案 A |
| Win/Mac 跨平台分发 | 同一份源码零编译，复用 Antigravity 内置 Node，无 macOS Gatekeeper 拦截 | 本机无 Rust，需 GitHub Actions 交叉打包且 macOS 未公证二进制会被拦截 | 同方案 A | 打包分发体积大 |

### 3.2 选定架构总览

插件 `agy-paper-workbench` 由**两个官方声明的轻量 Node.js 进程**与**一份单文件 React 前端**构成：

```mermaid
flowchart LR
  subgraph AGY["Antigravity App"]
    UI["MCP App 全屏视图\nui://paper-workbench/app.html\n(React + TipTap + Liquid Glass)"]
    LS["Antigravity Language Server\n(内置模型 / 永久会话 / /compact)"]
  end

  subgraph Plugin["agy-paper-workbench 插件 (纯 Node.js)"]
    MCP["MCP Server\ndist/mcp-server.mjs\n· 文档/项目/导入导出 .docx\n· Zotero WAL 快照 + FTS5 索引\n· 中文文风统计 + 零造句后校验"]
    SC["Bundled Sidecar\ndist/sidecar.mjs\n· 持有 agentapi --as-user 权限\n· 永久会话调度 + /compact\n· 轮询状态 + 提取 transcript 结果"]
  end

  subgraph Disk["本地持久化 (${PLUGIN_DATA})"]
    DB["index.sqlite (node:sqlite FTS5)"]
    PROJ["projects/<id>/ (document.json, styles, project.json)"]
    ZOT["本地 Zotero 目录 (只读拷贝快照)"]
  end

  UI -- "app.callServerTool() JSON-RPC" --> MCP
  MCP -- "HTTP 127.0.0.1 + 随机 Bearer Token" --> SC
  SC -- "agentapi new-conversation / send-message --as-user / get-conversation-metadata" --> LS
  SC -- "只读提取最新 assistant 最终文本" --> LS
  MCP --> DB
  MCP --> PROJ
  MCP -. "只读快照拷贝" .-> ZOT
```

**关键技术核实（已在本机实测通过）**：
- `agentapi` 真实命令契约已核实：
  - 创建永久会话：`agentapi new-conversation --model=<modelId> --title=<title> <prompt>`
  - 同会话追问并实时指定模型：`agentapi send-message --as-user --model=<modelId> <conversationId> <content>`
  - 同会话触发原生压缩：`agentapi send-message --as-user <conversationId> "/compact"`
  - 查询静态元数据：`agentapi get-conversation-metadata <conversationId>`
  - 查询实时运行态（`RUN_STATE_RUNNING` / `RUN_STATE_IDLE`）：官方 `ConversationService/GetConversation`（`POST http://$ANTIGRAVITY_LS_ADDRESS/product.v1.ConversationService/GetConversation`，带 `Connect-Protocol-Version: 1` 与 `x-antigravity-csrf-token`），并以 `transcript.jsonl` 步进状态作为兜底
- `transcript.jsonl` 真实行结构已实测核实：助手回复行为 `type: "PLANNER_RESPONSE"`、`status: "DONE"`、`step_index` 递增、`model` 记录实际执行模型、正式正文在 `content` 字段、思考链完全隔离在 `thinking` 字段；当 `truncated_fields` 包含 `"content"` 时按同 `step_index` 回读 `transcript_full.jsonl`
- Node 内置 `node:sqlite` 已实测支持 `CREATE VIRTUAL TABLE ... USING fts5(..., tokenize='trigram')`，对中文连续子串检索原生 C++ 速度。
- 实测发现 Zotero 10 数据库启用了 WAL 模式（存在 `zotero.sqlite-wal` 与 `zotero.sqlite-shm`），直接只读打开单文件会报 `errcode 14`；因此快照模块必须同步拷贝 `zotero.sqlite` 及同名的 `-wal` / `-shm`（若存在）至插件临时目录后再打开。

---

## 4. 插件包结构与生命周期契约

### 4.1 源码与安装目录结构

源码位于 `e:\AI app\Antigravity\agy-paper-workbench`，安装目标为 `~/.gemini/config/plugins/agy-paper-workbench/`（Windows 为 `%USERPROFILE%\.gemini\config\plugins\agy-paper-workbench\`，macOS 为 `~/.gemini/config/plugins/agy-paper-workbench/`）：

```text
agy-paper-workbench/
├── plugin.json                        # 插件元数据 (name: agy-paper-workbench, displayName: 论文工作台)
├── mcp_config.json                    # MCP Server 启动配置 (${PLUGIN_ROOT}, ${PLUGIN_DATA})
├── assets/
│   └── logo.svg                       # 128x128 透明背景双主题高对比图标
├── sidecars/
│   └── agent-bridge/
│       └── sidecar.json               # Sidecar 声明 (command: node, args: ../../dist/sidecar.mjs)
├── dist/                              # 预构建产物（提交至 GitHub Release / 仓库，Win/Mac 免编译即用）
│   ├── mcp-server.mjs                 # esbuild 打包的 MCP Server
│   ├── sidecar.mjs                    # esbuild 打包的 Sidecar agentapi 守护进程
│   ├── ui.html                        # Vite singlefile 打包的完整 Word + Liquid Glass 前端 (< 3 MiB)
│   └── pdf-cmaps/                     # pdfjs-dist 中文 CMap 资源（保障知网等中文 PDF 零乱码）
├── src/
│   ├── shared/                        # 共享类型、GB/T 7714 格式化器、零造句校验器、中文分句器
│   ├── mcp/                           # MCP Server、项目管理、Zotero 引擎、DOCX 读写、文风引擎
│   ├── sidecar/                       # agentapi 封装、transcript 解析、本地令牌 HTTP 服务
│   └── ui/                            # React + TipTap Word 编辑器 + Liquid Glass 组件库
├── tests/                             # 单元与集成测试
├── install.mjs                        # 跨平台核心安装/卸载逻辑 (Win + macOS)
├── install.ps1                        # Windows PowerShell 一键安装脚本
├── install.sh                         # macOS Bash/Zsh 一键安装脚本
├── uninstall.mjs                      # 跨平台卸载脚本
├── package.json
└── README.md                          # 中英双语安装、首次权限确认与使用说明
```

### 4.2 `plugin.json`、`mcp_config.json` 与 `sidecar.json` 关键配置
- **`plugin.json`**：仅使用官方允许字段（`name`, `displayName`, `version`, `description`, `logo`, `suggestedPrompts`, `repository`），不写入未定义顶层字段。
- **`mcp_config.json`**：
  - 使用 `"command": "node"`，让 Antigravity 自动兼容其内置 Node 运行时；传入 `["${PLUGIN_ROOT}/dist/mcp-server.mjs", "--data-dir=${PLUGIN_DATA}", "--plugin-root=${PLUGIN_ROOT}"]`。
  - 注册入口工具 `open_paper_workbench`（空参数 `{}` 安全返回初始概览），`_meta` 声明：
    ```json
    {
      "ui": { "resourceUri": "ui://paper-workbench/app.html" },
      "com.google.antigravity/ui": {
        "entrypoints": [
          { "type": "global", "title": "论文工作台" }
        ]
      }
    }
    ```
  - 所有内部数据/AI/Zotero/导出工具均声明 `_meta: { "ui": { "visibility": ["app"] } }`，对普通聊天模型隐藏，仅由工作台前端通过 `app.callServerTool()` 调用。
  - **宿主 1 MiB 结果上限与无 teardown 约束**：`open_paper_workbench` 仅返回轻量化初始状态（< 50 KB）；完整正文、Zotero 目录树与全文摘录全部通过分页/按需 `app-only` 工具拉取；所有正文编辑在前端 `600ms` 防抖后立即调用 `doc_save` 持久化，确保关闭或重载视图零丢稿。
  - **并发控制**：Antigravity 限制单视图最多 4 个并发 `tools/call`，前端封装统一请求队列（最大并发 3），且长时间 AI 轮询采用轻量化短轮询 `ai_poll_job`（每次 <50ms 返回，绝不长时间占满并发槽）。
- **`sidecars/agent-bridge/sidecar.json`**：
  - `command: "node"`，`args: ["../../dist/sidecar.mjs", "--data-dir=${PLUGIN_DATA}"]`（与 `mcp_config.json` 显式共享同一 `${PLUGIN_DATA}` 目录以定位 `bridge.json`），`restart_policy: "always"`，`display_name: "论文工作台 AI 会话桥接"`。
  - 权限遵循**最小化原则**：不申请 shell 执行与任意文件写入权限；仅在 `agent_permissions` 中保持极简只读配置（若默认空配置可直接运行 `agentapi` 则不额外声明敏感权限，以减少用户启用弹窗负担；具体在实现期用实测确认）。

---

## 5. 永久会话、模型胶囊与自动 `/compact` 机制

### 5.1 Sidecar 桥接安全协议与沙箱 I/O 策略
- Sidecar 启动时在 `127.0.0.1:0` 监听随机空闲端口，生成 32 字节随机 Hex Bearer Token，原子写入 `${PLUGIN_DATA}/bridge.json`（内容：`{ port, token, pid, startedAt }`，文件权限 `0600`），同时支持按 `ANTIGRAVITY_EXECUTABLE_DATA_DIR` / `PLUGIN_DATA` 共享路径发现。
- MCP Server 每次请求校验 `bridge.json` 存活与健康检查 `GET /health`。因 MCP App `global` 视图运行在独立沙箱 iframe 中，`app.openLink()` 仅允许 `http/https` 且不支持跳转 `customization://`；若 Sidecar 尚未启用，前端展示清晰的纯界面引导卡（提示用户在左侧「插件 → 已安装 → 论文工作台」点击启用并确认权限，附一键重新检测按钮）。
- **本地文件/目录选择与导出定位（实现决策）**：因 MCP App 隔离 iframe 无法读取宿主机路径，本地 MCP Server 提供跨平台原生桌面弹窗辅助（Windows 调用 PowerShell WinForms 文件夹/文件选择框与 `explorer.exe /select`；macOS 调用 `osascript` `choose folder` / `choose file` / `choose file name` 与 `open -R`），用于「更换 Zotero 目录」「另存 `.docx` 并定位」与「选择本地大体积范文 PDF/DOCX」；同时在前端内置**纯沙箱兜底通路**（手动输入/粘贴路径、自动扫描候选路径一键选中、以及通过 HTML `<input type="file">` 分片（单片 ≤512 KB）经 `app.callServerTool()` 上传本地范文），确保任何环境均可用。

### 5.2 永久会话生命周期（绝不自动归档）
1. **双轨永久会话模型**：
   - **论文专属永久会话**：每篇论文项目首次触发写作 AI（选中优化 / 右键提问）时，Sidecar 调用 `agentapi new-conversation --model=<selectedModel> --title="[论文工作台] <项目名>" <systemBootstrap + taskPrompt>`，将 `conversationId` 持久化至 `projects/<projectId>/project.json`，此后该项目**永久复用此会话，绝不归档或删除**。
   - **独立永久「文风分析」专用会话**：全插件维护 **1 条独立永久会话**（`settings.json` 中的 `styleAnalysisConversationId`，标题 `[论文工作台 · 文风分析]`，永不归档、按同样防抖规则自动 `/compact`），专门承担「文风模拟」二阶段模型提炼，彻底防止外部作者范文污染单篇论文的写作记忆与零造句边界，同时支持在新建论文前独立构建全局文风卡。
2. **后续提问、文稿上下文同步与实时换模**：
   - 左下角模型胶囊切换模型后更新当前项目的 `selectedModel`；下一次触发 AI 时通过 `agentapi send-message --as-user --model=<selectedModel> <conversationId> <packagedPrompt>` 在同一永久会话中直接切换模型执行。
   - **文稿实时上下文同步策略（实现决策）**：因用户在 TipTap 中随时手工改稿、导入 `.docx` 或拒绝 Diff，每次向论文会话发请求时，MCP Server 自动随 Prompt 打包**当前最新全篇大纲（H1–H4 树）+ 光标/选区前后 ±1500 字的局部窗口正文 + 生效文风基因卡 + 检索出的 Zotero 原文证据**，既让模型始终感知最新稿件全貌，又避免将 3–5 万字全文每轮重复灌入撑爆窗口，且在 `/compact` 后依然稳健。
3. **思考过程屏蔽、圆环跑马灯与软取消机制（实现决策）**：
   - 前端发起异步任务 `ai_start_task` 立刻拿到 `jobId`，在优化条或右键 Liquid Glass 浮窗原地展示**流光圆环跑马灯 + 已用时间 + 取消按钮**，**绝不展示任何中间思考文本**。
   - Sidecar 后台每 `600ms` 监测会话状态：主通道调用官方 `ConversationService/GetConversation` 检查 `state.runState === "RUN_STATE_IDLE"`，兜底通道监听 `~/.gemini/antigravity/brain/<conversationId>/.system_generated/logs/transcript.jsonl` 的增量新行；按**严格 `step_index > baselineStepIndex` 轮次基线**过滤 `type === "PLANNER_RESPONSE" && status === "DONE" && (!tool_calls || tool_calls.length === 0)` 的最终助手步骤，仅读取其 `content` 字段（若 `truncated_fields` 含 `"content"` 则按同 `step_index` 回读 `transcript_full.jsonl`），天然完全隔离 `thinking` 字段，并可回传实际执行的 `model` 字段。
   - **软取消与互斥锁**：因公开 `agentapi` 不提供强制中止正在推理轮次的命令且严禁使用未公开内部 RPC，每个会话维护单飞互斥锁（Per-Conversation Mutex）。点击「取消」后前端**立即软取消**（恢复编辑区、丢弃该轮作废输出），后台互斥锁保持至 Antigravity 该轮自然收尾；若用户在收尾前发起新提问，新任务优雅排队并在圆环旁显示「等待上一轮后台收尾…」，待前轮 `IDLE` 后立即接力派发，绝不张冠李戴。
4. **打开工作台自动 `/compact` 保活与安全降级（实现决策）**：
   - 当用户点开「论文工作台」或切换论文项目时：
     - 若项目已绑定 `conversationId` 且 `turnsSinceLastCompact > 0`：后台自动顺序执行 `agentapi send-message --as-user <conversationId> "/compact"`；左下角模型胶囊边缘亮起微型圆环流光「上下文保活压缩中…」，完成后置 `turnsSinceLastCompact = 0` 并更新 `lastCompactedAt`。
     - 若压缩进行中用户立即发起提问，该提问严格排在 `/compact` 返回 `IDLE` 后**顺序派发**（不依赖未保证兼容的合并命令形态）。
     - 若某 Antigravity 版本下 `/compact` 执行异常，仅记录日志并在胶囊角落给出轻提示，**绝不归档或新建会话**，平滑降级为直接继续当前永久会话。
     - 若 `turnsSinceLastCompact === 0`（期间未产生新对话轮次），秒开不重复空压；点击左下角模型胶囊保留手动「立即压缩上下文」入口。

### 5.3 左下角模型胶囊目录
- 默认预置 Antigravity 官方模型选项（清晰分组：旗舰推理 / 均衡高速 / 合作模型），同时支持用户输入/收藏自定义模型 ID 以兼容后续新模型：
  - `Gemini 4 Neon`（`Extra` / `High` / `Medium` / `Low` → `gemini-4-neon-xhigh` 等）
  - `Gemini 4 Carbon`（`High` / `Medium`）
  - `Gemini 4 Hydrogen`（`High`）
  - `Gemini Helium`（`High`）
  - 通用档位别名：`pro` / `flash` / `flash_lite`
  - 合作模型 / 自定义 ID 输入项（若所选模型在当前账号套餐不可用，`agentapi` 会回落至可用模型，同时状态提示用户核对账号额度）。

---

## 6. 数据模型与本地落盘结构

所有持久化数据存放于 `${PLUGIN_DATA}`（Windows：`%USERPROFILE%\.gemini\antigravity\plugin_data\agy-paper-workbench\`；macOS：`~/.gemini/antigravity/plugin_data/agy-paper-workbench/`），所有 JSON 写入均采用**临时文件 + 原子重命名（atomic rename）**防损坏：

```text
${PLUGIN_DATA}/
├── settings.json                     # 全局设置: lastProjectId, styleAnalysisConversationId,
│                                     # styleTurnsSinceLastCompact, zoteroDataDirOverride, customModels, defaultTheme
├── bridge.json                       # Sidecar 运行期端口与令牌 (0600)
├── index.sqlite                      # 本地 C++ SQLite 缓存 (Zotero 文献元数据、PDF 分页切片、笔记/批注、FTS5 trigram 表)
├── global_styles/                    # 可跨论文复用的文风基因卡库
│   └── <styleId>.json
└── projects/
    └── <projectId>/
        ├── project.json              # 项目元信息、conversationId、selectedModel、citationStyle、
        │                             # turnsSinceLastCompact、activeStyleId、selectedZoteroScope、theme/paperTint
        ├── document.json             # TipTap/ProseMirror 结构化正文（含 citationNode 溯源元信息）
        ├── snapshots/                # 自动滚动历史快照（保留最近 20 份，防误删）
        ├── chat_view.json            # 右键 Liquid Glass 悬浮框近期显示记录（仅用于界面回看）
        ├── styles/                   # 本项目专属文风卡与上传的本地范文副本
        └── exports/                  # 默认 .docx 导出输出目录（也支持另存到用户指定路径）
```

---

## 7. Zotero「文献库藏」与分层零造句防线

### 7.1 跨平台 Zotero 自动发现与安全读取
1. **自动定位数据目录（优先级从高到低）**：
   - 用户在工作台「文献库藏 → 设置」手动指定的路径；
   - 自动解析 Zotero `prefs.js` 中的 `extensions.zotero.dataDir`（及 `extensions.zotero.baseAttachmentPath` 用于外部链接附件）：
     - Windows：`%APPDATA%\Zotero\Zotero\Profiles\*\prefs.js`
     - macOS：`~/Library/Application Support/Zotero/Profiles/*/prefs.js`
   - 默认路径回退：`~/Zotero`（两端统一）。
2. **WAL 安全只读快照**：
   - 检测 `zotero.sqlite`（以及同目录 `zotero.sqlite-wal`）的 `mtime/size` 变化；
   - 仅在发生变化或用户点击「刷新本地库」时，将 `zotero.sqlite`、`zotero.sqlite-wal`、`zotero.sqlite-shm` 一并拷贝至插件缓存临时目录，通过 Node 内置 `node:sqlite` 打开读取，读取完即关闭并清理临时文件——**全程零锁冲突、绝不修改用户 Zotero 原库，且 Zotero 关闭时完全可用**。
3. **全维度内容抽取与增量缓存**：
   - 解析合集目录树（`collections`、`collectionItems`，过滤 `deletedCollections` / `deletedItems`）与完整书目元数据（作者、译者、年份、题名、期刊/会议/出版社、卷期页码、DOI、文献类型、摘要）。
   - 对用户勾选的文献，按 `(attachmentKey, fileMtime, fileSize)` 增量解析：
     - **PDF 全文**：优先从 `storage/<attachmentKey>/*.pdf`（及外部链接路径）使用 `pdfjs-dist`（带 `pdf-cmaps/`）按页抽取文本并切分为带页码的 250–450 字语义段落块（保留重叠窗口防跨段截断）；
     - **Zotero 笔记**：解析 `itemNotes` 去除 HTML 标签；
     - **Zotero PDF 批注/高亮**：解析 `itemAnnotations`（保留页码标签、高亮原文与批注评论）；
     - **元数据与摘要**：兜底无附件条目。
   - 所有切片写入 `index.sqlite` 的 FTS5 `trigram` 虚拟表，中文与英文专业术语均可在 <50ms 内完成精确与模糊混合检索。
4. **选库交互粒度**：
   - 右侧「文献库藏」呈现可搜索、可展开的 Zotero 合集目录树，支持**合集级三态勾选（全选/半选/取消）+ 展开合集单篇精准勾选/排除**；若当前 Zotero 库为空或路径未找到，友好展示路径检测结果、一键更换目录与刷新按钮。

### 7.2 分层零造句防线（核心硬约束）

系统将一切 AI 任务明确划分为两类契约，并在 **Prompt 层 + 程序确定性后校验层** 双重锁定；同时在**光标右键悬浮框**与**选中文本自由指令框**中，均默认锁定 A 类「文献库藏」模式，并在角落提供一枚极简双态切换胶囊（`文献库藏 [默认]` / `仅基于本稿`），兼顾严格学术引用与用户对自身章节/实验结论的内部推敲：

| 任务类型 | 触发场景 | 严格约束规则 |
| --- | --- | --- |
| **A 类：文献驱动型任务** | 右键悬浮框（默认 `文献库藏` 态）、选中文本「文献支撑改写」「扩写论证」、以及选中自由指令（默认 `文献库藏` 态） | 1. 必须先在**当前项目勾选的 Zotero 文献范围内**检索 Top-K 真实原文片段（编号 `[E1]…[Ek]`）；若勾选文献为空，直接拦截并提示先在右侧「文献库藏」勾选文献。<br>2. 模型**严禁造句**：每条输出陈述都必须直接引用或忠实改写自 `[E1]…[Ek]`，不得凭空补充库外事实、数据、观点或“脑补文献”。<br>3. 若所选文献中无支撑依据，必须返回 `grounded: false`，明确说明“所选文献库中未找到支持该论点的原文依据”及缺失点，并列出库中最接近的 1–3 条原文摘录供用户判断是否需要扩充文献。 |
| **B 类：仅基于本稿 / 原句优化型任务** | 选中用户自写句点「文风重塑」「强化逻辑链」「精简凝练」，或将右键悬浮框 / 自由指令显式切换至 `仅基于本稿` 态 | 1. 仅允许基于用户选中原句与当前论文既有内容做语病修正、中文文风重塑、章节逻辑检查、长短句节奏优化或已有实验结果总结。<br>2. **绝对禁止凭空引入原稿和所选 Zotero 文献库中均不存在的新事实、新数据、新观点或新引文**；若该模式下用户附带要求结合文献核对，则自动回切/要求补充 `[E1]…[Ek]` 溯源。 |

**确定性防幻觉后校验器与纠偏机制（MCP Server 强制执行）**：
- 模型返回结构化载荷（约定分隔符包裹 JSON，包含 `grounded`, `segments: [{ text, relation: "direct_quote" | "paraphrase" | "manuscript_only", evidenceIds: string[] }]`, `missingEvidenceReason`, `closestEvidenceIds`）。
- 后端逐段程序化核验：
  1. 校验每个 `evidenceId` 必须真实存在于本轮下发的 `[E1..Ek]` 集合内，杜绝编造编号；
  2. 在 A 类任务中，若存在未绑定有效 `evidenceId` 或引用非法 ID 的实质性论述段，后端**自动触发 1 次严格重写纠偏**（明确指出违规段落并要求严格锚定 `[E1..Ek]` 或如实拒答）；
  3. 若纠偏 1 次后仍存在未验证段落，系统将该段**显著标红并附「未匹配所选文献原文」警示角标**，同时保留用户最终人工判断权（用户可选择拒绝/重试，或经自己核对后决定是否采纳）；
  4. 正文角标（如 `[1]` 或 `(张三, 2024, p.12)`）与悬浮溯源卡片的作者、年份、页码、逐字原文**全部由后端从本地 `index.sqlite` 元数据直接拼装**，绝不信任模型手写书目信息。

---

## 8. 「文风模拟」基因卡引擎

### 8.1 双源样本入库
- **源 1：Zotero 范文**：从本地 Zotero 合集或单篇论文直接勾选目标期刊论文、导师代表作等。
- **源 2：本地范文上传**：支持拖入或选择本地 `.docx`（`mammoth` 抽取）、`.pdf`（`pdfjs-dist` 抽取）、`.txt` / `.md` 文件，副本安全存放在项目或全局文风目录。

### 8.2 两阶段文风提炼流水线
1. **阶段一：本地确定性中文定量统计（毫秒级、零幻觉）**
   - 清洗页眉页脚、图表编号与文末参考文献，提取纯正文段落；
   - 按中文学术断句规则（`。！？` 切整句，`，；：` 切分句；兼顾英文句号与小数点/缩写保护）精准计算：
     - 平均整句字数、中位数、P90 句长，平均分句字数；
     - **短句（<15字）/ 中句（15–35字）/ 长句（>35字）比例**与相邻长短句交替节奏；
     - 高频中文学术动词/连接词/转折词（如“亟待”“旨在”“据此”“由此观之”“进一步表明”）及人称视角倾向（无主句/“本文”/“本研究”占比）。
2. **阶段二：Antigravity 模型定性提炼（走独立永久「文风分析」会话，隐藏思考仅出结构化卡）**
   - 将代表性清洗样段 + 阶段一定量指纹发送至 `styleAnalysisConversationId` 专用会话，提炼：
     - **用词习惯**：高频偏好表达、术语克制度、禁用口语与典型“AI 套话”黑名单；
     - **句式与韵律准则**：如何把量化后的长短句分布转化为可执行改写纪律；
     - **逻辑推理链条**：抽象出样本文库特有的段落与章节论证骨架（例如「现实痛点引入 → 既有文献归类与分歧 → 理论机制推演 → 边界条件与实证落点」）。
3. **「文风基因卡」呈现与控制**
   - 右侧「文风模拟」面板以精致卡片可视化展示上述四维指标（含短/中/长句比例色条、可增删的偏好词/避讳词胶囊、可手动编辑微调的逻辑推理链步骤）；
   - 支持保存多套文风卡一键切换（如「经济研究范式」「导师学位论文风」「本人已发稿」）、一键暂停开关，以及三档贴合强度（`轻度借鉴 / 标准复刻 / 高度贴合`）。

---

## 9. Word 界面、交互细则与视觉美学

### 9.1 视觉美学系统（方案 1+2 融合）
- **默认主题（昼间温润象牙纸感）**：外围画布为温润米灰白（`#F3F2EE`），左右抽屉为高通透雾面亚克力，中央 A4 纸张为纯净柔光白（`#FFFFFF`，细腻多层环境投影），彻底剥离代码编辑器感，接近 Apple Pages / Craft 的学术书房质感。
- **自适应与护眼切换**：顶栏右侧提供主题切换（**昼间象牙纸感 [默认]** / **跟随 Antigravity 主题（含暗夜液态玻璃）**），以及独立**纸张底色**切换（`纯白` / `暖米白` / `护眼暗纸`）；切换 Antigravity 宿主主题时通过 `onhostcontextchanged` 与 `applyHostStyleVariables` 实时平滑同步。
- **Apple Liquid Glass 材质规范**：选中优化条、光标右键悬浮对话框、左下角模型胶囊与引文溯源卡统一使用液态玻璃视觉语言——高通透背景模糊（`backdrop-filter: blur(22px) saturate(180%)`）、1px 半透明高光折光内描边、微弧圆角与轻量入场动效；所有推理等待统一使用细腻的**流光圆环跑马灯（Conic-gradient Luminous Ring）**。
- **中文字体与学术排版规范**：
  - 界面字体：macOS 优先 `SF Pro Text` / `PingFang SC`，Windows 优先 `Segoe UI Variable` / `Microsoft YaHei UI`。
  - 论文正文默认：中文字体 `SimSun` / `Songti SC`（宋体）、西文与数字自动回退 `Times New Roman`，小四（`12pt`）、1.5 倍行距、段落首行缩进 `2em`；各级标题默认黑体（`SimHei` / `Heiti SC`）分级字号与段前段后距。

### 9.2 三栏布局与控件职责
- **顶栏（Apple Pages 风格极简单行毛玻璃，44px）**：
  - 左区：论文项目下拉切换（新建/重命名/删除项目）、`导入 .docx`、`导出 .docx`；
  - 中区：高频中文学术格式（段落/H1–H3 标题、字体、字号、粗体/斜体/下划线/上下标、首行缩进开关、对齐、有序/无序列表、插入表格、行内/块级 LaTeX 公式 [KaTeX 本地渲染]、手动插入 Zotero 引文）；
  - 右区：当前字数微标、主题/纸色切换、左栏/右栏折叠按钮。
- **左栏（240px，可折叠）**：顶部分段胶囊切换 **`页面浏览`** / **`大纲`**：
  - `页面浏览`：按真实 A4 版心高度实时切分生成的迷你缩略页列表（带页码标号与当前页高亮框），点击平滑滚动定位至对应页；
  - `大纲`：实时解析正文 H1–H4 标题生成的层级目录树，显示各节字数，点击瞬时跳转。
- **中央画布**：仿真 A4 分页纸张流（`210mm × 297mm` 比例、可调缩放 75%–150%、页脚页码），文末附带自动维护、随正文引文顺序实时重排的 **参考文献（GB/T 7714-2015）** 区块；点击或悬停正文中的任意引文角标（如 `[1]`），即刻浮出 Liquid Glass 溯源卡，展示书目详情与对应 Zotero PDF 的逐字原文摘录及页码。
- **右栏（300px，可折叠）**：顶部分段胶囊切换 **`文风模拟`** / **`文献库藏`**。
- **左下角浮置胶囊**：全屏唯一固定 AI 入口——一枚极简 Liquid Glass 模型胶囊（如 `✦ Neon · Extra ▾`），旁置细微上下文压缩状态圆点；点击展开模型切换与会话保活菜单（展示永久会话状态、上次 `/compact` 时间、手动「立即压缩」按钮）。

### 9.3 两大零命令 AI 交互流
1. **光标选中文本 → 选区下方极简 AI 优化条**：
   - 在正文选中文本后，选区正下方自动贴边浮现 Liquid Glass 优化条（超出视口时智能翻转到上方）：
     - 预设高频学术动作胶囊：`文献支撑改写` / `文风重塑` / `强化逻辑链` / `精简凝练` / `扩写论证`；
     - 下方紧贴极简一行自定义指令框（右侧附极简双态胶囊 `文献库藏 [默认]` / `仅基于本稿`，`Enter` 发送，`Esc` 关闭，无需任何 `/` 或 `@`）；
   - 点击或回车后，优化条原地转为**流光圆环跑马灯 + 计时 + 取消按钮**；
   - 结果返回后，平滑展开为**审阅确认卡片**：展示红绿词级 Diff 对比 + 可点击引文溯源角标（若有未通过后校验段落则标红警示）+ 底部四钮 **`替换选区`** / **`插入下方`** / **`重试`** / **`取消`**，绝不静默覆写原稿。
2. **光标闪烁处右键 → 极简 Liquid Glass 悬浮对话框**：
   - 在正文光标处点击右键（无选区或处于编辑态），在光标旁优雅浮现极简液态玻璃对话浮窗（顶部附 3 个不占空间的极简快捷图标：剪切/复制/粘贴，兼顾常规编辑需求）：
     - 顶栏微标实时提示当前模式切换胶囊（`文献库藏 [默认]` / `仅基于本稿`）、已选文献篇数与当前文风卡名；
     - 中区展示本项目近期悬浮对话结果（仅展示提问与干净最终结果 + 可点击溯源角标，不显示思考过程），每条结果下方提供 **`插入到光标处`** / **`复制`** / **`查原文`**；
     - 底栏极简单行提问框（`Enter` 发送，`Shift+Enter` 换行）；发送后出现**流光圆环跑马灯**；点击浮窗外侧或按 `Esc` 优雅收起，再次右键可续聊同一永久会话。

---

## 10. `.docx` 双向互通与 GB/T 7714-2015 引文引擎

- **GB/T 7714-2015 格式化器**：
  - 支持两种国标体制一键切换并实时重排全篇与文末参考文献表：
    1. **顺序编码制**（默认）：正文 `[1]`、`[2-4]` 上标角标，文末按首次出现顺序列出；
    2. **著者-出版年制**：正文 `(张三, 2024)` / `(Smith et al., 2023)`，文末按拼音/字母顺序排列。
  - 自动识别文献类型标识（期刊 `[J]`、专著 `[M]`、会议录 `[C]`、学位论文 `[D]`、报告 `[R]`、电子资源 `[EB/OL]`），正确处理中文 3 人以上用「等」与英文 3 人以上用「et al.」，兼容中英文混排文献表。
- **`.docx` 导入（`mammoth`）**：v1 聚焦文字、标题、表格、列表与基础格式——解析本地 Word 文档的各级标题、正文段落、粗斜体、上下标、有序/无序列表与基础表格，映射进 TipTap JSON 并自动应用中文学术默认样式（不含图片插图，旧 Word Zotero 域代码按纯文本导入）。
- **`.docx` 导出（`docx` + 纯 JS LaTeX→OMML 转换，实现决策）**：生成标准 A4 页面（默认上下 2.54cm、左右 3.17cm）、中文宋体小四首行缩进两字符、西文 Times New Roman、黑体各级标题、规范三线/网格表格、正文真实上标引文及文末按 GB/T 7714-2015 自动排版的「参考文献」章节；正文中的 KaTeX/LaTeX 公式优先转为 **Word 原生可编辑 OMML 数学公式（`m:oMath`）**（遇到冷门 LaTeX 宏转换失败时安全回退为标准 `$...$` 公式文本，保证导出永不报错），落盘后返回文件路径并支持调用系统文件管理器快速定位。

---

## 11. 跨平台安装与 GitHub 发布方案

- **零编译发布形态**：仓库内提供完整 TypeScript 源码与构建脚本（`npm run build`），同时提供一键安装脚本：
  - **Windows**：`powershell -ExecutionPolicy Bypass -File .\install.ps1`（或 `node install.mjs`）
  - **macOS**：`bash ./install.sh`（或 `node install.mjs`）
- **安装脚本职责**：
  1. 检测 Node 版本（建议 ≥22.13，优先兼容 Antigravity 内置 Node）；若缺少预构建产物则自动执行 `npm ci && npm run build`；
  2. 将精简运行包（`plugin.json`, `mcp_config.json`, `assets/`, `sidecars/`, `dist/`，无需复制庞大的开发依赖 `node_modules`）原子安装至 `~/.gemini/config/plugins/agy-paper-workbench/`；
  3. 打印清晰的首次启用指引（在 Antigravity「插件 → 已安装」启用「论文工作台」，如 Sidecar 触发标准权限确认框点击「启用」，随后即可从左侧「插件」下方点开「论文工作台」）。
- **GitHub 推送安全边界**：完成全部开发、端到端实测验证并征得用户对仓库名与可见性（Public/Private）的明确确认后，再执行 `git remote` 与 `git push`。

---

## 12. 验证与测试策略

1. **单元测试（Node Test Runner / Vitest）**：
   - Zotero WAL 快照拷贝与 `zotero.sqlite` 多表联合解析（含合集树、删除条目过滤、中文/英文作者与批注）；
   - `node:sqlite` FTS5 `trigram` 中文检索与跨文献范围隔离校验（未勾选文献绝不泄漏进检索池）；
   - 中文学术分句与长短句节奏统计准确性测试；
   - GB/T 7714-2015 顺序编码/著者-年份中英文混排格式化测试；
   - 分层零造句后校验器测试（验证伪造 `[E99]` 拦截、无依据拒答、用户自写句优化边界）；
   - `.docx` 导入导出往返测试（用 `docx` 导出后再解析验证标题、缩进、引文与参考文献完整保留）。
2. **集成与真实界面验证**：
   - 真实启动 Sidecar + MCP Server，通过本机测试桩验证 `bridge.json` 鉴权、永久会话绑定、`turnsSinceLastCompact` 防抖压缩触发与 `transcript.jsonl` 最终结果提取（验证零思考文本泄漏）；
   - 在真实浏览器/Ego Lite 中加载打包后的 `ui.html`（配合 Mock/Live MCP Bridge），实测 A4 分页缩略图、大纲跳转、选中文本浮出优化条 + Diff 替换、光标右键 Liquid Glass 对话框、圆环跑马灯、主题/纸色切换与响应式布局；
   - 真实安装到本机 `%USERPROFILE%\.gemini\config\plugins\agy-paper-workbench\`，并通过 Antigravity `GetAllPlugins` 核验插件被正确识别。

---

## 13. 留给实现者自行决定的细节（What's Left to the Builder）

以下实现细节不影响产品边界，由实现者在编码计划与开发期按最佳实践自行拍板：
- TipTap 具体扩展插件组合与 A4 可视分页测算算法（例如基于内容块真实像素高度的动态页框与缩略图镜像方案）；
- `esbuild` 与 Vite `vite-plugin-singlefile` 的具体打包配置与 Tree-shaking 优化（目标 `ui.html` < 3 MiB）；
- 论文正文 Diff 算法选型（例如中文按字/词粒度的 LCS diff 库）及 Liquid Glass CSS 动画贝塞尔曲线微调；
- `index.sqlite` 内部表结构索引细节与 PDF 分页解析并发限流参数；
- Sidecar `agent-bridge` 轮询退避间隔与超时重试阈值。
