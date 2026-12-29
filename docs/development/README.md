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

`pnpm check` 组合格式、类型、Lint、核心测试及构建。确定性 Agent Eval 单独以 `pnpm eval` 运行。优先在现有模块实现需求，只有拥有独立职责才新建模块。UI 通过 React 组件组合，Core 不依赖 React。新需求先确定执行语义、安全边界与验收条件，再添加必要测试。

关键测试涵盖真实 Model Provider HTTP、MCP、Skills、批准与拒绝、结构化人工回答、独立进程退出、真实命令副作用不重放、上下文与配置隔离、会话及文件附件，以及 Playwright 端到端。所有测试默认使用 SDK Mock、本地 HTTP fixture 或真实本地数据/进程，不消耗真实模型额度；真实模型评测必须主动明确确认，CI 只运行确定性 eval。

CI 功能检查矩阵为 Node.js 22.18.0、24.x、26.x；Node 24.x 额外单独执行真实 Chromium 端到端与确定性 Agent Eval，避免重复执行。Bubblewrap 普通测试根据实际自检结果验证成功隔离或明确拒绝；独立 Linux 正向诊断工作流仅在真实拒绝/隔离边界均获得证据时通过，不模拟成功。

使用 Oxfmt 统一 TypeScript、TSX 源码格式；代码与文档风格统一，提交前检查 git diff；业务代码中不要加入纯演示工具、测试数据、假进度、虚构模型调用或无意义二次封装。

基准脚本仍可独立运行；本地生成结果忽略，不覆盖仓库内的历史实测说明。历史原始数据可从相应报告的固定 Git 提交链接读取。
