# Agent Workbench

基于 Vercel AI SDK 7 的本地优先通用 Agent 工作台（全量重建）。

当前处于 Phase 0。已用官方 SDK 的实际包和可运行测试确定架构，尚未提供正式 CLI/Web 应用。

要求 Node.js 24、pnpm 11.25.0。

```bash
pnpm install --frozen-lockfile
pnpm check
```

- [SDK 能力审计](docs/sdk-capability-audit.md)
- [重建架构与实施路线](docs/architecture.md)

测试使用本地 Mock 服务、临时文件及数据库，不需要任何 API Key，也不消耗模型额度。
