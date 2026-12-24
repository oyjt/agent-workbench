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
