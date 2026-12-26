# 架构设计

## 分层

```text
CLI / React Web
        │
   Hono HTTP / SSE
        │  可信配置组合（Provider × Workspace）
        ▼
     AI SDK ToolLoopAgent
        │
   Core：工具、审批、上下文、技能、MCP
        │
   SQLite：Session、Run、Approval、Effect、Plan、Event、Job、Artifact、Memory、ToolTiming
```

- `apps/cli`：Node 原生 CLI，交互、人机提问及运行控制。
- `apps/server`：请求验证、设置、执行配置、官方流接口、运行状态；不实现模型调度。
- `apps/web`：会话及设置组件、Markdown 渲染和执行详情；不持有 Provider 凭据，不维护第二个执行状态机。
- `packages/core/agent`：AI SDK ToolLoopAgent，工具调用前审批、回调记录真实用量、上下文投影、子 Agent 与后台任务。
- `packages/core/config`、`workspace`、`policy`：显式本地模型/工作区配置、范围与权限校验、固定命令隔离。
- `packages/core/storage`：node:sqlite，明确的 schema 和事务。没有旧版迁移逻辑。
- `packages/protocol`：可跨客户端使用的 DTO、主题、附件与结构化问题 Schema。

## 会话与运行

Session 具有独立 ID、模型和工作区 ID、配置 scope、标题、置顶/归档及分支来源，SQLite 保存原始 ModelMessage。历史读取不重演工具。用户新请求启动 Run；官方 Agent 流产生模型调用、工具及结果，Run 状态驱动 UI 传输与恢复。

单会话只允许一个执行者。外部工具完成前后分别原子记账，SDK 检查点保存累计消息。未知副作用或缺失检查点进入 reconcile，用户必须核实或放弃。结构化提问的回答通过审批事务持久化，重新启动读取已批准回答而不虚构回复。

分支从已完成用户消息边界或完整历史复制上下文；不复制原运行、审批、任务和外部副作用账本。新分支的敏感操作仍需新的审批。

## 配置与资源

模型与工作区由受信任本地目录指定。每个会话固定配置指纹（Provider、Base URL、模型、工作区、工具 Schema、MCP 配置、权限等）；配置发生变化后旧会话只读。配置设置在空闲状态下重新建立验证过的执行环境，只保存 API 密钥的环境变量名称。服务默认最多四个并发父任务、有限执行环境和后台命令。

上下文投影保留用户约束、当前工具链及审批，旧工具结果可归档读取；图像预算是本地估算，实际用量按 Provider 报告，不能将已知预算视为严格账单承诺。

## 内置工具与产品能力

- 联网：原生 provider tool 由官方 SDK 构造；百炼兼容 Chat 使用已核实的 Provider Options，不配置独立搜索服务；`web-fetch.ts` 在每次连接前固定经检查的公网 DNS 地址。运行搜索模式、实际来源保存在现有 Run 事件中。Policy 不因 Web 选项放宽。
- 文档：`agent/attachments.ts` 统一入口，PDF/OOXML 解析 Worker 限时、限内存。只保存提取文本及附件元数据。
- 产物：`storage/artifacts.ts` 与 `tools/artifacts.ts` 使用同一 SQLite、Run 权限审批、会话隔离和版本检查；只允许文本，预览不执行。
- 记忆：`storage/memory.ts` 使用 scope 限定的 FTS5 用户记忆，显式人工保存和删除；Agent 只负责查询。任务中心读取既有 Run/Job/Approval 视图，不新建调度器。
- 工具耗时：`agent/tool-timing.ts` 在真实本地 execute 周围测量，未知与取消独立显示；模型 Token/cache/cost 沿用原 metrics。浏览器通过已有 MCP 接入。

## 明确不实现

分布式执行器、通用 DAG/Pregel、完整插件市场、任意生成 HTML 的执行、远程多租户、盲目外部重试，以及未验证的 OS 沙箱能力。未来若出现明确的长时间跨进程业务编排场景，再独立评估 Workflow。
