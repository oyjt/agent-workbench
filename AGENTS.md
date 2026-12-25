# 开发约定

- 按官方 AI SDK 7 API 优先实现；不要自研已有的 Agent Loop、模型协议、流协议、MCP 转换或 Workflow 引擎。
- 单包 TypeScript + Node.js >=22.18.0（本地按 `.nvmrc` 使用 22.23.2；部署应更新到安全补丁版，详见 docs/node-compatibility.md） + pnpm；不引入 ORM、DI、事件总线及 Monorepo。
- 中文文档、必要注释与用户提示；代码标识符使用英文。
- 每阶段运行 `pnpm check` 后提交；使用本地 Mock，不提交真实密钥。
- 沙箱未验证的隔离能力不得承诺；高风险工具必须审批，未知结果不得自动重放。
- 浏览器只使用原生 HTML、Tailwind CSS、轻量 TypeScript 与官方 AI SDK UI 流协议，不重复实现 SSE 或增加前端框架。
- 变更任务审批、重试或持久化时，必须保留真实双库中断及不确定副作用回归测试；外部工具未知结果禁止自动重放。
- `pnpm eval` 验证确定性 Agent 行为，不宣称真实模型效果；正式发布要求锁定版本并通过 CI。
