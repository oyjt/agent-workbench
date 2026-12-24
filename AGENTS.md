# 开发约定

- 按官方 AI SDK 7 API 优先实现；不要自研已有的 Agent Loop、模型协议、流协议、MCP 转换或 Workflow 引擎。
- 单包 TypeScript + Node.js 24 + pnpm；不引入 ORM、DI、事件总线及 Monorepo。
- 中文文档、必要注释与用户提示；代码标识符使用英文。
- 每阶段运行 `pnpm check` 后提交；使用本地 Mock，不提交真实密钥。
- 沙箱未验证的隔离能力不得承诺；高风险工具必须审批，未知结果不得自动重放。
