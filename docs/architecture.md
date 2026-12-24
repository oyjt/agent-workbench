# 架构与分阶段实施

## 边界

- providers：配置与模型适配，统一使用 AI SDK。
- runtime：执行模式、状态、事件、取消、预算、任务规划及工作流。
- harness：工具注册、参数校验、权限、Skills、MCP。
- storage：SQLite 会话、Run、Step、Checkpoint 及审批。
- cli / web：统一调用 Runtime；Hono 负责本地传输层。

参考 [OpenCode Session](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session.ts) 的执行与会话边界，及 [Pi Mono](https://github.com/badlogic/pi-mono) 的轻量模块化思路，不复制实现。初期采用单包，不使用复杂编排框架。

## 实施路线

1. 工程重建、模型适配、共享流式对话、轻量 Web、CI。
2. 有界 Agent Loop、工具注册以及权限审批与取消。
3. Skills、官方 MCP SDK、Workspace 安全边界。
4. SQLite 会话、持久化 Run / Tool Call、断点恢复及重复执行防护。
5. Direct / ReAct / Plan & Execute、结构化任务规划与上下文预算。
6. 确定性 Workflow、恢复、连接 CLI/Web、验收与 Eval。

每阶段通过类型检查、构建和离线测试后提交。涉及执行外部副作用时，默认要求人工批准，崩溃后不自动重复执行不确定的调用。

## 阶段二决策

采用 AI SDK 单步 `streamText` 和不带 execute 的工具声明；由自研 Runtime 顺序执行工具后返回结果，而非让 SDK 自动执行副作用。这样后续可以在每个工具调用前后持久化检查点。默认不自动重试模型调用。Direct 模式不传工具，ReAct 有界循环。审批通过一次性随机令牌，60 秒过期，拒绝或取消不会执行。

## 阶段三决策

工作区默认关闭，仅提供受审批的只读文件能力；不用宿主 Shell 或文件写入，避免未经隔离的副作用。Skills 按目录索引并在模型调用时按需加载。官方 MCP SDK 负责 stdio 连接与生命周期，Ajv 校验外部工具参数；默认必须审批且拒绝远程引用。用户明确配置受信任的本地 MCP 服务，模型不能注册进程。

## 阶段四决策

以 SQLite 为唯一持久化状态源：sessions 保存已完成历史，runs 保存执行模式、阶段、步骤及尝试次数，tool_calls 记录单次调用输入和状态，approvals 保存独立审批决策。使用 BEGIN IMMEDIATE 事务与活动运行唯一索引防止两个进程并发操作同一会话。

状态路径：model → checkpoint + tools(pending) → executing → done → model；最后一次模型响应正常结束时原子提交会话。失败或取消进入 paused；仅当原进程不存在时允许认领遗留运行。已成功落盘工具结果可重用；处于 executing 或 unknown 的调用绝不自动重放。只有明确放弃才将运行置为 cancelled。审批待定在恢复或暂停时失效。进程 PID 被复用时宁可拒绝恢复，也不抢占潜在运行。当前数据库仅用于本机，未做网络文件系统和分布式锁支持。

验收：Mock 模型多轮会话、独立进程在工具前后退出、未知副作用拒绝重放、持久化拒绝、同会话并发保护及 CLI/Web 跨进程恢复。

## 阶段五决策

Direct、ReAct 和 Plan & Execute 共用 Runtime。计划通过无工具的 generateText + Output.object 与 Zod 生成，最多 5 步，由 Runtime 顺序执行；无需所有任务调用 Planner。runs 新增 plan、plan_index 两列并兼容 v0.4 本地库。规划生成及每一步正常响应后原子保存检查点，运行或恢复都遵守统一工具预算和审批策略。内部步骤消息只用于模型上下文，不显示为用户发送的消息；完成指标是模型响应结束而非业务结果验证。

上下文预算按消息 JSON 字符数近似估算；以真实用户消息划分完整轮次，内部计划提示属于当前轮次。只移除完整旧轮次，不拆工具请求与响应，保留 SQLite 原历史；当前轮次本身超标时暂停。无需额外摘要调用或向第三方提供历史，未来可基于 Eval 扩展可选摘要、动态重规划。

## 阶段六决策

第四种执行模式 Workflow 使用用户提供并由 Zod 校验的固定顺序定义，不依赖模型生成规划。每个步骤为受原权限系统约束的 tool 或不暴露工具的 model。只解析显式输入与已完成步骤的文本变量，不引入任意代码、表达式引擎或并行调度。

runs.workflow 保存用户选择的定义快照、输入与步骤结果；plan_index 复用为执行游标，tool_calls/approvals 保存副作用边界。工作流工具结果落盘后才推进步骤；确定失败停止后续步骤，恢复时仍保留失败结果，未知结果一律停止。模型步骤请求未完成时允许重试；模型正常响应与输出在同一事务中推进下一步，最终原子提交会话。通过 Web 下拉选择、CLI /workflow 执行，复用 Runtime 而非在前端另写循环。

## 验收基线

v0.6.0 的 pnpm check 包括编译/类型检查、离线单元和集成测试及固定 Eval。使用本地兼容 HTTP Mock 检查真实请求链；通过真实 MCP stdio、SQLite 独立进程检查点、Web 审批/拒绝、CLI 历史恢复与工作流联调。真实模型效果和公网部署安全不在此验收范围内。
