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
目前 CLI/Web 均使用相同 Runtime，阶段一会话保存在内存。

[架构与实施路线](docs/architecture.md)

## 工具与权限

默认 ReAct 模式支持 `current_time`、`sum`。每轮最多 8 次模型请求、16 次工具执行，180 秒总预算。工具参数用 Zod 校验；工具执行只能经 Harness。
可在 .env 中设置 `AGENT_PERMISSIONS='{"sum":"ask","current_time":"deny"}'`；规则为 deny > ask > allow，配置只能收紧工具的默认权限。CLI 非交互式默认拒绝审批；Web 提供一次性本地审批。

## Skills、工作区与 MCP

- `AGENT_WORKSPACE`：可选工作区，提供 `list_files` / `read_file`；每次读取需批准。阻止路径越界、隐藏文件、常见密钥文件、符号链接和硬链接读取。
- `AGENT_SKILLS_DIR=./skills`：启用技能发现，模型可通过 `load_skill` 按需读取各目录的 `SKILL.md`。
- `AGENT_MCP_CONFIG=./mcp.example.json`：启用官方 MCP SDK 的本地 stdio 服务；示例使用本仓库的回显测试服务。工具命名为 `mcp_服务名_工具名`，参数按服务提供的 JSON Schema 校验，所有调用须批准。

MCP 服务进程在当前用户权限下执行，配置必须由用户信任并显式指定；不能把配置来自模型或第三方的命令直接写入。当前不提供宿主沙箱和远程 MCP；工作区也不是 OS 沙箱，不应指向包含敏感信息的目录。
