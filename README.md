# Agent Workbench

本地优先的多模型通用 Agent 工作台。基于 Vercel AI SDK 7、TypeScript、Node.js、SQLite，统一 CLI 与 Web 的模型调用、工具执行、持久化和人工审批。

> 当前开发版本 v1.0.0（P0 + P1；未发布 Release）。面向受信任的本地工作环境，不默认开放公网。

## 快速开始

Node.js 功能最低版本 22.18.0，开发版本见 `.nvmrc`；部署使用已修复安全漏洞的 LTS 补丁版。使用 pnpm 11.25.0。

```bash
pnpm install --frozen-lockfile
pnpm web
# 浏览器访问 http://127.0.0.1:3210
```

左下角「设置」配置模型与工作区，无模型时也可打开设置。模型支持 OpenAI Chat、OpenAI Responses、Anthropic、Google 和 OpenAI Compatible；服务端自动读取 `.env`，API Key 只以环境变量名引用，不返回浏览器，也不写入模型目录。单次模型输出默认 32768 Tokens；可在模型设置覆盖，或选择 SDK / 供应商默认。原有累计运行预算独立生效。

```bash
cp .env.example .env
# 填写实际模型或在 Web 中保存配置
pnpm chat
pnpm chat --profile local --workspace project
pnpm chat --session <会话ID> --resume
pnpm chat --help
```

## 功能

- **对话界面**：统一单侧栏与按需详情、shadcn/ui Radix 表单及表格、设置键盘标签导航、独立配色和明暗模式、流式 Markdown、回复下方复制、Markdown 下载与更多菜单（重试及创建独立聊天分支，用户气泡底部无操作栏）、代码复制下载、真实复制结果反馈、KaTeX 公式、Mermaid、中文排版、安全图片策略。
- **真实文件变更**：内置创建/修改工具审批前显示 SHA 绑定的拟议 Diff，实际写入核实后才显示已验证变更；过期批准失效，非原生 Shell/MCP 操作不伪造差异。
- **会话产物**：Agent 经审批创建的文本与真实 PDF/DOCX/XLSX 产物；文本按类型预览、编辑及下载，二进制经验证后下载，均基于会话隔离与版本保护。[使用指南](docs/guides/artifacts.md)
- **会话管理**：标题及正文搜索（Cmd/Ctrl+K）、日期分组、置顶、重命名、归档、删除、纯文本导入导出、独立消息分支与重新生成。历史操作不自动重放。
- **模型与项目**：多 Provider 配置、多个明确选定的工作区、动态生效的本地设置；支持 UTF-8/CSV、PDF、DOCX、XLSX 文本提取和模型明确支持的图片（选择、拖放或粘贴）。
- **Agent**：官方 ToolLoopAgent、Skills、MCP、动态计划、结构化人工提问、受限子 Agent 与后台固定命令、执行详情及 Token 用量。
- **联网**：模型供应商原生搜索、安全网页读取、实际来源及服务端权限。[指南](docs/guides/web-tools.md)
- **记忆与任务**：用户显式管理同配置 FTS5 记忆，跨会话任务中心，模型与实际本地工具耗时。
- **执行观测与长会话**：真实 Run 时间线、Token 与上下文三个标签；Composer 环表示单次请求本地估算（与供应商计量分离）。Web 初始 50 条可视历史，游标前翻、按需大工具结果、搜索旧消息定位；完整 Agent 历史不受影响。
- **可靠性**：SQLite 权威历史、Run 检查点、幂等调用账本、审批后继续或人工核实，模型资源预算与并发上限。
- **安全**：默认普通聊天或只读文件工具；写入及外部工具审批，资源级路径和命令权限，Linux 可选 Bubblewrap；隔离自检失败不回退宿主执行。

真实模型能力取决于所选 Provider、模型与服务商，附件图片需在对应模型配置中显式启用。外部副作用不保证 exactly-once，可信宿主命令不是 OS 沙箱。

## 工程结构

```text
apps/
  cli/        # 终端交互入口
  server/     # Hono API、SSE、执行配置管理
  web/        # React、Tailwind CSS、shadcn/ui、Streamdown
packages/
  core/       # Agent、Provider、Tools、MCP、权限、SQLite
  protocol/   # 公共 DTO、Schema、主题
tests/        # 核心测试、本地服务集成、真实浏览器
benchmarks/   # 可复现缓存实验
docs/         # 架构、配置、开发、安全与研究
```

单一 pnpm workspace 与锁文件。Web 仅依赖公开协议，服务端与 CLI 共用 Core，不自研模型循环、不引入无用 Workflow 引擎。

## 开发

```bash
pnpm format:check
pnpm check
pnpm exec playwright install chromium
pnpm test:e2e
pnpm benchmark    # 可选；缓存策略变更时运行
```

生产式本地启动：先运行 `pnpm build`，再运行 `pnpm start`（无需重复构建）。

测试使用本地 Mock HTTP、临时项目与真实 SQLite，不要求模型密钥或付费调用。新数据默认存放于 `.workbench/v8`；不自动迁移、预备份、清空或更改默认目录；若显式旧目录格式不兼容，请用户选择新的 AGENT_DATA_DIR，旧文件保持原样。

## 文档

- [文档索引](docs/README.md)
- [项目架构](docs/architecture.md) · [设计规范](DESIGN.md)
- [配置指南](docs/guides/configuration.md) · [使用指南](docs/guides/usage.md)
- [安全边界](docs/security.md) · [开发测试](docs/development/README.md)
- [扩展开发](docs/development/extensions.md) · [Node.js 兼容性](docs/runtime/node-compatibility.md)
- [Web 产品对标](docs/research/web-product-comparison.md) · [开发约定](AGENTS.md)

### Web 对话体验

新会话 Composer 的模型选择器按 Provider 分组，支持名称搜索与实际配置的图片、推理及上下文能力说明。新会话选择模型；既有会话标题下点击模型，确认后创建独立兼容分支，原会话配置与运行账本保持冻结。Composer 可切换普通对话（不提供本地 Agent 工具，仅允许受策略约束的联网读取）和 Agent 模式（两种模式带对应图标）；仅已声明推理能力的模型支持调整思考档位。推理卡片展示 Provider 实际发送的文本与流式耗时，签名及供应商内部元数据不会下发。最近一轮可在独立分支的回答版本之间切换；仅实际 SDK 长度截断才在同一 Run 安全自动续接，最多两次；不重放已完成副作用，第三次或预算不足则暂停并展示实际原因。明确的 Agent 交付任务不会把模型承诺当作完成；仅检查到实际交付证据且 Run 已完成才呈现「已交付」。同一 Run 至多一次安全补救，工具、审批与累计预算仍保持原边界。详见 [Web 对话指南](docs/guides/chat-experience.md)。

### 联网搜索与网页读取

在 Web 设置明确启用模型原生搜索，输入框切换自动、开启、关闭。Auto/On 允许安全内置公开网页读取与获授权的原生检索；不支持原生搜索的模型不会自动切换第三方服务。实际来源持久化，支持刷新恢复。详见 [联网工具使用指南](docs/guides/web-tools.md) 与 [能力审计](docs/research/builtin-capability-audit.md)。

### 文档、产物与任务中心

- [工作区文件浏览与引用](docs/guides/workspace-browser.md)：按需浏览已配置工作区，显式引用并在发送时核对文件版本。

- [文档读取](docs/guides/document-reader.md)：PDF、DOCX、XLSX 真实文本提取与 CSV，服务端限额，历史保留提取文字。
- [会话产物](docs/guides/artifacts.md)：经审批生成、静态隔离预览、安全文本编辑、真实二进制文件下载。
- [浏览器操作](docs/guides/browser.md)：显式配置官方 Playwright MCP，不额外安装默认浏览器工具或绕过审批。
- [记忆、任务与观测](docs/agent-memory-task-center.md)：用户显式保存/删除的同配置 SQLite FTS5 记忆，跨会话任务入口，真实工具耗时与已有模型指标。

不引入 mini-workflow、RAG、Deep Research 或 Agent Teams；真实搜索 SLA、模型费用与 provider 原生工具耗时以实际返回为准。

MIT License。

## v0.9.0 验收

详见 [P0 验收报告](docs/research/v09-p0-acceptance.md) 与 [长会话实测](docs/research/history-performance-v09.md)。官方 SDK、运行权限、数据库原始历史及现有单会话导入导出保持。P1 详见 [实施与验收报告](docs/research/v09-p1-acceptance.md)；未发布 Release。

### P1 工作台增强

- 工具管理：MCP 的真实连接诊断、有限 Schema 结构展示；Skills 元数据校验与安全文本预览，不执行技能、不安装插件。
- 产物：Markdown、JSON、CSV、代码安全预览及原文切换，保持原有审批、版本检查及下载字节；此为当时版本，v1.0 增加非执行 HTML/SVG 隔离静态预览。
- 会话搜索：服务端单次真实文本摘要和高亮，打开结果即定位对应历史页；不检索隐藏的工具参数、附件、推理及未提交内容。200 条结果上限。
- 记忆：用户确认后新增或编辑，记录实际来源、冻结配置作用域和版本，使用既有 FTS5 及事务，防止过期覆盖。
- 任务中心：真实运行/后台命令筛选，直接定位原有审批卡；不新增调度器或自动执行。

### Agent 预设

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
非默认组合初始化后立即关闭，执行时再打开；显式名单无 MCP 工具则不打开 MCP。


### Agent Evaluation

`pnpm eval` 运行无付费的确定性 SDK/真实本地协议和故障恢复评测，输出逐场景真实执行指标。真实模型评测需用户明确同意可能计费并选择已保存模型配置：`pnpm eval:live --confirm-paid --profile <ID>`，真实付费请求默认不进入 CI。现有策略及更低预算仍生效，禁止的场景标为未运行。仅发送合成测试材料，不访问用户真实工作区；额外原生搜索需显式 `--native-search` 且已有授权。见 [评测基线与范围](docs/research/agent-evaluation-v10.md)。

### Provider 能力诊断

在「设置 → 模型供应商」已保存且未修改的模型卡片中点击「能力诊断」，明确确认后才请求模型。
默认选择基础连接、Streaming、Tool Calling；可选 Reasoning、Vision、Structured Output、原生搜索，Usage 从实际请求采集。
诊断可能计费，最多七次模型请求，不自动重试（供应商原生搜索可能另收费）；超时取现有运行预算与每项 15 秒／总 60 秒上限较小值，输出每项最多 512 Token，并在已报告的运行 Token 预算耗尽后停止。
仅发送固定合成测试内容，工具调用只核实结构、无执行器，视觉测试仅验证一次随机纯色 PNG 辨识。
明示用户声明、协议候选及本次验证结果；没有实际证据或请求出错不等于能力不支持，缺失的 Usage 不按 0 计算。
原生搜索遵守现有全局开关、启动预设工具名单与权限；百炼兼容参数只用于既有协议候选，文本链接或模型名不算验证通过。
结果仅供参考，不自动修改能力声明，不保存聊天、密钥或模型原始响应。关闭诊断不能保证撤回已经发出的供应商请求或费用。

### 手动上下文压缩（v1.0）
在运行详情的「上下文」中确认压缩，或 CLI 输入 `/compact`。不自动摘要；手动压缩仅在无未完成任务且归档读取允许时，将已完成的大型工具输出归档，保留用户与助手文本、工具调用、审批、副作用账本及原始 Run。活跃 Agent 仅在实际允许 read_context 时，以已验证完整归档的引用替代较大工具结果的模型请求投影（不改原历史）；普通聊天或归档不可用时使用完整历史；压缩结果为本地估算，无法安全缩减则不替换原投影。

### 执行中待发送消息
运行期间可在同一个输入框编写后续消息，原圆形主按钮切换为「发送补充消息」，将文本或附件草稿保存到待发送队列（含原发送配置及附件），支持编辑、取消。不再有独立「加入队列」按钮；出现补充草稿时，在输入框下的状态行保留当前任务所允许的停止、恢复或放弃操作。窄屏工具按钮采用图标和可访问名称，完整选择项仍在菜单内；只有本页发起且权威 Run 确认正常完成时才自动顺序发送。等待审批、暂停、停止、异常恢复、后台未完成和副作用不明确时暂停自动发送。停止后可继续编写补充指令，但仅保存人工待发消息，需先恢复或确认放弃原任务再明确手动发出。待审批、结果不确定或只读会话不得提交新任务；必须放弃的异常状态不提供恢复动作。队列最多 6 条，保存在当前页面内存，刷新不会自动重发；传输不确定消息需核实执行记录并确认后才可手动重发。


### 安全产物预览与真实文档
HTML/SVG 在「文件与产物」面板仅展示白名单静态结构，内嵌安全 CSS 可生效；预览使用不授予权限的 Sandbox iframe 和严格 CSP，源码/全屏/原始下载可切换。任意 JavaScript 无法证明 self-navigation/网络完全隔离，因此仅源码和下载；独立 CSS 亦仅源码与下载。

开启 `AGENT_SKILLS_DIR=./skills` 可加载 `document-generation` Skill；请求 Agent 生成 PDF、DOCX、XLSX 时使用 `artifact_generate_document`，经现有审批、固定格式生成器与独立解析校验保存真实 SQLite BLOB。正文 API 与模型只接收元数据，二进制下载用真实 MIME、附件与 nosniff。PDF 默认仅 ASCII；中文 PDF 需管理员显式配置相应字体，详见 [会话产物](docs/guides/artifacts.md)。不支持 PPTX、任意脚本或 Office 宏/公式。

## v1.0.0 P0 验收

查看 [完整验收报告](docs/research/v10-p0-acceptance.md)：A–G 逐阶段实施、真实浏览器与文件证据、评测及性能对比、安全边界与剩余风险。保留 Final v1.0 UI、原 Agent Runtime、SQLite、官方 AI SDK 与权限账本，不新增工作流引擎、数据库迁移/备份、账户系统或在线 IDE。P0 已验收；P1 在不改变原执行协议与权限边界的前提下增量实现。详见 [v1.0.0 P1 验收报告](docs/research/v10-p1-acceptance.md)。

### 工作区文件与 Composer（v1.0 P1）

文件面板只浏览已配置且具备直接读取权限的工作区；输入 @ 选择文件，发送前核对真实版本。输入 / 可打开新会话、文件、任务、压缩确认、设置、记忆与工具等七个本地动作，不执行命令或自动发送。详见 [文件浏览与快捷指令](docs/guides/workspace-browser.md)。

### 记忆建议（v1.0 P1）

跨会话记忆新增本地规则建议，主动查找、查看真实用户来源、编辑后明确确认保存；不发送额外模型请求、不自动写入。详见 [记忆建议与确认保存](docs/agent-memory-task-center.md#记忆建议与确认保存)。


### 受管 MCP / Skills 安装（v1.0 P1）

在现有「工具管理」中，从管理员本地可信 MCP 清单选择服务，或导入单个 SKILL.md。预览、版本确认后仅暂存清单，明确重启校验后才激活；原有外部配置只读，不下载、不执行安装脚本、不自动启动候选。详见 [受管安装安全边界](docs/guides/managed-tools.md)。

### 会话分支历史
从会话顶部的分支图标或会话菜单「分支历史」查看真实父子关系，并打开独立会话。展示已归档、只读和可核实模型配置；已经删除的父节点标为缺失，不推测历史。最多显示 100 个会话，优先保留所选会话及祖先路径。打开分支不会重新执行工具、复制审批、修改原 Run 或扩大权限。

### 全局任务状态与提醒
仅有实际运行、待审批、需核实或状态读取失败时显示侧栏「任务中心」，闲置时可随时从 Composer + 菜单或 /tasks 主动查看。页面内提醒只通知新观察到的实际状态变化；当前可见会话同一真实 Run 的普通完成不重复提醒，跨会话、隐藏标签、后台 Job、审批及异常仍按真实状态提醒，首次加载不会重放历史；浏览器提醒须点击启用并授权，拒绝或不支持时仍有页面内提醒。仅当前页面打开时轮询，后台标签可能被浏览器节流；关闭或刷新不会保证送达或重放，刷新后需重新启用浏览器提醒。通知只显示通用状态，不含会话标题、正文、命令或工作区。最多采样 100 项，超限显示下界；不自动批准、继续或启动任务。

### 产物历史版本（v1.0 P1）

文本产物的成功更新在同一 SQLite CAS 事务保存上一版，最多保留 64 个真实版本；可查看、精确下载及主动引用选定版本继续修改，仍需原有审批，不自动恢复覆盖或重放。二进制产物维持不可文本编辑。详见 [产物版本历史](docs/guides/artifacts.md#产物版本历史与基于指定版本修改)。

## v1.1.0 增量实施

[实施前审查](docs/research/v11-preflight-review.md) · [P0-A 任务验收](docs/research/v11-a-verification.md)。Agent 通过原任务计划声明客观条件，使用真实工作区、已登记命令实际结果及产物版本验证，不自行填报通过；有条件但未全部通过的运行会暂停，等待恢复或放弃。普通对话不要求验收，不自动扩大工具权限。

[P0-B 安全恢复](docs/research/v11-b-recovery.md)：结构化失败诊断；仅明确临时限流且不存在任何既有副作用/审批的首个模型请求允许一次有界重试；硬配额、认证失败、超时或已打开流均不自动重试。连接/响应头、首个有效输出、流式静默、工具与累计 Run deadline 独立提示。详见 [阶段 D](docs/research/runtime-refinement-d.md)。未知外部效果保留人工核实，不重放。

v1.1 P0-C：文件面板可审查实际 Git 暂存/工作区变更、历史快照和原生工具归因；Git 只读，未知来源不冒充 Agent 实际修改。详见 [Git 集成](docs/research/v11-c-git.md)。

v1.1 P0-D：项目测试发现仅读取真实 package.json；执行仍必须使用用户已登记的固定命令并审批。实际退出码、耗时、输出、诊断和有限 Git 观测留在 Run，进入运行详情查看。详见 [项目测试自动化](docs/research/v11-d-tests.md)。

### SQLite 历史范围读取（v1.1 P0-E）
首屏及翻页由 SQLite 的会话、展示视图和顺序复合键直接读取最多 50 条；大工具输出只在明确查看时读取，搜索定位和附件仍保持原有真实消息语义。原始 ModelMessage、运行检查点、审批和副作用账本不改，展示索引仅在权威写事务中维护。此版本数据库格式为 2，不迁移或清空旧数据库：原 v1 目录仍原样保留；如需运行新版本，请明确选择新的 `AGENT_DATA_DIR`（例如 `AGENT_DATA_DIR=.workbench/v11 pnpm start`）。详见 [SQLite 历史优化与实测报告](docs/research/v11-e-history.md)。

v1.1 P0-F：Linux Bubblewrap 使用上游 0.12.0+ 的可信系统二进制与真实合成边界自检，失败不回退。当前云环境未能成功启动隔离；macOS 仅完成有限实际诊断，Windows 未测试，两者生产隔离均不支持。详见 [平台能力矩阵](docs/research/v11-f-isolation.md)。 加固阶段新增严格 Linux 验收 `pnpm isolation:verify`，未验证必需边界即失败；普通回归的拒绝执行成功不代表正向隔离通过。详见 [严格正向验收及限制](docs/research/v11-hardening-isolation.md)。

### v1.1.0 P0 验收

[完整验收报告](docs/research/v11-acceptance.md) 汇总 A–G 的实际源码、真实测试、四规模 SQLite/Chromium 性能实测及操作系统能力边界。本版本新增可靠任务验收、安全恢复、只读 Git 审查、受控项目测试及 SQLite 真实范围分页；未增加独立真实模型评测、第二 Agent Loop 或旧数据迁移。未发布 Release。


### v1.1 后续加固

- [实施计划与 exact main 基线](docs/research/v11-hardening-plan.md)；[完整后续验收](docs/research/v11-hardening-acceptance.md)。
- [Linux 正向验证](docs/research/v11-hardening-isolation.md)：首次在官方临时 Ubuntu22.04 runner 真实验证启动、文件/环境/namespace、合成宿主环回拒绝、后台/超时/取消进程树及 fail-closed。正常部署必须由自身可信 Bubblewrap 0.12+ 与实际自检决定；不降级宿主。公网上网边界未直接实测，CPU/内存/PID 硬配额未实现；macOS/Windows 生产支持未扩展。本机真实验收用 `pnpm isolation:verify`，普通失败关闭通过不等于严格正向验证通过。
- [SQLite 写侧](docs/research/v11-hardening-history.md)：保留 schema 2、完整原始历史、原 Run 所有权及审批/副作用。前缀有精确证明才 SQL 复制已有投影及增量尾部；否则只在权威写事务完整重投影。真实 10k 写入 start 748.06→443.17ms、checkpoint 411.55→230.61ms、complete 570.84→268.84ms；实际浏览器个别时延及空间代价详见报告，读 API 不新增原始历史解码。
- [公网 HTML 安全](docs/research/v11-hardening-web-fetch.md)：保留 DNS/SSRF/响应/权限边界；严格受限 Worker 实际取消超时，定向修复 DOM 子依赖，当前已知 audit 告警 6→0。Worker 非 OS 沙箱，不承诺总 RSS 配额；定向覆盖需后续版本兼容复验。

未改变 Final UI、AI SDK 7、Node 最低版本和原生产入口；不迁移数据库，不使用真实付费模型验收。


### 精简维护策略

常规 CI 仅使用 Node 22.18.0、24.x、26.x，其中最低版本验证原生 TypeScript 和现行依赖兼容，24.x 单独运行真实浏览器与本地确定性 Eval。开发版本及安全部署要求不变；Linux 严格正向测试仍独立保留，缓存/历史性能基准按需运行。新项目不兼容废弃搜索配置，不提供历史数据库迁移；当前 schema2、原始历史、真实审批、副作用账本、统一 shadcn/ui 及核心功能保持。

仅为核心及明确风险编写必要测试，已有覆盖不重复增加测试文件或 UI 样式微断言。完整删/留理由与实际验收见 [维护精简报告](docs/research/maintenance-cleanup.md)。


### Runtime Refinement A：可靠结束与事件一致性

SDK 的消息结束不等于 Run 完成。现有执行入口在真实工具、审批、消息链和交付验收均可确认后，先有界保存本次 Git 只读审查，再由原 SQLite 所有权事务提交运行结果；取消、未决工具和不确定副作用不能变成完成。界面显示真实「正在核实并保存运行结果」，迟到的旧会话/快照不会回退较新的权威状态。原 `run:end` 是终态后的可选通知，不再阻塞任务或传输；受信任扩展仍不是 Sandbox。没有新增模型请求、自动重试或后续阶段功能。详见 [阶段 A 验收](docs/research/runtime-refinement-a.md)。
