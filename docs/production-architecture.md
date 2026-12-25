# 生产级 Agent Workbench 改造

基线：main `74beb1811033471880f8a0da0ba8219cae18ce84`，Node 24.24.0 下 frozen install、42 项回归、lint、typecheck 和构建通过。单独分支 feature/monorepo，不合并 main。

## 架构

三个应用、两个共享包，单一 pnpm 锁文件：

- apps/cli：终端入口，继续调用 Core。
- apps/server：Hono、可信 Session/Run API、官方 UI stream；服务端拥有权限与配置。
- apps/web：React + Tailwind v4 + shadcn/ui，浏览器只依赖 Protocol，不直接引入 Node 或 SQLite。
- packages/core：官方 ToolLoopAgent 组合、Provider/Skills/MCP、上下文压缩、审批及持久化、执行环境。
- packages/protocol：可跨客户端使用的 DTO、语义主题、纯用量类型和汇总。

当前工作区均为 private package，采用显式 exports 和 workspace:*。根命令保持 cwd，因此 .env、AGENT_DATA_DIR、AGENT_WORKSPACE 原有相对路径语义不变。现有 TypeScript 原生入口保留，最低 Node 22.18.0，推荐安全补丁版本。Web 构建产物单独生成，由 Hono 读取，不启动独立服务器。不引入 Nx/Turbo/ORM 或额外消息队列。

## 分阶段执行

1. 仅搬迁模块边界，保持旧任务入口及 Workflow ID。这是短期迁移桥，不是目标架构。
2. 统一 Session/Run、可修改的 Plan、持久化 ToolInvocation 和检查点，隔离旧 Workflow 只读记录并移除演示型生产入口；保留真实故障测试。
3. 真实项目读取与精确更改，权限由路径和动作校验，可靠隔离尚未完成时不启用任意宿主 Shell。
4. 多 Provider 配置和项目规则、会话管理。
5. 独立子 Agent/后台任务、预算和取消、安全恢复。
6. 回归、真实浏览器验收、中文文档及独立 PR。

## 迁移安全

不清空历史、不重置 SQLite、不把 Workflow 的测试入口当产品能力。已批准工具以实际冻结 ID 和输入绑定；结果不确定时不自动重放。原有数据库留存，未完成旧 Workflow 在旧版本可处理，完成迁移后只读查看（不伪造完成）。实际生产部署不默认使用 Local World。产品不开放公网，远程授权需独立设计。
