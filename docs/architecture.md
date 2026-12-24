# Agent Workbench 重建架构

不复用旧仓库模块、不迁移旧数据库。Phase 0 的实际审计决定：**Core + ToolLoopAgent + 最小 Harness 组合 + 官方 WorkflowAgent/Local World**。官方 AI SDK Harness V2 当前 AI SDK 适配器强制 Gateway，与自定义 Provider 要求冲突。使用官方 SDK 组件而不是重新实现 SDK。

## 模块边界

```text
src/
  config/      # Zod 校验用户配置、密钥留在 host
  providers/   # 官方 Provider 工厂及显式 Base URL
  agent/       # ToolLoopAgent、toolApproval、官方上下文 helper
  tools/       # 真实业务工具；官方 Bash、MCP 的薄集成
  skills/      # UTF-8 元数据发现和按需加载
  storage/     # Node SQLite 会话、审批记录、非幂等防重
  workflow/    # 官方 WorkflowAgent、编排入口；World 管理其自身 SQLite
  cli/         # CLI 文本及审批交互
  server/      # Hono 本地 HTTP、官方流协议
web/           # 原生 HTML、Tailwind CSS、ai/ui
workflows/     # 由官方 Workflow CLI 编译的 durable 定义
skills/        # 示例
tests/         # 独立测试与 PoC
docs/          # 中文审计/设计/运行指南
```

只在实际需要时新增目录。sandbox 与 policy 可以位于 tools/agent，不建立无意义的包装层。不引入 ORM、事件总线、DI 容器、Monorepo。Hono 使用官方 `workflow build` standalone 输出，不需要 Nitro/Next。前端构建只在 Phase 4 引入 Tailwind 和必要的轻量 bundle，避免 React。

## 唯一数据职责

- 会话及应用权限：原生 SQLite，服务端生成和存储可信消息、审批及不可重复执行记录。
- Durable 执行：Local World 自己的 world.db，不复制实现 Run/Step/Hook 状态机。WorkflowAgent 中模型工厂在 durable step 读取 host 配置，不将密钥序列化。
- ToolLoopAgent：普通对话，不自研工具循环。长任务根据明确选择使用 WorkflowAgent；计划用 Output.object 及 Workflow 的步骤编排。
- 宿主控制：工具白名单、用户审批、一致配置、非幂等工具幂等账本与单一 owner 是必要业务逻辑；SDK 执行未知结果时停止，人工核实。

## 实施与验收

0. 审计：真实包、可运行测试，见审计文档。
1. 基础 Agent：多 provider、ToolLoopAgent、流式 CLI，直接使用 SDK，测试无 Gateway。
2. 执行环境：官方 MCP、just-bash / Bash tool（明确虚拟边界）、UTF-8 Skills、Policy、审批、测试路径和权限；不开放未经验证的真实宿主 Shell。
3. 持久化：会话、任务与审批 SQLite，官方 context helper，WorkflowAgent/Local World，重启测试、暂停、取消、有限安全重试、防重放。
4. 原生 HTML + Tailwind CSS + Hono/ai/ui，ChatGPT 风格，真实 CLI/Web 复用核心、会话管理、流式消息、审批、任务进度及桌面/移动验证。
5. 完整安装/启动/测试、Eval、中文文档、版本及 GitHub Release。

每阶段执行类型检查、Lint、测试、构建成功后提交。实际运行结果优先于设计；不把实验性接口或测试环境中未验证的云能力描述为已实现。

## Phase 1 实施

`config` 校验环境变量，`providers` 返回明确的 LanguageModel 实例（不传 Gateway 字符串模型 ID）。`agent` 仅组合统一指令、工具、安全预算、官方 ToolLoopAgent，CLI 直接消费 SDK `result.stream` 与 `responseMessages`，不重写流协议或工具循环。暂时只保留两个无外部副作用的工具与内存会话。真实 `pnpm chat` 通过 HTTP Mock 完成工具求和与后一轮上下文验证。
