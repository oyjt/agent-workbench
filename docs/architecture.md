# Agent Workbench 重建架构

> 此文包含 v0.5.0 历史决策与审计结果；生产级 Monorepo 及统一 Runtime 以 [最新架构](production-architecture.md) 为准。

> 本文记录最初重建方案。后续 Harness 专项的 React UI、缓存、扩展和主题决策见 [Harness 架构](harness-architecture.md)，以实际代码与新文档为准。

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

## Phase 2 实施

Agent environment 只组合官方 MCP client、Bash tool、just-bash 和少量配置逻辑。MCP 工具由官方 client 转换，配置命名空间、生命周期与审批是应用职责；默认不自动重试且拒绝未知工具。工作区复制受限 UTF-8 文本到虚拟解释器，避免整目录挂载和宿主回写。使用 readBoundedText 和 metadata 发现技能，不使用已实测中文损坏的 Harness skill helper。官方 toolApproval 控制自动拒绝与人工暂停；CLI 只在人工审批请求后追加官方 ToolApprovalResponse 并继续 SDK，不接管模型/工具循环。非TTY拒绝，批准次数与整个任务时间有界。真实双 MCP transport、虚拟文件、中文技能、deny、TTY批准/拒绝和非TTY默认拒绝均加入测试。

Phase 2 不把虚拟解释器描述为 OS 级隔离，也没有承诺跨进程保持虚拟文件。真正宿主隔离适配须另行验证。Phase 3 需要把可信审批、外部工具执行状态与官方 Workflow hook 投递连起来，明确处理记录批准后但尚未投递、投递成功而丢失响应的两种重启边界。

## Phase 3a 实施

应用 SQLite 仅保存自身负责的可信会话、当前对话检查点、审批决定以及外部工具执行账本，不重复实现官方 ToolLoopAgent。会话开始与认领、审批决定、追加一次官方 approval response、完成会话均使用事务；进程失效后的恢复不会重新询问已记账批准。敏感工具包装只在实际 execute 边界登记 call ID / 输入指纹，成功结果可复用，未知状态阻止后续执行并暂停核实。使用官方 fingerprintTools 与配置指纹隔离会话，避免恢复到其他 MCP 配置或工具定义。工具指纹不能证明远端行为未改变，仍须信任用户配置。

官方 splitMessages 与 validateModelMessages 在 prepareStep 中控制近似上下文预算，完整保留当前轮次、不改变 SQLite 历史。实测批准落盘后重开 SQLite、完成工具但模型失败后的恢复只产生一次外部模拟副作用；独立进程在效果发生与结果记账之间退出，被标为 reconcile 并禁止重放；同会话 owner 并发保护，虚拟沙箱丢失不能恢复。下一子阶段将同一应用审批账本与官方 Workflow Local World 的 hook 投递边界联通，并通过真实进程中断测试。

## Phase 3b 实施

`workflows/task.ts` 是正式长任务的官方 Workflow 定义，计划采用 generateText / Output.object / Zod，执行采用 WorkflowAgent 而非重新实现模型循环。应用 SQLite 存计划、进度、工具审批与可查询任务产物，官方 World 负责 durable step、hook、run 与取消。Loopback Hono worker 通过单一 PID owner 防止重复启动 World；命令行 `pnpm task` 只调用本地任务 API。批准先写 app DB 后投递官方 hook；若投递响应丢失，重复投递并等待 workflow 对持久决定的消费确认，不将 hook 不存在视作成功。实际两次 SIGKILL 故障测试覆盖该窗口；SQLite 产物与幂等键同一事务，冲突拒绝。任务暂停在计划边界，取消使用官方 getRun.cancel，失败重试显式开启新任务且不得有已提交产物。持久任务仅接入可验证的安全工具与本地事务性产物，不能把普通聊天的进程内 MCP/虚拟沙箱假称跨进程恢复。官方 Local World 仅单机使用。

## Phase 4 实施

Web 不引入 React、Vite、组件库。原生 HTML + Tailwind CSS 4 + 小型 TypeScript bundle，浏览器使用 AI SDK 的 DefaultChatTransport 与 readUIMessageStream；服务端使用 SDK toUIMessageStream 与 createUIMessageStreamResponse，无自定义 SSE 消息协议。Hono Web API 只接受用户文本、服务端生成的会话 ID 与已记录审批决定，禁止客户端提交模型历史或工具结果。读取 SQLite 权威历史并仅投影用于显示的文本、工具调用和结果；不渲染 HTML，避免模型内容注入。CLI 和 Web 共享 streamChat、权限、审批、效果账本、SQLite 及同一配置指纹。浏览器断开后仍记录真实执行状态；环回服务检查 Host、Origin、JSON 请求类型，不充当公网多用户服务。每次服务最多保留 32 个会话执行环境，虚拟文件仅在实例生命周期内存在。持久任务页面直接复用 Phase 3 官方 Workflow API，无重复调度逻辑。桌面/移动 Chromium 实测及真实 HTTP 无密钥集成测试。
