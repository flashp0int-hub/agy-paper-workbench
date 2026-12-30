# 论文工作台（`agy-paper-workbench`）实施计划

- **对应设计规范**：[2026-12-29-agy-paper-workbench-design.md](../specs/2026-12-29-agy-paper-workbench-design.md)
- **目标**：零原生 C++ 编译依赖的跨平台（Windows / macOS）Antigravity 原生插件，挂载于左侧「插件 → 论文工作台」（MCP App `global` 入口 + Bundled Sidecar `agentapi` 桥接）。

## 模块划分与职责映射

| 层级 | 文件路径 | 对应规范章节 | 核心验证 |
| --- | --- | --- | --- |
| 清单与构建 | `plugin.json`, `mcp_config.json`, `sidecars/agent-bridge/sidecar.json`, `assets/logo.svg`, `package.json`, `tsconfig.json`, `vite.config.ts`, `scripts/build.mjs` | §3, §4, §11 | `npm run build` 产出 `dist/mcp-server.mjs`, `dist/sidecar.mjs`, `dist/ui.html` (<3 MiB), `dist/pdf-cmaps/` |
| 安装与卸载 | `install.mjs`, `install.ps1`, `install.sh` (LF), `uninstall.mjs`, `README.md` | §4.1, §11 | `install.sh` LF 检查 + 本机 `node install.mjs` 安装至 `~/.gemini/config/plugins/agy-paper-workbench/` |
| 共享契约与纯算法 | `src/shared/types.ts`, `src/shared/gbt7714.ts`, `src/shared/grounding.ts`, `src/shared/chinese-style.ts` | §5–§10 | `tests/shared/*.test.ts`（GB/T 7714 中英文混排、假 `[E99]` 拦截与纠偏、中文句长/分句统计） |
| Sidecar 桥接 | `src/sidecar/{index,agentapi-runner,transcript-reader,bridge-server,session-manager}.ts` | §3.2, §5 | `tests/sidecar/*.test.ts`（永久会话复用、按轮换模、屏蔽 `thinking`、`truncated_fields` 回读、软取消互斥锁、`/compact` 降级、Bearer 401） |
| MCP Server 与本地引擎 | `src/mcp/{index,project-store,zotero-engine,pdf-extractor,style-engine,ai-orchestrator,docx-io,omml,os-dialogs}.ts` | §4–§10 | `tests/mcp/*.test.ts`（WAL 快照、FTS5 中文 trigram、范围隔离、两阶段文风提炼、自动重试校验、DOCX+OMML 往返） |
| React + TipTap 前端 | `src/ui/**` | §8, §9 | `vite build` 零错 + Ego Lite 视觉测试（象牙纸感 / 暗夜玻璃、选区优化浮条 + Diff、右键 Liquid Glass 浮窗、圆环跑马灯、引文溯源卡） |
| 端到端与安装验收 | `tests/e2e/**` | §12 | 真实 stdio JSON-RPC + Sidecar 子进程联调、`GetAllPlugins` 核验、Ego Lite 全流程截图 |

## 关键安全与稳定性红线

1. **零原生 C++ npm 依赖**：统一使用 Node ≥22.13 内置 `node:sqlite` + FTS5 `trigram` 与 `pdfjs-dist`（附 `dist/pdf-cmaps/`）。
2. **零造句双重防线**：A 类 `文献库藏` 默认锁定；后端程序化核验 `[E1..Ek]` 合法性，违规自动触发 1 次严格重写纠偏，仍未核验段标红提示；B 类 `仅基于本稿` 严禁引入外部编号或新事实。
3. **永久单会话与隐私隔离**：绝不自动归档项目会话或全局文风会话；`transcript.jsonl` 解析严禁透出 `thinking` 字段；所有 JSON 写入采用原子重命名；`bridge.json` 使用 32 字节随机令牌与 `0600` 权限。
4. **MCP App 约束**：`open_paper_workbench` 支持 `{}` 入参且返回 <50 KB 概览；所有内部工具声明 `visibility: ["app"]`；前端请求队列最大并发 ≤3，正文 600ms 防抖立即落盘。
5. **v1 文档范围**：聚焦文字、标题、表格、列表、KaTeX/OMML 公式与 GB/T 7714-2015 引文，不包含图片插图导入导出。

## 里程碑与交付顺序

1. **M1 Foundation**：初始化仓库、`package.json` 依赖安装、`src/shared/types.ts` 契约发布，解除 `sidecar`/`backend`/`ui` 阻塞。
2. **M2 Shared Core**：完成 GB/T 7714、Grounder、中文文风统计、安装脚本及 `tests/shared` 单元测试全绿。
3. **M3 Parallel Build**：`sidecar`、`backend`、`ui` 并行实现并各自跑通模块测试与单文件打包。
4. **M4 Independent E2E & Visual QA**：`verifier` 跑通全量单元、构建、MCP+Sidecar 联调、DOCX+OMML 往返、本机安装与 `GetAllPlugins` 检查，以及 Ego Lite 四场景截图验收。
