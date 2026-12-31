# 配置指南

Web 默认监听 `127.0.0.1:3210`，无需业务模型即可打开设置；CLI 执行需要可用模型。

## 模型

使用界面「设置 → 模型供应商」，或显式配置 `AGENT_PROFILES_FILE`。未显式指定文件时，UI 保存到 `AGENT_DATA_DIR/models.json`（数据目录默认 `.workbench/v8`）；亦可使用 `.env` 的单模型配置。仅手动维护目录时，先创建自己的 JSON 文件，例如 `./.workbench/local-models.json`，再设置 `AGENT_PROFILES_FILE`。无需复制根目录 JSON 示例。

```json
{
  "default": "local",
  "profiles": [
    {"id":"local","label":"本地模型","provider":"compatible","model":"my-model","baseURL":"http://127.0.0.1:11434/v1"},
    {"id":"openai","label":"OpenAI","provider":"openai-responses","model":"your-model","apiKeyEnv":"OPENAI_API_KEY","supportsImages":true}
  ]
}
```

Provider 支持 `openai`（Chat Completions）、`openai-responses`、`anthropic`、`compatible`、`google`。Base URL 不得内嵌密码、查询参数或 fragment。实际密钥在服务端 `.env` 或环境变量中；模型目录只引用变量名。不确定模型是否支持图片时不要启用 supportsImages。选定模型并创建新会话，已存在会话不会更换模型。

### 单次输出预算

兼容 OpenAI Chat Completions 的 Provider 默认通过官方 SDK 请求流式用量（`stream_options.include_usage=true`），以便累计真实 Token 与安全续接。若服务拒绝此标准参数、返回的用量缺失或不完整，不会自动换参数重新请求或猜测用量；需要核实该服务支持情况，必要时更换兼容提供方。

默认每次模型请求的单次输出配置为 `32768` Token，包括普通对话、工具循环和子 Agent。推理模型可能将思考 Token 计入该预算。

- 全局：`AGENT_MAX_OUTPUT_TOKENS=32768`；设为 `auto` 时不设置独立单次上限；SDK / Provider 实际能力和下述累计预算仍有效。
- 模型目录：可选 `maxOutputTokens`（64–1000000 的整数），例如 `65536`；未配置则继承全局，显式 `null` 使用 SDK / Provider 默认单次上限，但仍受累计预算保护。Web 模型设置可直接编辑。
- 数值是请求预算，不是模型能力声明。若模型或中转站只接受更低上限，请按实际规格覆盖。若此前显式设置过 `AGENT_MAX_OUTPUT_TOKENS=4096`，更新后需修改或删除该配置才能使用新的默认值。
- 仅实际标准化 `finishReason=length` 且检查点、权限、预算安全时，同一 Run 最多自动续接两次，保留已有内容且不重放已完成工具。第三次截断可手动续写，但不重置累计 Run 预算。实际请求上限结合单次配置、可用上下文与剩余 Run Token 预算取安全值；未知限制不编造。累计模型调用/Steps、Token、时间和未知用量保护始终生效，即使 `auto` 也不允许无限输出。

### 模型推理能力

默认不猜测推理档位；明确知道模型支持的协议和取值后，才在设置中配置 `reasoning`（不配置则沿用模型默认值）。例如 DeepSeek 官方 V4 兼容 Chat Completions 端点：

```json
{"id":"deepseek","provider":"compatible","model":"your-deepseek-model","baseURL":"https://api.deepseek.com/v1","apiKeyEnv":"DEEPSEEK_API_KEY","reasoning":{"style":"deepseek","levels":["none","high","max"]}}
```

- `style: sdk`：使用 AI SDK 7 顶层 `reasoning` 参数；只登记当前模型真实支持的 `none/minimal/low/medium/high/xhigh/max` 档位。
- `style: deepseek`：仅适用于兼容 API，明确通过 `thinking.type` 和 `reasoning_effort` 发送关闭/高/最大强度。按实际模型核实协议，不能假设所有兼容服务都接受。
- 如果使用单模型环境变量，使用 `AGENT_REASONING_STYLE` 与逗号分隔的 `AGENT_REASONING_LEVELS`。能力登记变化会冻结旧会话配置，需新建会话。
- 未公开文本推理的 Provider 不会显示虚假的思考过程。引擎的总运行、Token、输出预算仍生效。

## 工作区

设置页支持创建和编辑工作区，默认保存于数据目录的 workspaces.json。也可先创建自己的 JSON 文件，例如 `./.workbench/local-workspaces.json`，再显式设置 `AGENT_WORKSPACES_FILE`：

```json
{
  "default":"chat",
  "workspaces":[
    {"id":"chat","label":"普通聊天","mode":"off"},
    {"id":"project","label":"项目","root":"/path/to/project","mode":"read-only"}
  ]
}
```

项目目录使用服务端绝对路径；配置文件中的相对路径相对于文件所在目录。普通聊天不读取真实文件；只读模式提供文件列表、读取、搜索、Git 状态和 Diff；edit 模式增加明确审批的安全文件修改。命令必须由用户审计后在配置文件中以固定 argv 登记：

```json
{"id":"coding","label":"开发项目","root":"/path/to/project","mode":"edit","trustCommands":true,"isolation":"bubblewrap","commands":{"test":["node","--test"]}}
```

Linux Bubblewrap 要求可信管理员所有、非 setuid 的上游 0.12.0+ 系统二进制，固定合成文件、环境及 namespace 真实自检失败会拒绝启动命令，不会降级执行。工作区含硬链接、特殊文件或嵌套挂载时保守拒绝；请使用用户明确选择的独立项目目录。只有明确受信任的项目才能选择 `isolation: "trusted"`，此模式没有 OS 隔离。

## 权限策略

`AGENT_PERMISSIONS` 为严格 JSON 对象：

```dotenv
AGENT_PERMISSIONS='{"tools":{"replace_text":"ask","mcp_internal_write":"deny"},"paths":[{"pattern":"private/**","decision":"deny"},{"pattern":"review/**","decision":"ask"}],"commands":[{"pattern":"deploy","decision":"deny"}]}'
```

拒绝优先；批准规则不能取消敏感工具的默认审批。路径规则覆盖后代，列表和搜索不隐式遍历需要审批或拒绝的文件。为防止固定命令、外部工具绕过资源路径策略，含限制性路径规则的环境禁用外部 MCP、本地扩展、外部技能及宿主命令，避免间接绕过。详情见[安全边界](../security.md)。

## 环境变量

| 变量 | 用途 |
|---|---|
| AGENT_PROVIDER / AGENT_MODEL / AGENT_BASE_URL / AGENT_API_KEY | 单模型配置 |
| AGENT_PROFILES_FILE / AGENT_PROFILE / AGENT_SUPPORTS_IMAGES | 模型目录、默认模型、单模型视觉能力 |
| AGENT_REASONING_STYLE / AGENT_REASONING_LEVELS | 单模型推理协议及经过确认的可选档位 |
| AGENT_WORKSPACES_FILE / AGENT_WORKSPACE_ID | 工作区目录及默认工作区 |
| AGENT_WORKSPACE / AGENT_WORKSPACE_MODE | 单工作区模式 |
| AGENT_WORKSPACE_COMMANDS / AGENT_TRUST_WORKSPACE_COMMANDS / AGENT_COMMAND_ISOLATION | 固定命令、信任与隔离 |
| AGENT_DATA_DIR / AGENT_SESSION | 数据目录和 CLI 会话；v1.1 格式 2 需要显式选择新目录，不迁移旧库 |
| AGENT_PERMISSIONS / AGENT_PRESET | 权限与角色预设 |
| AGENT_SKILLS_DIR / AGENT_MCP_CONFIG / AGENT_RULES_FILE | Skills、可信 MCP 与全局规则 |
| AGENT_PROJECT_SKILLS | 默认关闭；设置 1 后，仅发现已配置工作区的 .agents/skills |
| AGENT_MCP_INSTALL_FILE | 可选的可信 MCP 受管安装候选清单 |
| AGENT_MAX_STEPS / AGENT_RUN_TIMEOUT_MS / AGENT_MAX_OUTPUT_TOKENS / AGENT_RUN_MAX_TOKENS | 运行资源上限 |
| AGENT_CONTEXT_CHARS / AGENT_CONTEXT_WINDOW | 本地上下文预算及供应商窗口 |
| AGENT_CACHE_MODE / AGENT_CACHE_KEY / AGENT_TOKEN_PRICES | 缓存和用量统计 |
| AGENT_SUBAGENTS / AGENT_DEFER_TOOLS / AGENT_DEFER_THRESHOLD | 子 Agent、MCP 延迟加载 |
| AGENT_TRUST_LOCAL_EXTENSIONS / AGENT_EXTENSIONS | 受信任本地扩展 |
| AGENT_PORT | Web 端口 |

新轮自动压缩由设置 → 上下文（或 CLI `/auto-compact on|off`）显式保存到数据目录 `context.json`，默认关闭；它不改变冻结的模型及工具权限，不做模型摘要、不产生额外模型请求，也不改原始会话历史。

环境变量示例见根目录 `.env.example`；手动 JSON 格式统一见本指南。未显式指定外部文件时，不需要创建这些 JSON；工作区命令和 MCP 必须由用户审计后启用。

## MCP 与 Skills

默认不配置外部 MCP 时无需创建文件。手动配置时，先创建自己的可信 MCP JSON，例如 `./mcp.local.json`，再设置 `AGENT_MCP_CONFIG`。空集合与 HTTPS 服务最小示例：

```json
{"servers":[]}
```

```json
{"servers":[{"name":"trusted-service","transport":"http","url":"https://example.invalid/mcp"}]}
```

地址仅占位，不应直接启用。stdio 服务需提供实际已安装的可信 `command`，可选字符串数组 `args` 与字符串环境变量映射 `env`；HTTP 服务可选字符串映射 `headers`。服务名称唯一，最多 8 项；HTTP 只接受 HTTPS 或明确本地环回 HTTP。实际认证信息须由管理员在受信任的服务端配置中管理，不要提交到仓库。外部 `AGENT_MCP_CONFIG` 只读；可通过独立可信候选清单 `AGENT_MCP_INSTALL_FILE` 和 Web 明确确认、暂存安装/卸载，重启生效，不从页面输入任意命令或下载软件包。详见 [受管安装](managed-tools.md)。

### MCP 与 Skills 诊断（Web）

在输入框「+ → 工具管理」切换 MCP / Skills。MCP 显示启动时 SDK 真实发现的服务、传输类型和工具 Schema 结构（省略默认值、示例、URL 和扩展字段；最多 12,000 字符）。「测试连接」由用户显式触发，仅使用启动时可信配置新建短连接，执行实际握手及有界的完整工具发现；不执行工具、不更改策略、不重用运行会话连接。stdio 测试会启动已配置命令；配置文件变化时拒绝测试，需重启重新确认。错误只给出有限状态，避免泄露认证头、连接 URL、命令与远端原始异常。合法可信外部配置中的单个节点连接、握手、发现或分页失败时，仅隔离该节点；其他健康工具、设置和新普通会话继续可用。页面如实显示启动不可用、未注册工具和有限失败类别；即使显式连接测试后来成功，也只报告测试结果，不会热启用。修正配置/服务后需明确重启；旧会话的冻结工具或不可用集合变化时仅允许读取，不复用旧审批、未知副作用或自动降级恢复。原有未完成任务全局禁止修改运行配置的保护不变；旧 scope 的只读未结束 Run 可能仍阻止保存设置，需恢复原可信配置并安全处理未完成任务。配置文件本身无法读取、解析或存在重复服务名称时仍拒绝启动（不是合法节点连接故障）；Web 不直接修改外部 MCP 配置；受管安装仅使用上述可信候选、确认后暂存并重启生效，不是插件市场。

Skills 列表展示实际受信目录扫描时的元数据校验结果；无效项不注册。正文预览复用有界 UTF-8、安全路径读取器，只提供文本、不执行内容。当前配置必须拥有读取权限；过期、越界、链接及过大文件拒绝读取。校验结果为启动快照，不代替每次读取的文件安全检查。

## Agent 预设

新建会话时在输入区「新会话配置」选择 General / Coding / Research / Planning；
「设置 → Agent 预设」可配置附加提示词、首选模型、Skills 名单、工具名单、步骤/输出/运行 Token/超时上限。
不选限制表示继承，选择限制且名单留空表示禁用；工具名为实际注册 ID（可从工具管理查看）。
普通对话模式仍沿用既有只聊天/联网规则，预设提示词用于 Agent 模式。
首选模型需已配置并可用，模型的显式选择可覆盖首选值。CLI 通过服务端可信的 `AGENT_PRESET` 选择，`--profile` 仍优先。

启动环境的 `AGENT_PRESET` 是内置权限上限：Research 仅可选择 Research/Planning，Planning 仅自身。
各预设的自定义名单是独立、显式选择的限制，不替代全局 policy、路径限制、工作区模式或人工审批。
所有预算只会收紧运行环境上限（Token 为供应商报告用量，不保证计费上限）。
配置持久化到数据目录 `presets.json`，不写入密钥；修改预设后旧会话绑定不匹配则仅可读。
模型分支继承原预设，不重放审批或工具。服务启动时按工作区最多检查四种预设的真实工具指纹，
Hono 启动仅对每个实际需要的可信 MCP 节点探测一次，最多 8 节点并行；每节点连接/握手/全部工具页共用 5 秒期限、最多 8 页、64 个工具，关闭有独立约 1.2 秒上限。目录只缓存已关闭探测的元数据，不把探测连接交给会话；执行时仅为启动健康节点打开独立连接，重新核对实际目录及冻结 scope，发现差异则拒绝执行。设置重建不自动重试启动失败节点；显式名单无 MCP 工具则不打开 MCP。stdio 使用 AI SDK 公共传输接口管理本次自有直接子进程，POSIX 仅在其还存活时终止本次新建的进程组，先 SIGTERM、逾时强制终止并确认直接子进程退出；不是系统沙箱，无法保证已脱离进程组或先于父进程脱离的后代被清理，Windows 后代清理未验证。HTTP 关闭由 SDK 同一可信地址 DELETE、请求超时取消，不宣称远端服务一定已释放会话。

## Provider 能力诊断

在「设置 → 模型供应商」已保存且未修改的模型卡片中点击「能力诊断」，明确确认后才请求模型。
默认选择基础连接、Streaming、Tool Calling；可选 Reasoning、Vision、Structured Output、原生搜索，Usage 从实际请求采集。
诊断可能计费，最多七次模型请求，不自动重试（供应商原生搜索可能另收费）；超时取现有运行预算与每项 15 秒／总 60 秒上限较小值，输出每项最多 512 Token，并在已报告的 Token 预算耗尽、供应商用量缺失或不完整、认证／余额／配额／限流失败时停止其余探针。未报告的用量按未知显示，不能按零继续；OpenAI Chat、兼容 Chat 与 Google 的 SDK 可能将缺失一侧填零，诊断与 Run 共用归一化时核对 SDK 的公开原始 usage 字段；Google 合法省略的零值只有在供应商总数与已知计数相符时才采信，不保留原始内容或误判真实零值。即使输入、输出分项均已知，若总数缺失或与实际协议计数矛盾，累计 Run 预算仍将总量视为未知，禁止工具继续、自动续接和人工恢复后的新模型请求。单次请求实际输入与输出仍由供应商报告，并非计费上限保证。
仅发送固定合成测试内容，工具调用只核实结构、无执行器，视觉测试仅验证一次随机纯色 PNG 辨识。
明示用户声明、协议候选及本次验证结果；没有实际证据或请求出错不等于能力不支持，缺失的 Usage 不按 0 计算。
原生搜索遵守现有全局开关、启动预设工具名单与权限；百炼兼容参数只用于既有协议候选，文本链接或模型名不算验证通过。
结果仅供参考，不自动修改能力声明，不保存聊天、密钥或模型原始响应。关闭诊断不能保证撤回已经发出的供应商请求或费用。

### 按需工具发现

沿用官方 SDK toolSearch/deferLoading，默认候选阈值8；`AGENT_DEFER_TOOLS=off` 可关闭。若 policy 拒绝 `search_tools` 而实际候选达到阈值，延迟候选可能不可见，关闭按需发现可恢复原许可范围（不会绕过 deny 或审批）。[真实工具目录试验及限制](../research/runtime-refinement-f.md)。
