# Agent Workbench

基于 Vercel AI SDK 7 的本地优先通用 Agent 工作台（全量重建）。

当前开发分支：统一 Provider、官方 ToolLoopAgent、多轮流式 CLI、Skills、官方 MCP、真实工作区、受控命令与工具审批。AI SDK Harness V2 的现有适配器限制 Gateway 认证，因此采用经过验证的 Core + ToolLoopAgent + 最小应用组合，不需要 AI Gateway。

## 快速开始

最低功能兼容版本：Node.js 22.18.0；本地开发版本为 22.23.2（`.nvmrc`），pnpm 11.25.0。
生产或处理不可信数据请使用已修复安全问题的 Node.js 22.24.0、24.24.0、26.15.1 或对应分支更新的安全补丁版本，见[运行时兼容性与 SQLite 安全](docs/node-compatibility.md)。22.23.2 仅保留开发兼容验证，不是安全部署版本。

```bash
pnpm install --frozen-lockfile
cp .env.example .env
# 在 .env 中填写实际模型
pnpm chat      # 或 pnpm dev
pnpm chat --prompt "分析当前需求"
pnpm chat --help
```

`AGENT_PROVIDER` 可选 `openai`（Chat Completions）、`openai-responses`、`anthropic`（Messages）、`google` 或 `compatible`（OpenAI 兼容 API）。
`AGENT_MODEL` 必须填写模型 ID；`AGENT_API_KEY` 可为空（例如本地兼容服务，官方 Provider 也可使用对应 SDK 默认环境变量）；兼容接口需 `AGENT_BASE_URL`，其他 Provider 可留空或自定义地址。`.env` 自动加载，已导出的环境变量优先。

若需要多模型，使用 `AGENT_PROFILES_FILE=./models.example.json`，指定实际模型 ID 和密钥环境变量名。CLI `pnpm chat --profile local`、`/models`；Web 可选择新会话的模型，已有会话配置不可静默变更。模型目录只返回公开 ID/名称/能力，不传凭据。

CLI 内置 `current_time`、动态计划和按配置启用的真实工作区工具；模型调用 SDK 负责工具执行/终止，每次运行尝试默认最多 8 个模型步骤、180 秒，单次模型输出最多 4096 Token；每个 Run 已报告用量默认预算 200000 Token。工具顺序执行，不自动重试模型请求。供应商可能未报告完整用量，预算不是严格费用承诺。交互支持 `/new` 创建独立会话、`/exit` 退出、Ctrl+C 取消。会话与批准记录已写入 SQLite；外部 MCP、文件写入与固定命令必须确认。

可在 `.env` 设置 `AGENT_MAX_STEPS`、`AGENT_RUN_TIMEOUT_MS`、`AGENT_MAX_OUTPUT_TOKENS` 和 `AGENT_RUN_MAX_TOKENS`，不能通过模型工具自行放宽限制。服务默认限制四个并发运行。

## Monorepo

采用 pnpm Workspace，三个应用 apps/cli、apps/server、apps/web，两个共享包 packages/core、packages/protocol。根目录命令不变。详见 [生产级改造架构](docs/production-architecture.md)。

## 开发验证

```bash
pnpm check
# 真实浏览器集成（只请求本地 Mock）
pnpm exec playwright install chromium
pnpm test:e2e
pnpm benchmark
```

类型检查、Lint、单元与集成测试、Agent Eval、Web 构建。测试使用本地 Mock 服务、临时文件及 SQLite，不需要真实密钥、不消耗模型额度。

- [SDK 能力审计](docs/sdk-capability-audit.md)
- [重建架构与实施路线](docs/architecture.md)

## 执行环境（可选）

在 .env 中按需启用，不默认启动外部服务或命令：

| 配置 | 功能 |
|---|---|
| AGENT_WORKSPACE_MODE=read-only / edit | 默认 off；显式选择读取或编辑模式 |
| AGENT_WORKSPACE=./workspace | 明确选择经过信任的真实项目目录 |
| AGENT_TRUST_WORKSPACE_COMMANDS=1 | 仅 edit 模式有效，显式信任固定命令 |
| AGENT_WORKSPACE_COMMANDS | JSON 对象：命令名 → 固定 argv 数组 |
| AGENT_SKILLS_DIR=./skills | 发现 SKILL.md 元数据，模型通过 load_skill 按需读取 UTF-8 正文 |
| AGENT_MCP_CONFIG=./mcp.example.json | 官方 MCP client，支持 stdio 与 Streamable HTTP |
| AGENT_PERMISSIONS | JSON 对象，工具名或 * 对应 allow / ask / deny |

MCP 示例运行仓库内回显 fixture；远程 HTTP transport 示例：`{"servers":[{"name":"remote","transport":"http","url":"https://example.com/mcp"}]}`（替换为你信任的真实地址）。工具名为 mcp_服务名_工具名。stdio 命令是用户显式配置的宿主进程，**不是沙箱**，只启动可信服务；可用 env / headers 配置其独立凭据，切勿提交本地配置。远程服务要求 HTTPS，环回地址允许 HTTP。MCP 调用不自动重试。

权限使用 AI SDK 的 toolApproval；deny > ask > allow。安全内置工具默认允许；MCP、文件写入以及命令不论配置 allow 与否均必须人工批准，deny 可阻止。交互 CLI 显示真实工具名和参数，输入 y 批准，其他输入拒绝；非交互 --prompt 自动拒绝需审批的调用。每轮最多 8 次人工审批，仍受总 180 秒预算，审批等待最多 60 秒。模型不能通过提示词改变权限。

**执行边界：** 默认不开放工作区与宿主命令。read-only 支持受限路径列表、UTF-8 文本读取、字面搜索、指定文件 Git Diff；edit 增加须审批的唯一精确替换与不覆盖新文件。文件限制 64 KiB，拒绝链接、二进制和常见敏感路径/内容，不能保证识别所有秘密，也不是 OS 沙箱。固定 argv 命令需用户显式信任和人工批准；无 shell、无模型追加参数、限时限输出、最小环境。命令可能执行用户项目代码（拥有宿主进程权限），只对可信工作区启用。目前 Windows 进程树终止未验证，命令执行拒绝开启。旧虚拟 Bash 已移除，不会自动切换到真实 Shell。

```dotenv
AGENT_WORKSPACE_MODE=edit
AGENT_WORKSPACE=./my-project
AGENT_TRUST_WORKSPACE_COMMANDS=1
AGENT_WORKSPACE_COMMANDS='{"test":["pnpm","test"],"typecheck":["pnpm","typecheck"]}'
```

真实生产执行器仍需可靠 OS/VM 隔离验证，详见 [工作区安全边界](docs/workspace.md)。

## 会话持久化（Phase 3a）

默认数据库为 `.workbench/v7/workbench.sqlite`（Node.js 原生 SQLite），可设置 AGENT_DATA_DIR。新目录不读取旧版本数据库。默认会话 ID 为 default，可使用 AGENT_SESSION 或 `pnpm chat --session <ID>` 选择；/new 创建独立会话，/history 查看已完成历史，/resume 或 `pnpm chat --resume` 继续未完成请求，/abandon 放弃（不会撤销已执行工具）。数据包含本地对话与工具结果，请勿提交或共享。

同会话只允许一个执行 owner。模型配置、工作区、MCP 配置及官方工具指纹不匹配时仅允许读取旧会话（CLI `pnpm chat --session ID --history`），创建新会话后才执行。审批和官方消息历史由本地服务保存，不重新询问已记录决定。外部工具实际执行前记录 call ID 和输入指纹，成功后落盘结果；同一调用的重放复用结果、不再次调用。执行中崩溃、连接失败或结果不确定时进入待核实状态，禁止自动重试。旧版虚拟 Bash 的历史记录若存在未完成运行，禁止恢复执行，须人工核实。用户须明确放弃才开始新任务。不能保证任意第三方服务实现 exactly-once。

AGENT_CONTEXT_CHARS 默认为 64000（近似消息 JSON 字符数，4096–1000000）。通过官方 splitMessages / mapToolResults / validateModelMessages 生成安全压缩投影，旧输出可由 read_context 查看，当前轮、用户约束与工具审批链保留。/compact、/usage 分别查看压缩与真实用量统计，窗口占用仅在显式配置后计算。压缩无法满足预算时暂停并提示调整。

## 统一 Run、Plan 与历史任务

普通对话、任务计划和工具审批共用一个长期会话及 SQLite Run。工具 `update_plan` 根据实际进展维护可调整的计划；CLI `/plan`、`/runs` 与 Web 会话内计划展示真实结果。运行事件持久化，模型步骤检查点保留原消息历史；未知外部副作用不自动重演。

旧版 Workflow 数据及产物保留在原库和 World 数据目录，不启动旧 worker，不静默把未完成任务标记为完成。CLI `/legacy` 与只读 `GET /api/legacy-tasks` 查看旧记录；需继续处理旧任务时，使用旧版本及同一数据目录（先停止新服务，备份数据库），不得同时启用两个 owner。本版不再直接依赖 @ai-sdk/workflow、workflow 或 Local World，不启动对应运行时。旧 just-bash 适配器及 Harness demo 依赖已移除。

## Web 工作台

```bash
pnpm web       # 等同 pnpm serve
# 浏览器打开 http://127.0.0.1:3210
```

基于 React 19、Tailwind CSS v4、shadcn/ui 与按需 AI Elements registry 源码组件；继续使用轻量 esbuild 构建与 Hono 静态服务，无需 Vite。使用 AI SDK 官方 UI transport / SSE / 消息解析。支持预设、主题即时预览/导入导出、语义代码颜色，以及真实 Token 与缓存统计。左侧切换或创建会话，中间流式对话、工具详情及审批，会话内展示动态计划及运行进度，审批、停止与恢复共用同一 Run。浏览器刷新读取 SQLite 权威历史；CLI 和 Web 使用相同会话 ID 和配置时共用历史。Web 默认只监听环回；不应暴露到公网或共享代理，尚未实现远程认证。客户端断开不会自动重放工具；使用恢复/放弃操作处理未完成请求。每次服务最多保留 32 个独立执行环境，重启服务不删除持久会话，工作区状态重新核验。模型与 MCP 凭据只从服务端读取。

真实 Hono HTTP 集成测试覆盖官方流解析、批准/拒绝及恢复、CLI 共享持久历史、跨源拒绝和拒绝伪造客户端历史。桌面 1440×900 与移动 390×844 的 Chromium 实测通过对话审批、刷新历史、会话计划及响应式无横向溢出。

## Harness 优化

- [源码调研与 SDK Capability Audit](docs/harness-research.md)
- [Harness 架构与执行边界](docs/harness-architecture.md)
- [扩展开发与 Agent Preset](docs/extension-development.md)
- [主题开发](docs/theme-development.md)
- [Prompt Cache、Tool Delta、上下文与统计](docs/cache-optimization.md)
- [可复现 Benchmark](docs/cache-benchmark.md)

扩展仅显式受信任本地加载（非沙箱），默认不安装远程插件。四个 Agent Preset 共享核心引擎；不引入额外 Agent Harness 或 AI Gateway 强制依赖。缓存指标如供应商未返回则显示未知，不虚构命中率。

## 开发与发布

- `pnpm eval`：确定性 Agent 回归（工具结果、预算终止、审批/拒绝），不消耗模型额度。
- [开发与安全边界](docs/development.md)
- [v0.5.0 发布说明](docs/releases/v0.5.0.md)

本版本是单机个人工作台的可运行 MVP，未开放公网远程认证、真实宿主命令 OS 隔离、多节点调度，也未声称对任意第三方服务实现 exactly-once。

### 子 Agent 与后台任务

通用/Coding/Research Agent 可调用 `delegate`，经审批后将最多两个只读子任务交给同模型、独立 SQLite 会话执行；不会继承父会话历史或权限，不允许子任务写文件、执行外部命令或再次委派。设置 `AGENT_SUBAGENTS=off` 禁用。Web 可查看独立子会话，CLI 使用 `/runs`。

已显式信任的固定项目命令可在审批后用 `start_job` 后台执行；`job_status` 查询状态，Web 面板或 CLI `/jobs` 查看，`/cancel-job ID` 停止。关闭应用会终止所管理的任务；异常退出后状态不确定，不盲目重试。后台执行不是 OS 隔离。
