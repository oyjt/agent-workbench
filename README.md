# Agent Workbench

基于 Vercel AI SDK 7 的本地优先通用 Agent 工作台（全量重建）。

当前 v0.5.0：统一 Provider、官方 ToolLoopAgent、多轮流式 CLI、Skills、官方 MCP、虚拟 Sandbox 与工具审批。AI SDK Harness V2 的现有适配器限制 Gateway 认证，因此采用经过验证的 Core + ToolLoopAgent + 最小应用组合，不需要 AI Gateway。

## 快速开始

最低功能兼容版本：Node.js 22.18.0；本地开发版本为 22.23.2（`.nvmrc`），pnpm 11.25.0。
生产或处理不可信数据请使用已修复安全问题的 Node.js 22.24.0、24.24.0、26.15.1 或对应分支更新的安全补丁版本，见[运行时兼容性与 SQLite 安全](docs/node-compatibility.md)。22.23.2 仅保留开发兼容验证，不是安全部署版本。

```bash
pnpm install --frozen-lockfile
cp .env.example .env
# 在 .env 中填写实际模型
pnpm chat      # 或 pnpm dev
pnpm chat --prompt "计算 334+584"
pnpm chat --help
```

`AGENT_PROVIDER` 可选 `openai`（Chat Completions）、`anthropic`（Messages）或 `compatible`（OpenAI 兼容 API）。
`AGENT_MODEL` 必须填写模型 ID；`AGENT_API_KEY` 可为空（例如本地兼容服务，官方 Provider 也可使用对应 SDK 默认环境变量）；兼容接口需 `AGENT_BASE_URL`，其他 Provider 可留空或自定义地址。`.env` 自动加载，已导出的环境变量优先。

CLI 内置 `sum` 与 `current_time`；模型调用 SDK 负责工具执行/终止，每轮最多 8 个模型步骤，工具顺序执行，默认 180 秒预算，不自动重试模型请求。交互支持 `/new` 创建独立会话、`/exit` 退出、Ctrl+C 取消。会话与批准记录已写入 SQLite；外部 MCP 与虚拟 Bash 必须确认。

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

类型检查、Lint、单元与集成测试、Agent Eval、官方 Workflow 编译及 Web 构建。测试使用本地 Mock 服务、临时文件及 SQLite，不需要真实密钥、不消耗模型额度。

- [SDK 能力审计](docs/sdk-capability-audit.md)
- [重建架构与实施路线](docs/architecture.md)

## 执行环境（可选）

在 .env 中按需启用，不默认启动外部服务或命令：

| 配置 | 功能 |
|---|---|
| AGENT_SANDBOX=virtual | 官方 just-bash 模拟解释器 + createBashTool，默认 off |
| AGENT_WORKSPACE=./workspace | 显式选择目录，将最多 100 个、每个 64 KiB、总计约 1 MB 的允许文本快照复制到虚拟 /work |
| AGENT_SKILLS_DIR=./skills | 发现 SKILL.md 元数据，模型通过 load_skill 按需读取 UTF-8 正文 |
| AGENT_MCP_CONFIG=./mcp.example.json | 官方 MCP client，支持 stdio 与 Streamable HTTP |
| AGENT_PERMISSIONS | JSON 对象，工具名或 * 对应 allow / ask / deny |

MCP 示例运行仓库内回显 fixture；远程 HTTP transport 示例：`{"servers":[{"name":"remote","transport":"http","url":"https://example.com/mcp"}]}`（替换为你信任的真实地址）。工具名为 mcp_服务名_工具名。stdio 命令是用户显式配置的宿主进程，**不是沙箱**，只启动可信服务；可用 env / headers 配置其独立凭据，切勿提交本地配置。远程服务要求 HTTPS，环回地址允许 HTTP。MCP 调用不自动重试。

权限使用 AI SDK 的 toolApproval；deny > ask > allow。安全内置工具默认允许；MCP 和 Bash 不论配置 allow 与否均必须人工批准，deny 可阻止。交互 CLI 显示真实工具名和参数，输入 y 批准，其他输入拒绝；非交互 --prompt 自动拒绝需审批的调用。每轮最多 8 次人工审批，仍受总 180 秒预算，审批等待最多 60 秒。模型不能通过提示词改变权限。

**沙箱边界：** just-bash 是进程内虚拟解释器，不是 OS/虚拟机沙箱，不支持随意运行宿主 node、git、npm 等原生命令，不向宿主回写或默认开放网络。工作区快照过滤隐藏项、常见密钥名称及内容、链接、二进制和超大文件，但不能保证识别所有敏感文本，请只配置经过筛选的非敏感目录。虚拟修改在进程重启后不会恢复。Skills 中的说明由 Agent 按需执行，脚本不自动执行，虚拟 Bash 仍须批准。普通对话的历史、审批与故障恢复已落盘；长任务使用官方 WorkflowAgent 与 Local World。

## 会话持久化（Phase 3a）

默认数据库为 `.workbench/v7/workbench.sqlite`（Node.js 原生 SQLite），可设置 AGENT_DATA_DIR。新目录不读取旧版本数据库。默认会话 ID 为 default，可使用 AGENT_SESSION 或 `pnpm chat --session <ID>` 选择；/new 创建独立会话，/history 查看已完成历史，/resume 或 `pnpm chat --resume` 继续未完成请求，/abandon 放弃（不会撤销已执行工具）。数据包含本地对话与工具结果，请勿提交或共享。

同会话只允许一个执行 owner。模型配置、工作区、MCP 配置及官方工具指纹不匹配时要求选择其他会话 ID。审批和官方消息历史由本地服务保存，不重新询问已记录决定。外部工具实际执行前记录 call ID 和输入指纹，成功后落盘结果；同一调用的重放复用结果、不再次调用。执行中崩溃、连接失败或结果不确定时进入待核实状态，禁止自动重试。虚拟 Bash 的内存文件无法跨进程恢复，若已执行 Bash 且沙箱实例丢失，停止恢复并提示核实。用户须明确放弃才开始新任务。不能保证任意第三方服务实现 exactly-once。

AGENT_CONTEXT_CHARS 默认为 64000（近似消息 JSON 字符数，4096–1000000）。通过官方 splitMessages / mapToolResults / validateModelMessages 生成安全压缩投影，旧输出可由 read_context 查看，当前轮、用户约束与工具审批链保留。/compact、/usage 分别查看压缩与真实用量统计，窗口占用仅在显式配置后计算。压缩无法满足预算时暂停并提示调整。

## 持久任务（Phase 3b）

先运行 `pnpm serve`（默认 http://127.0.0.1:3210），再另开终端：

```bash
pnpm task start "分析需求并记录结论"
pnpm task list
pnpm task status <任务ID>
pnpm task approve <任务ID> <审批key> yes
pnpm task pause <任务ID>
pnpm task resume <任务ID>
pnpm task cancel <任务ID>
pnpm task retry <任务ID>
```

任务由官方结构化输出生成 1–5 步计划，并通过官方 WorkflowAgent 顺序执行。暂停请求在下一计划步骤边界检查，不强制中断正在执行的工具；人工批准自动等待官方持久 hook。任务状态保留在本地 SQLite 和官方 Local World 的 world.db 中；相同目录只能运行一个 worker。重启服务即可继续已挂起的任务，不能修改模型配置或工作流版本后假设旧任务兼容。显式重试只允许没有已提交产物的失败任务，创建新任务；计划模型步骤有一次有界重试。启动请求响应不确定时保留待绑定任务，不自动重发。

持久任务初期仅提供求和、需审批的 SQLite 产物记录。与普通聊天不同，不开放无法可靠恢复的 MCP/虚拟 Bash/宿主 Shell；记录产物和幂等键同一事务提交。禁止自动重试未知外部副作用。审批先在应用数据库持久化，再投递官方 hook，直到 workflow 确认消费。实测批准提交但尚未投递、以及投递后立即 SIGKILL（响应丢失）分别重启恢复，产物只记录一次。暂停/恢复及取消也由真实本地 worker 验证。Local World 只用于单机本地工作台，不是多节点生产调度器。

## Web 工作台

```bash
pnpm web       # 等同 pnpm serve
# 浏览器打开 http://127.0.0.1:3210
```

基于 React 19、Tailwind CSS v4、shadcn/ui 与按需 AI Elements registry 源码组件；继续使用轻量 esbuild 构建与 Hono 静态服务，无需 Vite。使用 AI SDK 官方 UI transport / SSE / 消息解析。支持预设、主题即时预览/导入导出、语义代码颜色，以及真实 Token 与缓存统计。左侧切换或创建会话，中间流式对话、工具详情及审批，持久任务页面查看计划/进度/产物并进行审批和暂停、恢复、取消。浏览器刷新读取 SQLite 权威历史；CLI 和 Web 使用相同会话 ID 和配置时共用历史。Web 默认只监听环回；不应暴露到公网或共享代理，尚未实现远程认证。客户端断开不会自动重放工具；使用恢复/放弃操作处理未完成请求。每次服务最多保留 32 个独立执行环境，重启服务会清除虚拟 Bash 内存状态，但不删除持久会话。模型与 MCP 凭据只从服务端读取。

真实 Hono HTTP 集成测试覆盖官方流解析、批准/拒绝及恢复、CLI 共享持久历史、跨源拒绝和拒绝伪造客户端历史。桌面 1440×900 与移动 390×844 的 Chromium 实测通过对话审批、刷新历史、任务进度及响应式无横向溢出。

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
