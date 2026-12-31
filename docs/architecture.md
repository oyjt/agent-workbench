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

手动上下文投影保留完整用户/助手文字、工具调用及审批，原始历史不变；仅归档已完成的大型普通工具结果，并与校验快照、事件原子提交；不自动摘要；活跃 Agent 仅在当前实际允许归档读取时使用有界的已验证工具结果引用投影，不改原始 Checkpoint。无归档读取权限或普通对话/续写时回退完整历史；图像预算是本地估算，实际用量按 Provider 报告，不能将已知预算视为严格账单承诺。

## 内置工具与产品能力

- 联网：原生 provider tool 由官方 SDK 构造；百炼兼容 Chat 使用已核实的 Provider Options，不配置独立搜索服务；`web-fetch.ts` 在每次连接前固定经检查的公网 DNS 地址。运行搜索模式、实际来源保存在现有 Run 事件中。Policy 不因 Web 选项放宽。
- Skills：`skills/package.ts` 验证 YAML/安全包、只读资源和完整摘要；`skills/sources.ts` 管理有界固定远端目录，复用 `ManagedInstallations` 的预览确认、冻结版本及待重启生命周期。显式引用由服务器核验 name + digest 并冻结正文，自动使用走已有 SDK 工具；不执行第三方脚本。
- 文档：`agent/attachments.ts` 统一入口，PDF/OOXML 解析 Worker 限时、限内存。只保存提取文本及附件元数据。
- 产物：`storage/artifacts.ts` 与 `tools/artifacts.ts` 使用同一 SQLite、Run 权限审批、会话隔离和版本检查；文本及经独立验证的真实 PDF/DOCX/XLSX 二进制 BLOB 存于同一表。HTML/SVG 只在无权限 iframe 中显示白名单静态内容；独立 CSS/JS 只提供源码下载。
- 记忆：`storage/memory.ts` 使用 scope 限定的 FTS5 用户记忆，显式人工保存和删除；Agent 只负责查询。会话活动只读聚合既有 Run/Job/Approval 与未知副作用，不新建调度器。
- 工具耗时：`agent/tool-timing.ts` 在真实本地 execute 周围测量，未知与取消独立显示；模型 Token/cache/cost 沿用原 metrics。浏览器通过已有 MCP 接入。

## 明确不实现

分布式执行器、通用 DAG/Pregel、完整插件市场、任意生成 HTML/JS 的执行、远程多租户、盲目外部重试、普适文件自动回退，以及未验证的 OS 沙箱能力。现有文件 Diff/前后哈希不是完整不可变原字节存档，不能用 Git HEAD 覆盖用户未提交变化；[文件回退评估](research/runtime-refinement-g.md)。未来若出现明确的长时间跨进程业务编排场景，再独立评估 Workflow。

## Provider 诊断、页内队列与生成

- **Provider 诊断**：`apps/server/src/model-diagnostics.ts` 以官方 SDK 固定单步请求核实连接、流、工具、思考、视觉、结构化及原生搜索协议，已保存模型 ID 与版本校验并在执行目录锁内运行。Usage 来自真实报告，未知不按模型名推断；不启用工具执行器，不读取用户会话，不存储模型密钥或响应。
- **队列**：Web Composer 保持页内有界待发送草稿，HTTP 接受时的 Run ID 与权威状态证明正常完成；自动发送携带完成 Run ID，`AppStore.start` 在同一 SQLite 事务复核最新已完成实例、审批、任务和副作用。不会将队列写到在途模型或工具链，停止/异常/审批恢复不自动领取。
- **文档生成**：新结构化工具 `artifact_generate_document` 复用同一审批与 effect guard，固定 PDFKit/fontkit、docx、write-excel-file 适配器在有界 Worker 内生成（不是 OS sandbox），复用独立 PDF/OOXML 解析器检查格式与提取内容，校验失败不写。仅管理员配置可信字体路径，模型无文件路径/脚本/网络入口。SQLite 动态类型存 BLOB，不改旧历史或迁移。正文 API、模型和事件只持有元数据，按会话下载原字节与正确 MIME。
- **Agent Eval**：本地 SDK mock、真实 loopback HTTP、SQLite 和独立子进程故障场景用于确定性回归；另设用户主动选择且约束不放宽的真实评测入口，不自动发送付费请求。

## 工作区、记忆及版本

- **工作区与 Composer**：Web 文件面板与 @ 搜索共享现有 Workspace 注册工具和路径权限；仅允许已冻结且可直接读取的工作区普通 UTF-8 文件。服务器在消息入口读取真实字节、核对 SHA-256 和冻结 scope，引用受原附件数量及大小限制。/ 快捷指令只打开已有本地 UI 操作，不能执行任意 Shell 或自动发送。
- **记忆建议**：本地确定性规则只筛选当前会话真实完成 Run 引入的可见用户消息；Run.started 保存索引和哈希（不保存新的正文副本）。用户确认时重新检查来源与 scope 并在 SQLite 事务写入记忆及来源关联，不自动保存、不调用模型、不回填旧事件。
- **受管工具**：服务/CLI 启动时读取经确认的本地清单，启动快照传给现有执行目录，设置重建或懒环境不热加载暂存条目。实际启动失败一次性回退原有外部配置；既有会话安全指纹在工具内容变化后保持只读。详情见 [受管安装](guides/managed-tools.md)。
- **会话关系与任务**：只读有限关系投影复用真实父子 ID 与原始消息索引，导航仍走原守卫。全局状态轮询只返回最多 100 项任务状态/时间/计数，不读取正文、不新建调度器；首次读取、断线、后台任务中断落库不触发重复通知，真正审批仍由原会话状态决定。
- **产物版本**：文本 CAS 更新在同一 SQLite 事务添加旧版本快照，最多 64 个真实版本；当前正文与历史版本不互相覆盖。消息引用精确版本，历史重发只使用已保存文本，不读取其他会话或最新版本；Agent 修改必须经过原审批及 effect guard。二进制仅当前原字节下载。

## 任务验收

`update_plan` 继续经 SDK 和 Policy 执行；结构化验收条件追加到 Run 专属 `run_verification`，只有 Core 验证器写入实际结果。Plan 模型声明与验证事实分离；失败返回现有 ToolLoopAgent，停止时有界复查并通过现有 Run 暂停门槛阻止未验收的自动队列。详见 [P0-A 实施说明](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v11-a-verification.md)。

## 安全恢复

复用 `AppStore.claim/pause` 的所有权、审批和副作用账本。`agent/recovery.ts` 将 SDK 的可验证错误映射为结构化恢复观察事件，不保存供应商原始错误与凭据。仅首次且无任何外部操作/审批/子任务/原生供应商工具的 Run 在实际已知临时 HTTP 429 明确拒绝（明确临时码或可信短 Retry-After，未知裸429不自动重试）时，可在同一次官方 SDK 模型调用内部领取一次有限重试；已打开流、服务端错误、未知结果或恢复中的 Run 不自动重试。记录实际被拒请求为用量未知，不虚构 0 Token。SSOT 仍是原 Run；公开 Provider fetch 响应头上限与 SDK 的首有效输出、流式静默、本地工具超时独立于唯一累计 Run deadline，固定原因随原状态持久化。硬配额、认证和服务失败触发保守暂停；不重放不确定效果。详见 [阶段 D](research/runtime-refinement-d.md)。

## Git 审查

`workspace/git.ts` 仅固定 Git 只读命令和本地真实文本 Diff，受原有 Workspace 路径、工具权限、Git 元数据及输出限制；不提供任意 Shell/argv 或工作树写入。`storage/git.ts` 按 Run 写入首次基线及结束观测，归因仅由已完成原生文件工具与前后指纹证明，不能推断命令、MCP 或其他外部操作作者。CLI 和 Web 由同一 streamChat 生命周期捕获，恢复不覆盖原始基线。详见 [P0-C](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v11-c-git.md)。

### 项目测试

`workspace/project-tests.ts` 仅发现实际项目脚本名和登记命令对应关系，并解析真实进程的有界结果；执行沿用 Workspace 固定 argv、Policy、SDK 审批和原有副作用账本。 `storage/project-tests.ts` 按 Run 只读投影原审批、effect、耗时数据；A 验收仅读取该 Run 的真实执行结果并拒绝已知失效证据。利用 C 的有限 Git 快照指纹关联结果，不声称验证了所有源码或外部操作。详见 [P0-D](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v11-d-tests.md)。

### 命令隔离

`workspace/isolation.ts` 明确关键 namespace、禁用嵌套 userns、核对可信二进制与项目绑定边界；`workspace/isolation-probe.ts` 使用真实临时合成文件、环境与 namespace 自检，失败即拒绝。项目命令仍沿用原固定 argv、批准、效果账本与全局进程内槽位；普通宿主进程组超时不证明完整逃逸防护。平台实测结果及不支持项见 [P0-F 隔离能力矩阵](research/v11-f-isolation.md)。

## SQLite 真实范围历史读取

复用原可见历史投影，以 `(session, view, ordinal)` 作为实际 SQLite 范围键；committed 和 active 展示视图独立，原 ModelMessage 仍为权威。权威写事务中维护索引，原生敏感写入参数不进入索引，大型工具结果单独按内容绑定引用读取；推理/来源事件按真实序号与当前 Run 范围局部更新，不能证明边界只在写事务严格重算。UI 页面最多读取 50 个索引范围项，搜索、附件、定位、滚动及版本关联保持旧语义，不在 GET 中完整解码权威历史。精确前缀证明成立才增量尾部写入，不确定只在原权威写事务完整重投影；内部摘要不公开、不是授权或外部篡改防护。实际性能、写入与空间代价、格式 2 旧库拒绝详见 [E 历史性能](research/v11-e-history.md)。


## 可靠收尾

`agent/chat.ts` 继续使用官方 ToolLoopAgent 的消息链、流及 hooks：SDK stop 之后沿用验收与交付检查，校验完整消息链、未完成执行与当前 attempt；授权 Git 审查在原 Run 仍持有所有权时由只读服务有界保存，失败如实 unavailable。`AppStore` 的原事务检查未决审批、执行中/不明的 effect 与当前 attempt 的在途工具，完成事务释放所有权后才发 SDK 消息 finish 通知。通知失败不反转权威终态。`run:start`、`run:step` 的等待受原累计 deadline，使用可清理且在执行期间保持进程活跃的计时器，避免一次性 CLI 无句柄时提前退出，`run:end` 仅为终态后可选通知、协作截止时间 1 秒，不属于任务证据、不得作为执行/交付门槛。任意受信任宿主 JS 不能通过 Promise 超时保证强制终止。前端对会话选择和实际返回快照做顺序核实，保留原 SSE、持久化历史重新读取及待发队列 CAS。无新运行引擎、数据库格式或 Provider。


长度续接只接受真实 SDK length 且通过当前消息链/权限/累计预算检查，至多两次；Anthropic 明确 context window 耗尽虽归一成 length 也不自动续接。[阶段 B](research/runtime-refinement-b.md)。请求投影仅已验证完成的普通大工具结果，16KiB至1,000,000B，最多32候选、每会话64MiB逻辑归档，无隐式删除；read_context 限10KiB UTF-8及200字符字面 query；整条原始历史仍权威，详见[阶段 C](research/runtime-refinement-c.md)。真实响应头/首有效输出/流式静默/工具默认30/60/60/60秒，与唯一累计Run deadline分开，心跳不代表进展。[阶段 D](research/runtime-refinement-d.md)。

页内队列须真实 SSE finish + 权威完成和事务CAS；缺结束帧或异常先重读，不自动领取。
