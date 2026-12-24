# Agent Workbench

本地优先的通用 Agent 工作台。采用 Vercel AI SDK 统一模型调用，自研 Agent Runtime / Harness。
本次从零重构，不兼容旧版数据，不整合其他仓库。历史提交仍保留。

## 开始使用

要求 Node.js 24 和 pnpm 11。

```bash
pnpm install
cp .env.example .env
# 编辑 .env，填写实际模型和 API 配置
pnpm dev          # CLI 对话（也可以 pnpm chat）
pnpm web          # http://127.0.0.1:3000
pnpm check        # 类型检查、构建、测试
```

支持 OpenAI、Anthropic、Google、OpenAI 兼容接口与可选 AI Gateway。
模型 ID 由用户配置；Gateway 使用 AI_GATEWAY_API_KEY。
官方供应商可使用各自 SDK 默认凭据环境变量。
Web 仅监听本地地址，使用轻量 HTML/CSS/JS；凭据留在服务端。
CLI/Web 均使用相同 Runtime 和本地 SQLite 会话。

[架构与实施路线](docs/architecture.md)

## 工具与权限

默认 ReAct 模式支持 `current_time`、`sum`。普通模式最多 8 个模型执行轮次、16 次工具执行，单次运行 180 秒预算。工具参数用 Zod 校验；工具执行只能经 Harness。
可在 .env 中设置 `AGENT_PERMISSIONS='{"sum":"ask","current_time":"deny"}'`；规则为 deny > ask > allow，配置只能收紧工具的默认权限。CLI 非交互式默认拒绝审批；Web 提供一次性本地审批。

## Skills、工作区与 MCP

- `AGENT_WORKSPACE`：可选工作区，提供 `list_files` / `read_file`；每次读取需批准。阻止路径越界、隐藏文件、常见密钥文件、符号链接和硬链接读取。
- `AGENT_SKILLS_DIR=./skills`：启用技能发现，模型可通过 `load_skill` 按需读取各目录的 `SKILL.md`。
- `AGENT_MCP_CONFIG=./mcp.example.json`：启用官方 MCP SDK 的本地 stdio 服务；示例使用本仓库的回显测试服务。工具命名为 `mcp_服务名_工具名`，参数按服务提供的 JSON Schema 校验，所有调用须批准。

MCP 服务进程在当前用户权限下执行，配置必须由用户信任并显式指定；不能把配置来自模型或第三方的命令直接写入。当前不提供宿主沙箱和远程 MCP；工作区也不是 OS 沙箱，不应指向包含敏感信息的目录。

## 持久化与恢复

默认数据库为 `.workbench/workbench.sqlite`（Node.js 原生 SQLite，无额外 ORM），会话 ID 为 `default`。可通过 `AGENT_DB` 和 `AGENT_SESSION` 选择数据库和会话。同一 ID 必须使用相同模型与工作环境配置；不同模型可使用不同 ID。CLI 和 Web 在相同配置下共享历史，每个会话同一时间只允许一个运行。

- CLI：`/history` 查看历史，`/resume` 恢复未完成任务，`/abandon` 放弃（不会撤销外部操作）。
- Web：页面自动加载已提交历史，出现未完成任务时可点击“恢复”或“放弃”。
- 中断时仅重试尚无完整响应的模型请求；已经落盘的工具结果不会再执行。审批决定单独记录，恢复时未执行的敏感工具需重新批准；拒绝的调用不会因修改配置而绕过。
- 工具进入执行但结果未落盘（例如进程崩溃或超时），状态视为不确定，恢复停止，必须人工核实后放弃任务。不会自动重放外部操作。
- 暂不支持跨机器共享数据库、自动清除存活进程的运行锁或恢复模型的中间 token 流。数据库包含对话和工具输入输出，请勿提交或共享。

## 任务规划与上下文

默认 **ReAct**：自主决定是否调用已授权工具。简单问题使用 **Direct**：只调用模型，不暴露工具。复杂目标主动选择 **Plan & Execute**：先用 AI SDK 的结构化输出生成 1–5 个顺序步骤（规划阶段无工具），再按步骤执行、流式展示计划和输出。计划与当前步骤写入 SQLite；恢复不会重新规划或重复已完成步骤。计划步骤结束仅表示模型完成该步骤响应，不等于外部目标已独立验证成功。

CLI 示例：

```text
/direct 解释 Agent Runtime 的职责
/react 查询当前 UTC 时间
/plan 分析给定项目目标并提出可验收的方案
```

Web 输入框可选择对应模式，无需强制所有问题经过规划。ReAct 最多 8 次模型请求（允许 16 次含失败的累计尝试）、规划执行最多 16 个执行轮次（含规划最多 24 次累计模型尝试），均限制 16 次工具调用及单次运行 180 秒。模型接口须支持所选能力；不支持结构化输出的模型可选 Direct/ReAct。

`AGENT_CONTEXT_CHARS` 默认 64000，用于近似限制发送给模型的消息 JSON 字符数（不等于 Token 数，不包含工具 schema 与 system prompt）。优先保留最新完整轮次以及其中的工具调用/结果、计划步骤提示；超预算时只裁剪完整较早轮次，提示省略数量，SQLite 保留全部历史供查看。当前轮次本身过长则暂停并提示调整预算或放弃。暂不引入额外的模型摘要服务。

## 确定性 Workflow

对于固定开发流程或业务操作，选择用户预先定义的工作流，不让模型重新规划。将下列配置放在 .env 中：

```dotenv
AGENT_WORKFLOW_CONFIG=./workflows/example.json
```

示例包括“计算并生成报告”和“查询当前时间”。CLI 执行：

```text
/workflows
/workflow calculate-report 生成简短计算报告
/workflow current-time 查询当前时间
```

Web 执行模式下拉框会自动出现配置中的工作流。工作流 JSON 由用户显式配置，最多 16 个定义，每个定义 1–8 个顺序步骤：

- `kind: "tool"`：调用注册工具，按既有权限和参数规则执行（MCP、文件工具必须审批）；失败停止后续步骤。
- `kind: "model"`：执行固定提示，模型不暴露任何工具；用模型文本作为步骤输出。
- 仅允许 `{{input}}`（用户本次输入）与 `{{steps.<id>}}`（已完成步骤文本）引用。不得引用未来步骤，不执行表达式或任意代码。替换后的数据不会递归解释为模板。

运行时保存工作流定义快照、步骤索引及输出，重启可恢复，已完成步骤不重复执行。工具结果不确定仍需人工核实；工具明确失败或被拒绝后停止，不能通过恢复重复执行该工具。若需要重跑必须先明确放弃。工作流输出引用为最多 16000 字符文本，具体类型由目标工具 schema 校验。

## 验证

```bash
pnpm typecheck  # TypeScript 类型检查
pnpm build      # 编译到 dist/
pnpm test       # 单元及集成测试，含 SQLite 真实进程恢复、MCP stdio、兼容 HTTP 流和 Web 审批
pnpm eval       # 固定离线任务：直接问答、真实计算、权限拒绝、完整上下文链
pnpm check      # 以上全部检查
```

测试使用 Mock 模型或本地 HTTP 服务，不需要真实模型凭据。GitHub Actions 每次推送运行完整检查。Eval 验证运行机制和安全约束，不代表真实模型质量、成本或复杂任务成功率。

## 当前边界

该版本是具备可恢复执行机制的本地 MVP，而不是开放公网的多租户服务。Web 原生 HTML/CSS/JS 保持轻量；SQLite 单机共享；Workspace 只读，MCP 仅 stdio 且不是安全沙箱；不支持任意 Shell、文件写入、远程 MCP、多 Agent 团队、并行/DAG 工作流、动态重规划或分布式执行。模型供应商真实效果需使用用户配置的模型验证，测试不使用真实密钥。
