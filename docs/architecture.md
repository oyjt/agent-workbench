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
