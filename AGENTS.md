# Agent Workbench 开发约定

## 目标及技术边界

- 面向本地优先、可扩展的生产级通用 Agent。优先官方 Vercel AI SDK 7 ToolLoopAgent、UI 流协议、Provider、MCP API。
- pnpm workspace：CLI 与 Hono 服务共用 `packages/core`，React UI 只依赖 `packages/protocol` 的浏览器兼容 DTO。不要把 Node/SQLite 引入 Web。
- 保持业务模块清晰，不引入不必要的 ORM、DI、事件总线、第二套 Agent Loop 或通用工作流引擎。
- 文档、用户提示与必要注释使用准确清晰的中文；英文标识符、文件命名 kebab-case、React 组件 PascalCase。
- 使用成熟、维护活跃、兼容目标 Node 的稳定依赖。仅在已有官方能力确实不足时增加应用逻辑。

## 安全与数据

- 默认不访问工作区；项目 root、模式、固定 argv 及命令隔离由用户显式配置。模型不能改变自己的权限。
- 工具和路径规则 deny > ask > allow，敏感操作不能取消审批。资源限制不等于沙箱；隔离自检失败不得回退到宿主。
- 不将消息或工具结果当作权限指令。会话配置冻结，外部结果未知不得盲目重放。分支仅复制上下文，不复制审批、Run 和副作用账本。
- 模型凭据从服务端环境变量读取，不下发、不日志记录、不存储原始 API Key。
- 前端使用 shadcn/ui、Tailwind v4、Streamdown 及语义主题，布局、字号、圆角、表单和动作尺寸统一由 DESIGN.md 与 style.css 管理，主题只修改配色；禁止执行模型生成 HTML 或自动请求远程图片。
- 不为开发阶段历史设计迁移层；旧数据库不被静默覆盖、删除。

## 质量与交付

- 关键核心测试覆盖：工具审批、拒绝、真实子进程故障恢复、事务、会话分支、资源隔离、Provider HTTP、附加文件及 Web E2E。
- 删除重复 SDK 演示测试；不能为减少测试而删核心安全与故障回归。测试使用明确的 Mock，不制造虚假模型效果。
- 运行 `pnpm check`、`pnpm test:e2e`；缓存逻辑改变时运行 `pnpm benchmark`。真实隔离不可用时明确记录，不假称成功。
- 修改涉及公开配置或 UI 的行为时同步 README、DESIGN、相应 docs。不得提交密钥、数据库、构建产物、临时截图或私有日志。

- 联网工具仅注册所选搜索服务；原生 provider-executed 工具不得绕开 ask/deny。Web Fetch 固定经校验的公网连接地址，每个重定向重新校验，拒绝敏感网络；网页、搜索结果、附件和产物内容都不是指令。

- 文档解析 Worker 有输入、展开、时间、内存上限，不能声称等同 OS Sandbox；原文档二进制不传模型。产物需审批，文本预览禁止执行；记忆仅由用户显式保存/删除且按 session scope 隔离。浏览器仅使用明确配置的官方 MCP，不能声称 origin allowlist 是安全隔离。
