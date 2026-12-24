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
