# Agent Workbench

基于 Vercel AI SDK 7 的本地优先通用 Agent 工作台（全量重建）。

当前 Phase 1：统一 Provider、官方 ToolLoopAgent、多轮流式 CLI 及真实工具调用。AI SDK Harness V2 的现有适配器限制 Gateway 认证，因此采用经过验证的 Core + ToolLoopAgent + 最小应用组合，不需要 AI Gateway。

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

CLI 内置 `sum` 与 `current_time`；模型调用 SDK 负责工具执行/终止，每轮最多 8 个模型步骤，工具顺序执行，默认 180 秒预算，不自动重试模型请求。交互支持 `/new` 清空本次内存对话、`/exit` 退出、Ctrl+C 取消。此阶段不持久化会话，不提供外部副作用工具。

## 开发验证

```bash
pnpm check
```

类型检查、Lint、单元与集成测试、官方 Workflow PoC 编译及构建。测试使用本地 Mock 服务、临时文件及 SQLite，不需要真实密钥、不消耗模型额度。

- [SDK 能力审计](docs/sdk-capability-audit.md)
- [重建架构与实施路线](docs/architecture.md)
