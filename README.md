# Agent Workbench

基于 Vercel AI SDK 7 的本地优先通用 Agent 工作台（全量重建）。

当前 Phase 3a：统一 Provider、官方 ToolLoopAgent、多轮流式 CLI、Skills、官方 MCP、虚拟 Sandbox 与工具审批。AI SDK Harness V2 的现有适配器限制 Gateway 认证，因此采用经过验证的 Core + ToolLoopAgent + 最小应用组合，不需要 AI Gateway。

## 快速开始

要求 Node.js 24、pnpm 11.25.0。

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

## 开发验证

```bash
pnpm check
```

类型检查、Lint、单元与集成测试、官方 Workflow PoC 编译及构建。测试使用本地 Mock 服务、临时文件及 SQLite，不需要真实密钥、不消耗模型额度。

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

**沙箱边界：** just-bash 是进程内虚拟解释器，不是 OS/虚拟机沙箱，不支持随意运行宿主 node、git、npm 等原生命令，不向宿主回写或默认开放网络。工作区快照过滤隐藏项、常见密钥名称及内容、链接、二进制和超大文件，但不能保证识别所有敏感文本，请只配置经过筛选的非敏感目录。虚拟修改在进程重启后不会恢复。Skills 中的说明由 Agent 按需执行，脚本不自动执行，虚拟 Bash 仍须批准。普通对话的历史、审批与故障恢复已落盘；长任务的官方 Workflow 编排将在 Phase 3b 完成。

## 会话持久化（Phase 3a）

默认数据库为 `.workbench/v7/workbench.sqlite`（Node.js 原生 SQLite），可设置 AGENT_DATA_DIR。新目录不读取旧版本数据库。默认会话 ID 为 default，可使用 AGENT_SESSION 或 `pnpm chat --session <ID>` 选择；/new 创建独立会话，/history 查看已完成历史，/resume 或 `pnpm chat --resume` 继续未完成请求，/abandon 放弃（不会撤销已执行工具）。数据包含本地对话与工具结果，请勿提交或共享。

同会话只允许一个执行 owner。模型配置、工作区、MCP 配置及官方工具指纹不匹配时要求选择其他会话 ID。审批和官方消息历史由本地服务保存，不重新询问已记录决定。外部工具实际执行前记录 call ID 和输入指纹，成功后落盘结果；同一调用的重放复用结果、不再次调用。执行中崩溃、连接失败或结果不确定时进入待核实状态，禁止自动重试。虚拟 Bash 的内存文件无法跨进程恢复，若已执行 Bash 且沙箱实例丢失，停止恢复并提示核实。用户须明确放弃才开始新任务。不能保证任意第三方服务实现 exactly-once。

AGENT_CONTEXT_CHARS 默认为 64000（近似消息 JSON 字符数，4096–1000000），通过 AI SDK 官方 splitMessages / validateModelMessages 进行上下文裁剪，不拆分当前工具和审批链，保留原始 SQLite 历史。当前轮次超过预算时暂停并提示调整。此预算并非真实 provider token 数。
