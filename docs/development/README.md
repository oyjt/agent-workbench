# 开发与测试

```bash
pnpm install --frozen-lockfile
pnpm format:check
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm exec playwright install chromium
pnpm test:e2e
pnpm eval
pnpm benchmark
```

`pnpm check` 组合类型、Lint、核心测试及构建。优先在现有模块实现需求，只有拥有独立职责才新建模块。UI 通过 React 组件组合，Core 不依赖 React。新需求先确定执行语义、安全边界与验收条件，再添加必要测试。

关键测试涵盖真实 Model Provider HTTP、MCP、Skills、批准与拒绝、结构化人工回答、独立进程退出、真实命令副作用不重放、上下文与配置隔离、会话及文件附件，以及 Playwright 端到端。所有测试默认使用 SDK Mock、本地 HTTP fixture 或真实本地数据/进程，不消耗真实模型额度；真实模型评测必须主动明确确认，CI 只运行确定性 eval。

CI 维持 Node.js 22.18.0、22.23.2、22.24.0、24.x、26.x 功能检查，另对 22.13.0 验证原生 TypeScript 入口不满足当前运行要求。端到端以真实 Chromium 验证核心桌面与移动端流程。Bubblewrap 测试根据实际自检结果验证成功隔离或明确拒绝，不模拟隔离成功。

使用 Oxfmt 统一 TypeScript、TSX 源码格式；代码与文档风格统一，提交前检查 git diff；业务代码中不要加入纯演示工具、测试数据、假进度、虚构模型调用或无意义二次封装。
