# Agent Workbench v1.1.0 实施前审查（阶段 0）

## 1. 基线、范围及审查方法

以 GitHub `oyjt/agent-workbench` 的最新 main `79a002b8a28b288bfb32e2af45ff369ab17b421e` 为基线（PR #15 已合并，tree `6d087b7736a805bc7de38fd502e0bf7401481bfe`，与 v1.0.0 P1 最终验收文件树一致）。审查开始时未发现 open PR，`feature/v11-p0` 尚不存在，使用清洁独立克隆，不覆盖用户工作区。完整核对用户《Agent Workbench v1.1.0 最终实施任务清单》573 行，以及 README、DESIGN、AGENTS、architecture、security、v10 P0/P1 验收报告、Core/Protocol/Hono/Web、测试和现有性能基准。A/B/F、C/D、E 分别独立复核实际源码。本阶段仅提交本审查文档，不改生产代码、依赖、数据库或 UI。

技术栈已有 Node >=22.18.0、pnpm 11.25.0、TypeScript 6.0.3、AI SDK 7.1.20 + ToolLoopAgent、Hono 5、SQLite、React、Tailwind v4、shadcn/ui、Streamdown。保留 Final v1.0 单侧栏、Neutral、64px Header、800px 内容轴及按需详情。默认本地环回、配置冻结、现有审批/副作用账本、原始历史权威。一切新增能力使用同一运行时，不引入第二 Agent Loop、调度器、审批或副作用账本；不开发旧历史数据库兼容、预备份恢复、独立真实模型评测平台，不自动调用付费模型、不自动修改用户工作区，不额外扩大范围。原有 pnpm eval / eval:live 保留（后者不在自动验收中调用）。不在 P0-G 前发布，不自行合并，G 后停止等待用户确认。

## 2. 已有能力与真实缺口

| 阶段 | 已有（不重复实现） | 缺口及判断 |
|---|---|---|
| A 任务验收 | 结构化 Plan、真实 Run、SDK 工具调用、检查点、命令结果、原生文件变更、产物解析校验 | Plan 状态由模型提交；SDK stop 即尝试 Run completed。没有独立客观验收条件、证据和部分完成聚合。 |
| B 安全恢复 | SQLite ownership/CAS、pending approvals、resume/abandon、unknown effect、orphan checkpoint → reconcile、真实子进程崩溃测试 | 异常多只映射为笼统 pause；缺类型化失败原因和有限安全恢复策略记录。不能因新功能重跑已有副作用。 |
| C Git | 固定 Git status/diff 工具、原生 create/replace 的 SHA 绑定拟议/已应用 Diff、文件面板 | 没有安全完整 GitService、cached/log/branch/show、未跟踪/删除/重命名、Run 前后 baseline 及来源置信度。现有 Git 命令亦需补足路径与仓库配置安全。 |
| D 项目测试 | 用户登记固定 argv、SDK 审批、命令路径策略、真实进程/后台 Job、输出/超时限制，现有真实 Node 测试工具场景 | 缺项目脚本可信识别、结构化测试观测与文件行号、与 Run/Git/验收关联；不能自动执行 package.json 脚本。 |
| E SQLite 历史 | 50条前端分页、稳定游标、懒读大输出、搜索定位、完整原始历史 | 展示分页发生在完整 JSON 解码、合并、脱敏之后，详情和辅助 API 仍全量读；没有 SQL 范围读取。 |
| F OS 隔离 | Linux Bubblewrap 参数、启动自检、fail-closed、受信任固定命令显式模式及进程组超时 | 当前真实 Linux 容器成功隔离未证；已有单个 true 自检/外部读取条件测试不足以证明完整能力。macOS/Windows 无经过验证的实现；资源、进程树、项目 mount 边界须分开核实。 |

## 3. 各阶段最小方案、架构影响、安全与验收

源码路径和行号均针对本报告基线，后续提交行号可能移动。

### P0-A Task Verification

**证据**：`packages/protocol/src/run.ts` 定义 Plan/Run DTO，`packages/core/src/storage/index.ts:1090` updatePlan 接收模型指定状态，`agent/chat.ts:174` 注入 update_plan，`chat.ts:450–454` 检查 SDK finishReason 后 complete/pause，`storage/index.ts:968–989` complete 原子写入权威历史及事件，但不根据计划/测试验收。原有 `workspace/index.ts` 文件读取和命令，`workspace/file-changes.ts` 原生审批版本证据，`tools/artifacts.ts` 及 `documents/generate.ts` 格式与提取验证均应复用。已有 `tests/agent.eval.test.ts`、`tests/workspace.test.ts` 验证 SDK 工具真实结果与审批，不代表每个业务任务已验收。

**最小设计**：

- 结构化 Zod 任务验收条件按 Run 唯一关联：目标描述、验证类型、预期、pending/running/passed/failed/skipped/blocked、真实证据及时间、版本/尝试数。条件声明与证据写入分离，不允许模型直接把 passed 或 evidence 文本写入真实记录；条件制定/确认走现有 Plan/问答入口，不自造第二审批 UI；不允许通过修改条件掩盖前次失败。无条件的普通对话保持原行为，只标为未配置客观验收，不伪造通过。
- 第一版固定类型：文件存在/内容/实际 SHA/已应用变更，命令退出及测试结果，合法会话产物精确 ID/版本/格式/真实内容。读取真实 Workspace 保持工具、预设、路径及敏感范围权限；需要 ask/deny 时只返回 blocked 或走原有对应工具的明确审批，不因 verifier 自动读取。不执行模型提供的任意表达式或 Shell。工具结果只有可核对的同 Run、已完成真实 executor/effect 记录才作为证据；模型声称的输出、旧 Run 的成功、截断未知结果不可直接判通过。D 再补真实结构化测试结果。
- 复用 ToolLoopAgent 已有步骤：失败验证通过实际工具结果进入现有下一步计划/修复；有界条件数、单条件尝试、总重试及运行时间预算。没有新模型循环、自动反复 execution 或自动权限升级。完成是两层：模型 Run 的权威生命周期与验收聚合（全部通过/部分/失败/阻塞/未配置）；SDK 自称完成不代表验收通过。未通过/阻塞时任务中心、运行详情明确真实状态，阻断本页队列将该 Run 当作已成功完成自动领取；可用已有恢复/明确结束行为，不把 Run 状态另造调度器。新记录在同 SQLite 事务内持久化，异常中断只读校验可显式安全重验，未知副作用仍 reconcile。
- UI 在现有 Run Inspector/任务状态区新增紧凑验收条目，CLI 同样读 Core 真实结果，使用原有设计规范，不建新页面或侧栏。

**验收**：真实临时文件变更后核验内容，错误/伪造工具输出拒绝，实际非零退出/失败测试不能全部 passed，部分条件明确，权限/符号链接/秘密/跨 Run 证据拒绝；重启后恢复每条件状态；两个 Run 不互相覆盖；真实 SDK 步骤基于失败证据继续而不是第二循环；审批中断/未知 effect 保留原安全，手动恢复及队列门槛 E2E。

### P0-B Self Recovery

**证据**：`agent/index.ts:33–52` 官方 ToolLoopAgent，maxRetries=0；`agent/chat.ts:278` checkpoint、:437–480 真实等待审批/完成/暂停和 run:end hook；`storage/index.ts:646–689` claim 在 SQLite 事务中检查进程/unknown/orphan、消费真实审批，`991–1022` pause/abandon 确保 uncertain；`tools/effect-guard.ts` side effect claimed→finishEffect 或 unknown，重复精确输入只能返回缓存，过期文件批准失效。真实 `tests/run.test.ts`、`tests/artifact-versions.test.ts`、`tests/agent.eval.test.ts` 含外部效果发生后未记账的真实子进程退出、checkpoint 与重新进入拒绝。

**最小设计**：

- 在现有 run_events/必要的有界恢复记录层，记录类型化脱敏原因、阶段、策略、次数、结果和时间；区分 Provider 连接、明确HTTP 429、模型输出/工具参数、工具超时/明确失败、子任务、取消、预算、检查点不完整、未知外部副作用。不持久化原始凭据、供应商正文/URL 或未经清洗错误。
- Retry 只限可以证明尚未进入外部工具/审批/不确定请求的明确安全场景。考虑使用官方 SDK 单次模型调用边界的有限重试（不是重新启动整个 ToolLoopAgent）；若 SDK 不能证明安全且已输出部分、原生 provider 工具/计费或工具状态不明，则暂停等待用户。持久化计数并共享现有时间、步骤、Token预算，不 reset 预算；不自动换模型/权限/工具。对于已知可修复参数、工具返回错误，复用已有 SDK 的错误输出让模型 replan；fallback 限原已授权配置且需可证明，不能借替代命令绕开 deny。
- Resume/Reconcil​e 仍通过现有 claim、ownership、审批和 effect guard；unknown 执行只能人工核实/明确结束，不自动执行工具第二次。进程崩溃/子任务失败不能当作自动可重试。运行时间线和 CLI 只展示真实策略/结果，Escalate 走原问答/暂停，不新增任务执行器。

**验收**：本地真实 HTTP 429/连接失败、SDK malformed/参数错误、已知退出非0、超时/取消、子任务、审批中断和检查点缺失；有界次数、预算不重置、deny/隔离不变，故障前没有副作用才可重试。复用并增强真实子进程在外部动作完成后、记录结果前退出→恢复不能重复标记或执行的测试；真实浏览器显示原因、恢复入口与未知需核实。

### P0-C Git Integration

**证据**：`workspace/index.ts:393–431` gitStatus 固定 porcelain v1 -z 和 gitDiff HEAD，git helper 调用 runProjectProcess 的默认 trusted 模式；status 未跟踪以目录聚合，解析前 cleanOutput，未严格利用 exit/truncated 判完整；gitDiff 当前要求实际文件存在、未涵盖删除/未跟踪，参数路径仍可被 Git pathspec 解释。原生文件变更证据 `workspace/file-changes.ts`、`storage/index.ts:1508–1671`、`apps/web/components/chat/file-changes.tsx` 证明实际 create/replace 的 before/after SHA、审批与结果，不等同 Shell/MCP 所有变更。

**最小设计**：

- 独立 GitService 以固定只读子命令/结构化参数实现 status、diff、cached、log、branch、show；首先核实明确 Git 根，保守处理 .git 指向、worktree/外部仓库、submodule、重命名双路径、未跟踪文件、删除文件的历史 blob、二进制/链接/秘密/过大。原始 NUL 记录先完整结构解析，再脱敏；真实错误、截断、部分可见必须明示。使用 literal pathspec、固定安全 revision/范围，不接受任意 ref/pathspec 参数或动态 shell。
- 仓库 Git 配置/attributes 可能激活 clean filter 等外部助手，即使 no-ext-diff/no-textconv 也不是充分保证。优先安全只读 plumbing + 已授权的 Workspace 实际读和内部 Diff；明确禁用/阻断不可信 helper、外部 filter、递归子模块、pager/optional lock。无法证明无外部执行的仓库拒绝对应操作，不承诺任意 Git 仓库无副作用。原策略、工具注册/预设分别检查；自动 baseline、UI 查询不得绕开 ask/deny。原生 FileChange 仍独立保存，不以 Git 推断替代。
- 每个 Run 首次开始、执行 hook 之前记录有界 baseline（HEAD/index/状态、允许的文件真实摘要），审批/暂停/resume 不重抓基线。终态保存实际最后快照及时间，未完成 Job/外部操作明确该时点非最终。结合原生 FileChange 已应用、before→after SHA 链及当前真实 hash，才可标注可核验的 Agent 修改；旧 dirty 保留用户先前变更（来源未知时不武断指为用户），同一文件多源/并发、HEAD/index变化、截断、未知操作标混合/未核实，绝不假称仅 Agent 或精确用户归因。冻结历史快照与现时手动刷新分开。
- 现有 Files 面板增 Changed Files 和按文件 Unified Diff、状态/统计、历史 Run baseline 对比，刷新恢复；不自动提交、切分支、stage/reset/clean、覆盖用户文件，不做自动 worktree。保留 native FileChange 专属拟议审批。Split Diff 非硬性。

**验收**：真实临时 Git 仓库：初始 dirty、未跟踪、stage/unstage、删改新建、重命名、无 HEAD、同文件外部并发覆盖、异常 HEAD/index 变化、权限拒绝/ask、含通配文件名及 deny 邻居、配置 filter 执行 marker 零触发；跨 cwd/链接/二进制/截断保守失败；重启后历史审查、真实 CLI/Web。

### P0-D Project Test Automation

**证据**：`workspace/index.ts:433–447,505–514` 只执行用户登记 name→固定 argv（edit、明确可信、策略检查）；`workspace/process.ts:7–98` 无 shell、限定 env、60秒、每流64 KiB、process-group kill；`policy/index.ts:90–150` project_command/start_job 审批且受 paths 策略限制；`agent/jobs.ts` 与 storage 既有 Job 状态、每会话2/全局4上限，挂接实际 Tool/effect guard。已有 `tests/workspace.test.ts:42–137` 真 Git + Node 测试 SDK 审批，:139–214 验证边界/取消。同步命令尚缺跨执行路径共享并发约束和结构化测试观察。

**最小设计**：通过已授权 Workspace.read 安全识别可信配置文件中 Node/TS/React/Vue/Nuxt 与现有脚本（推荐信息，不授权），只允许与管理员已登记的固定 argv/命令名匹配。项目脚本属于不可信代码，不自动包安装、pretest、任意 shell 或生成 argv；沿用 project_command/start_job 原 SDK 审批和隔离、现有超时/输出/并发机制并补共享有界控制。实际 stdout/stderr/exit/耗时/truncated/明确启动情况生成结构化观察：保守解析 TAP/node:test/tsc 文件:行号等已验证格式，不认识的保留有限原文与退出码而非伪造统计；截断/超时/取消/启动失败/不确定效果不能通过。证据持久化绑定对应 Run/call/effect 或 Job，并关联 C 的真实快照时点；工作区变化后明确证据是否过时。A 仅消费可信结构化观测；重新测试须新授权调用 ID，重复相同已完成 effect 返回现有结果。UI 用现有任务/运行详情及 文件面板，不另建调度器。

**验收**：真实 node:test 成功/失败、真实 TypeScript 诊断文件行号、执行超时/输出超限/命令不存在/审批拒绝/隔离失败无宿主 fallback、进程崩溃及重启状态核实、Git 当前变更与测试验收关联；不自动下载依赖或执行未登记脚本。

### P0-E SQLite History Optimization（架构关键）

**证据与真正瓶颈**：

- `storage/schema.ts` sessions.messages 和 chat_runs.messages 是完整 JSON TEXT；`storage/index.ts:518,536` history/sessionMessages SELECT 单行累计 JSON 后 decodeMessages。单 SQL row 包含几千条逻辑消息，不能将“1 row”说成只读1条消息。
- `apps/server/src/chat.ts:94–220` visibleHistory 按原始消息组织用户、助手/推理、审批、合并工具 call/result；:354 projectedHistory 每次读整个权威以合并实际 reasoningTimings/webSources、隐藏 create/replace 原始写入参数、按实际审批状态标注。:391 detail，:826 history，:832 history-output，:837 attachments 全走该全量投影；`history-page.ts:30–84` 按展示数组计算50条 slice 与 >4096B 懒输出，并非 SQL 分页。
- `storage/index.ts:737,794` reasoningTimings/webSources 会读事件及某些累计 Run JSON；`chat.ts:239–288` responseVersions 还读本/父/同辈完整原文；`storage/index.ts:289` listSessionOverview(query) 扫各 session.messages 再用 `session-search.ts` 只检索可见原文（Unicode 正则/真实定位）。activeRow SELECT * 与 state/canSwitchModel/detail 另有不必要全量活动 JSON 读取。仅优化 historyPage slice 不能达成目标。

**设计调整**：将完整 ModelMessage JSON 保留为 Agent、fork、export 等权威，不改内容；在同 SQLite 写事务维护独立派生展示索引（session/active run view、ordinal 的复合主键，安全 Entry、原始 messageIndex/hash locator、摘要/meta total/lastAnswer/lastUser/attachments、独立有界大工具 output/hash 与可搜索可见正文）。将既有纯投影移至 Core，复用原合并、脱敏、实际 Citation/Reasoning/Attachment/Approval 语义，不另造近似投影。首次 commit/import/fork/switch/complete 及 active start/claim/checkpoint/wait/pause 与影响展示的事件必须原子维护对应视图；complete 发布权威提交视图，abandon 丢弃 active overlay，历史分支自己的 ledger/source/timing 不从父复制。更新只发生在 write 边界（可证明 append/tail 局部更新优先；实际写成本同时测量），GET 不完整重建。新投影建表或完整格式变化需明确新数据目录策略：不实现旧库迁移/回填、不删除原库、不静默改默认路径；若必须提高格式版本，启动前显式拒绝旧格式并提示用户选新 AGENT_DATA_DIR，不将“未索引旧历史”冒充优化完成。不用隐藏全量 fallback 掩盖验收失败。

**SQL 读路径**：页上下界使用 session/view/ordinal keyset 范围和 LIMIT 50，读取元数据及有限页边界验证旧 token 语义；大 output 独立按同会话/条目/内容 hash读取，绝不读取全部 JSON。状态/审批只针对所需行应用动态标签，不将模型写入参数暴露。responseVersions 复用派生 question hash（含附件实际 payload）、源索引与后续真实助手文本标记，避免每页读父/同辈原历史；activeHeader/hasActive 等 metadata-only 查询保留 Core 原 authoritative activeRow。搜索只对可见 user/assistant 文本，保持 JS 字面 Unicode 不区分大小写语义/原始索引定位；可用 SQLite 受控 deterministic predicate，搜索扫描范围单独计量，不将 LIKE/FTS 的近似结果声称等价。未分页的明确导出和模型上下文仍可完整读取原始数据。Web 保留滚动锚点、游标、附件和大工具结果交互。

**基准/验收**：先在未修改的 exact main 建同指标基线，100/1,000/5,000/10,000 消息，每规模至少3轮真实 Chromium + 独立 SQLite/Hono 请求，后以同机器/数据/代码入口再测。实际 SQLite stmt prepare/get/all/iterate 计数、结果 materialized rows、搜索 predicate visits、原 JSON 逻辑元素数分别记录；node:sqlite 无通用 stmt_scanstatus，EXPLAIN QUERY PLAN 验证索引范围，不能将返回行数冒称 SQLite 内部扫描页数。另记录真实 CPU process.cpuUsage、独立进程 maxRSS、HTTP 响应字节、首屏、翻页、搜索定位、消息 DOM、滚动锚点；报告写入/索引磁盘成本、实际读量及延迟变化，不掩盖回归。已有 UI 测试直接 UPDATE JSON 构造 fixture 必须调整为真实 authoritative 写入口/索引维护，禁止仅 mock SQL 读量；测试对照旧 projector 语义（tool/approval/hidden input/source/reasoning/attachment/分支/active partial/归档/刷新），原始历史字节/模型前缀不改。若不能保持等价安全语义，暂停 E 设计调整，而不是只减少 HTTP 返回体积。

### P0-F OS Isolation

**源码现状**：`workspace/isolation.ts:6–56` Linux Bubblewrap unshare-all/die-with-parent/new-session/cap-drop/clearenv、只读 /usr 等系统运行库、隔离 /proc、tmpfs /tmp、单一项目 root rw mount /workspace；`workspace/index.ts:119–138` 仅执行 /usr/bin/true 自检；`workspace/process.ts` Windows 未验证进程树直接禁止启动，显式 trusted POSIX 命令不是沙箱。现有隔离测试 `tests/policy.test.ts`：若自检失败证明未启动宿主 marker；若成功仅正常读内文件与拒绝外部读取。资源上限、HOME/网络/进程树、外部写入未完整实测。真实主机隔离边界不等于 Worker、路径检查、命令名 allowlist。挂载整个 root 不自动保证项目内敏感文件/链接/硬链接/socket/mount 等路径策略；普通进程组无法保证逃逸子进程清理。

**最小方案**：先只读核查运行平台、实际系统工具、可用 namespace/权限及已修复安全版本，官方 [Bubblewrap SECURITY](https://github.com/containers/bubblewrap/blob/main/SECURITY.md)、[上游 advisory](https://github.com/containers/bubblewrap/security/advisories/GHSA-pxhw-h44j-8pfx) 明确应用本身负责隔离边界与已知 setup 路径风险；核验发行版补丁或受信来源，不以版本号或 true 自检替代实际能力验证。Linux 优先修复为显式关键 namespace/env/root 安全约束（不能绕过原 paths deny/ask，无法保证敏感映射或系统边界则拒绝），确保真实超时/退出/异常进程树清理及资源边界；PID/CPU/内存限制仅在实际可用系统机制与测试通过时 verified。禁止为了通过测试提升主机权限、关闭系统安全策略或允许宿主回退。已有 trusted 模式明确隔离之外，不能偷偷把隔离失败改为 trusted。

测试仅合成 disposable fixture：正常项目读写、实际拒绝 HOME/工作区外读写/模拟敏感文件，环境变量隐藏，独立进程/后台子进程、超时与实际终止/正常退出、外网不可达与本地受控监听证明网络边界、自检故障后无宿主 marker、实际宿主合成哨兵保持原样。无需真实用户数据、真实敏感文件或真实公网站点；区分 read-only system mount 与完全 FS 隔离，不假承诺所有系统目录不可读。任一关键探针失败保持 fail-closed。

macOS 调研系统 sandbox/App Sandbox（现有项目无受支持通用执行隔离；旧 sandbox-exec 不直接作为必然安全方案，参考 [Apple App Sandbox](https://developer.apple.com/documentation/security/app-sandbox)）；Windows [AppContainer isolation](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation) 与 Job Object 进程/资源控制是系统候选，现有无实现，不能用普通子进程模拟证明。当前可用开发环境为 Linux；Mac/Windows 成功隔离尚未测试，阶段 F 若无安全可行真实测试则标 unsupported / not tested，不引入重型 native 容器服务或自研沙箱。实际矩阵按每项 verified/failed/unsupported/not tested 展示。

## 4. 严格依赖顺序及阶段门槛

| 阶段 | 最小落地与前置约束 | 必要回归、阶段退出条件 |
|---|---|---|
| 0 | 最新 main/PR 审查、当前功能/缺口/架构证据与基线；仅文档 | 原有冻结安装、check/Eval/真实 E2E/当前隔离探针；独立文档 commit |
| A | per-Run 验收条件/真实证据与聚合、ToolLoopAgent 单一执行链；为 D 留既有执行证据入口 | A 专项、真实文件/审批/产物/Run/Queue 回归；失败时不可自动宣称成功 |
| B | 依托 A 的状态区分，现有 Run/Effect Guard 类型化诊断和有限安全恢复 | HTTP、SDK、子进程未知效果/恢复、安全拒绝；进程失败不重放 |
| C | 新安全只读 Git Service、真实前后快照/归因置信度、复用 Files | 真实临时 Git + 过滤器/路径/并发/审批/原生 Diff；不得改 Git 或用户数据 |
| D | 复用 C 快照、A 验收、B 错误语义及现有命令批准 | 真实项目测试通过/失败/tsc/超时/拒绝/重启；证据绑定 |
| E | 先测四规模基准，再 SQL 派生索引、metadata-only 页面 | 同参数四规模真实对照、实际读取行与 query plan、历史完整、可见语义/锚点与搜索一致 |
| F | 优先真实 Linux 矩阵，Mac/Windows 可行性实际核验，有权环境不足标未支持 | 每项真实正/负向子进程证据；失败不回退，不使用危险宿主探测 |
| G | A–F 后完整回归、报告 `docs/research/v11-acceptance.md`、截图/性能/安全/限制 | 冻结安装/format/type/lint/Vitest/Eval/E2E/cache及历史性能/CLI/Web生产真实入口；桌面1440/1280、平板、移动390/375、Neutral明暗；清洁 Git 提交/独立 PR；暂停不Release或合并 |

各阶段开始重新核实最新 main/PR 与上阶段测试，不重复已有能力，先最小设计、单独开发/测试/commit/文档；必要的架构调整记录并复核，不降低安全。A/B/C/D 涉及同一 Run 生命周期必须保持共享事务与单执行者；E 独立 UI 投影不改变模型权威历史；F 不能通过宿主替代证明成功。全量合成测试不使用真实模型密钥或用户生产数据。

## 5. 阶段 0 实际基线结果

在独立、冻结 main 文件树执行；测试数据均由原测试 fixture 产生，不连接真实模型、不使用用户生产数据库。环境为 Node v22.23.2（实际 SQLite 3.51.3）、pnpm 11.25.0、Linux x86_64 6.18.64、Bubblewrap 0.12.0、实际 Chromium。

| 检查 | 实测结果 |
|---|---|
| `CI=true pnpm install --frozen-lockfile` | 通过，639 个包，757 项锁文件供应链策略检查通过，8.3 秒 |
| `pnpm check` | 通过：format:check、typecheck、lint、Vitest 41 文件 / 137 测试、生产 Web build |
| `pnpm eval` | 通过：9/9 现有合成 Agent Eval（非真实模型质量证明） |
| `pnpm test:e2e` | 通过：真实 Chromium 55/55，2.2 分钟 |
| `pnpm exec vitest run tests/policy.test.ts --reporter=verbose` | 额外复跑 2/2；实际 Bubblewrap 自检失败，未执行宿主 marker；这证明失败关闭，不证明成功 OS 隔离 |

基线高风险区无现有回归阻塞。SQLite/历史和真实 OS 隔离仍不符合 v1.1 对应新增验收目标，不能用现有测试通过冒充已完成。阶段 E 前必须采集四规模同口径独立基准；阶段 F 必须逐项提供实际系统能力证明，当前容器的成功隔离证据为零。v1.0 P1 已有浏览器基准仅作参考，不能替代 v1.1 的新读量基准。

审查结论：A→G 可按上述最小方案依次推进；不存在需改变总体架构的现有冲突。E 的派生索引数据格式和 F 的可验证系统能力是重点设计门槛，遵循安全拒绝及不迁移旧数据的边界。当前仅阶段 0 文档完成，未修改生产代码、未启动阶段 A。
