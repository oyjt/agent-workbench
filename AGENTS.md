# 开发约定

- 按官方 AI SDK 7 API 优先实现；不要自研已有的 Agent Loop、模型协议、流协议、MCP 转换。业务持久化在统一 Run，暂不引入 Workflow 引擎。
- pnpm Workspace Monorepo（三个应用、两个共享包） TypeScript + Node.js >=22.18.0（本地按 `.nvmrc` 使用 22.23.2；部署应更新到安全补丁版，详见 docs/node-compatibility.md） + pnpm；不引入 ORM、DI、事件总线。
- 中文文档、必要注释与用户提示；代码标识符使用英文。
- 每阶段运行 `pnpm check` 后提交；使用本地 Mock，不提交真实密钥。
- 未验证 OS 隔离不得宣称沙箱；真实项目权限默认关闭、固定命令仅显式信任，写入和高风险工具必须审批，未知结果不得自动重放。
- 浏览器使用 React、Tailwind CSS v4、按需 shadcn/ui / AI Elements 源码与官方 AI SDK UI 流协议；不重复实现 SSE、状态权威或引入额外框架。Core 不依赖 React。
- 变更任务审批、重试或持久化时，必须保留真实进程中断、检查点及不确定副作用回归测试；外部工具未知结果禁止自动重放。
- `pnpm eval` 验证确定性 Agent 行为，不宣称真实模型效果；正式发布要求锁定版本并通过 CI。
- Cache Benchmark 使用同一 SDK Mock 实验条件，明确区分模拟前缀、真实 Provider usage 与费用估算；未经授权禁止消耗付费模型额度。
- 扩展必须显式可信本地加载，工具保持权限审批和未知结果保护；主题仅校验后的 JSON，不支持任意 CSS/JS。
- Web 关键交互通过 Playwright 验证：pnpm test:e2e。
- 子 Agent 只读、单层、独立会话并有预算；后台命令仅显式配置和审批，进程中断不重放。服务本地绑定并校验 Host/Origin，错误日志不得包含请求体、提示词、原始工具输入或凭据。
