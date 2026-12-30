# Agent Workbench v1.1.0 P0 验收报告

> 当前状态：A–G 按阶段实施；G 本地最终验收记录见下。远端最终检查结果以对应 PR 的实际 GitHub Actions 为准。仓库 [oyjt/agent-workbench](https://github.com/oyjt/agent-workbench)，目标分支 `feature/v11-p0`，不自行合并或发布 Release。

## 1. 版本目标、基线与统一约束

由实际需求理解、规划、安全执行、客观验收、失败修复和可审查交付组成同一 Agent 执行链。初始 main 为 `79a002b8a28b288bfb32e2af45ff369ab17b421e`（PR #15 已合并），实施前审查见 [v11-preflight-review.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v11-preflight-review.md)。按 0→A→B→C→D→E→F→G 独立检查和提交；已有能力不重复开发。

维持 Vercel AI SDK ToolLoopAgent、原 Run/Checkpoint/Policy/Approval/Effect Guard、Core/Protocol/Workspace/SQLite 与 CLI/Web。未新增第二套 Agent Loop、调度器、审批或副作用账本；未新增依赖、未修改原始 ModelMessage，未迁移旧库、未自动备份或删除用户历史。保留原 Final v1.0 UI/UX、单侧栏、Neutral 默认主题和按需运行详情。新增信息由真实执行状态驱动，不伪造运行、推理、测试或审批结果。

版本号统一为1.1.0；仅版本元数据改变，保持锁文件及依赖版本，不创建 tag 或 Release。

**验收状态口径：** 已通过（verified：实际检查成功）；未通过（failed：真实平台检查失败）；未测试（not_tested：未执行此能力的证据）；当前平台不支持（unsupported：不启用/缺乏可验证实现）；需要人工验证（manual：用户实际模型、项目、宿主或授权相关，不能用测试件替代）。软件测试命令通过与生产隔离成功是两回事。

## 2. A–F 功能与逐阶段证据

| 阶段 | 核心功能、验收结论 | 实际阶段检查 | 详细报告 |
|---|---|---|---|
| 0 实施前审查 | 已核实最新 main，现有实现入口、缺口、安全风险、最小方案、依赖顺序 | 冻结安装、格式/类型/Lint/构建、137/137 Vitest、9/9 确定性 Eval、55/55 Chromium | [审查](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v11-preflight-review.md) |
| A Task Verification | **已通过**：按 Run 存储结构化目标、方法、预期、六种状态及证据；文件真内容/应用 SHA、精确登记命令实际退出、同 Run 测试、产物格式/内容检查；部分、失败、阻塞、跳过区分，重启恢复，不接受模型自报证据或跨 Run 结果 | 42 文件 / 142 测试，专项 5/5，实际 Chromium 1/1 | [任务验收](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v11-a-verification.md) |
| B Self Recovery | **已通过**：类型化限流/连接/无效模型输出与工具参数、工具/子任务失败、预算/取消/超时、崩溃/检查点不全/未知效果；安全 Retry、Replan、已授权 Fallback、Resume、Reconcile、Escalate，明确审批/未知效果不自动重放 | 43 文件 / 153 测试，专项 11/11；实际 Chromium 恢复 1/1，修正共享 fixture 后连贯回归 15/15 | [失败恢复](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v11-b-recovery.md) |
| C Git Integration | **已通过**：真实 Git status/diff/cached/log/branch/show；新增/删除/修改/重命名/未跟踪/暂存识别；Run 前后快照、归因置信度、Changed Files、Unified Diff、统计、刷新恢复 | 44 文件 / 159 测试；新增 6/6 与原相关 7/7；实际 Chromium Git+历史 2/2 | [Git 审查](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v11-c-git.md) |
| D Project Test Automation | **已通过有界范围**：可信 package.json 的 Node/TS、Vue/Nuxt/React 依赖及已有脚本识别；固定登记命令及原审批，实际 stdout/stderr/退出码/耗时、完整 Node TAP 解析、TypeScript 文件行列、Run/Git/验收证据；修复后显式重测 | 45 文件 / 164 测试；专项 15/15；实际 Chromium 项目测试+恢复 2/2 | [项目测试](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v11-d-tests.md) |
| E SQLite History Optimization | **已通过**：真实 SQLite 范围切页、独立大工具结果、搜索/附件/来源、稳定原文游标、滚动锚点；保持模型原始历史完整；四规模前后实测，读取与写入代价分别报告 | 46 文件 / 170 测试；专项 10/10；真实完整 Chromium 59/59（2.5 分钟） | [索引和性能](v11-e-history.md) |
| F OS Isolation | **部分已通过**：Linux 可信二进制/命名空间启动检测及 fail-closed、安全目录/文件类型检查；本 Linux 宿主实际启动失败，已证明不回退宿主；macOS 仅有限可行性实测、生产 unsupported；Windows unsupported、未验证正向本机执行 | 47 文件 / 172 测试；真实相关专项 12/12；实际 Chromium 项目命令+Workbench 11/11（不代表沙箱验证通过） | [平台隔离矩阵](v11-f-isolation.md) |

### 关键功能边界

- **A**：最多 16 项、单条件最多 3 次主动验证加停止前一次复查，统一 Run 预算。失败、部分、阻塞不可假称完成；无条件普通对话保持旧行为，不等于客观任务验收通过。读文件/产物须遵守真实权限及当前版本；验证器不自行运行命令。原工具成功和用户完整业务目标不是同一个概念。
- **B**：默认 SDK `maxRetries: 0`；仅首次明确 HTTP429、尚未打开流且无任何效果/审批/checkpoint/原生供应商工具的请求，允许原子领取全 Run 一次有限重试，合法等待头不超过 2 秒；不能将失败后部分输出、5xx、人工恢复或不明外部操作认定安全自动重试。实际子进程已发生外部副作用后、记录前退出的测试证明无自动第二次执行。Replan/Fallback 依现有 SDK 处理已授权方案，而非新增调度器或自动更换模型。
- **C**：真实只读 Git 使用固定范围；不接受任意 argv、revision、外部 Git 命令或自动 commit/checkout/clean。Git blame 以外的用户/Agent 来源不能推断，只有可信原生 SHA 作用链可证明其可观察贡献；同一文件并发修改、基线缺失、快照不完整及其他进程操作标混合/未核实。复杂 worktree、submodule、filter、外部 Git metadata、敏感/受限路径或超限内容拒绝或限定，不保证任意 Git 项目均完整读取。未实现 Split Diff（非首版硬要求）。
- **D**：脚本发现≠授权。执行复用真实固定 argv、原审批、Policy、安全边界、60 秒超时、每路64 KiB 输出、每服务进程最多四个命令槽位；不能冒充 OS PID 限额。完整自洽的 Node TAP 和实际标准 tsc 诊断解析；其他测试格式显示真实输出而不猜测试数。框架识别不等于实测每个框架全部测试插件，真实 Vue/Nuxt/React 项目及第三方测试报告格式需要人工验证。测试证据仅绑定实际 Run/命令及有限 Git 观察；不能证明每个源文件、隐藏文件或未观测副作用。
- **E**：`history_views/entries/outputs/user_keys/run_bounds` 是安全派生展示索引，无 GET 隐式全历史重构；保留原执行历史及账本。更新检查点时全量严格投影并按哈希省去相同行；已证实的来源、引用、推理事件采用有限索引局部更新。搜索保持精确字面 Unicode 语义，可能扫描多条可见正文，不把任意子串搜索声称为常数复杂。显式完整导出、文件/附件列表和权威模型上下文自然允许读完整必要信息。
- **F**：平台实际无法证明隔离成功，不降低安全等级换取测试通过（见下文独立矩阵）。默认 Linux 启动失败拒绝执行，不偷偷使用普通宿主 Shell；原经用户明确授权的 trusted 模式仍是非隔离模式。

## 3. 长会话性能实测（D → E）

同一 Linux x86_64 环境（Node22.23.2 / SQLite3.51.3 / Chromium158），四个规模，每规模三个实际独立样本。D exact SHA `1015524524f59eab0e04927a869ad807e5012783`，E 最终代码；合成 fixture 无模型付费调用或用户数据库。原始计数为 SQLite StatementSync 实际交付给 JS 的结果行、累计原始 JSON 逻辑元素/字节及实际 CPU/RSS，EXPLAIN QUERY PLAN 证明主键范围；不是物理磁盘页扫描量。

| 原始消息 | SQLite/Hono 首屏 ms | CPU ms | 读取子进程峰值 RSS KiB | 累计原始 JSON 字节 |
|---:|---:|---:|---:|---:|
| 100 | 21.59→9.54 | 22.09→9.57 | 181,644→176,516 | 147,472→0 |
| 1,000 | 73.44→12.48 | 144.52→12.54 | 213,588→179,104 | 1,528,972→0 |
| 5,000 | 207.55→17.25 | 431.03→17.29 | 362,676→177,380 | 7,911,370→0 |
| 10,000 | 345.05→15.77 | 746.26→15.80 | 475,684→178,824 | 15,889,372→0 |

10,000 首屏 33→32 SQL 语句；12→63 个 SQLite 实际结果行（优化前两条结果行为完整 JSON，含20,000个重复逻辑元素；优化后50条显示条目及13项必要元数据，原始 JSON 0）。首屏 HTTP body 18,871B 不变。10,000 前翻 133.36→3.40ms、后翻124.01→2.91ms、全局搜索234.70→9.84ms、真实 locator137.19→3.46ms、q156.45→10.56ms、单独大输出120.79→2.90ms、附件128.45→9.78ms。全局搜索/q 手动诊断实际考察 4,001 个正文候选、117,541B；只读具体 locator 不扫描候选正文。

| 原始消息 | Chromium 最新消息可见 ms | 更早页 ms | 搜索结果 ms | 旧消息定位 ms | 初始 API bytes |
|---:|---:|---:|---:|---:|---:|
| 100 | 240.61→273.63 | 122.65→131.88 | 341.53→340.10 | 90.23→98.13 | 21,135 |
| 1,000 | 316.86→252.24 | 147.49→138.82 | 353.82→338.77 | 150.46→129.51 | 22,552 |
| 5,000 | 414.79→248.40 | 182.50→136.58 | 344.57→362.92 | 289.67→124.46 | 23,983 |
| 10,000 | 482.95→242.72 | 223.21→135.50 | 850.49→343.06 | 847.49→148.68 | 24,851 |

四个规模两侧均初始 50 条、消息 DOM 1,043 节点、6 API/25 总请求，前翻锚点偏差 -0.44/0.06/0.06/0.06px 前后一致。10k 滚动帧 p95 16.8→17ms；小规模个别指标变慢，未隐瞒。改善来自数据库向 JS 的读取及解码，而非仅缩减 HTTP。

| 规模 | 新建实际 Run ms | checkpoint ms | complete ms | 数据库关闭后字节 |
|---:|---:|---:|---:|---:|
| 100 | 15.55→12.34 | 2.71→8.41 | 0.64→9.05 | 548,864→987,136 |
| 1,000 | 66.27→71.45 | 22.59→53.41 | 5.13→54.35 | 3,309,568→7,184,384 |
| 5,000 | 192.84→384.06 | 93.43→224.37 | 32.06→268.61 | 16,089,088→35,176,448 |
| 10,000 | 333.86→742.28 | 138.85→434.02 | 71.62→533.07 | 32,063,488→70,180,864 |

写侧真实代价：10k 初次 seed113.69→734.84ms、finalCheckpoint135.07→384.48ms、写进程峰值 RSS342,852→484,108KiB；当前活动视图首次复制及检查点完整投影仍为 O(n)。最初元数据事件全量重投影的数百毫秒退化已修复，最终真实 reasoning6.62→6.33ms、source5.67→6.19ms、citation4.60→5.56ms。未来可在保证源关联、审批、分支及原始历史安全等价的前提下评估增量尾部投影；本次不增加未经证明的新复杂抽象。完整测量方法、原始数据文件索引和限制详见 [v11-e-history.md](v11-e-history.md)。

## 4. 安全与跨平台隔离验收

| 实际能力 | Linux 当前宿主 | macOS 当前宿主 | Windows |
|---|---|---|---|
| 生产 OS 隔离启动 | **failed**：NETLINK_ROUTE 权限失败；系统 Bubblewrap owner 非 root，可信门槛拒绝 | **unsupported**：仅诊断 profile，并非生产 | **unsupported**：无已验证 helper |
| 启动失败不回退宿主 | **verified**：实际 marker 未出现 | 生产路径不支持 | 生产路径不支持 |
| 临时内部/外部文件读写边界 | not_tested：沙箱未启动 | **verified**：合成内部读写、外部读写拒绝、宿主 sentinel 不变（仅诊断） | not_tested |
| 环境变量隔离 | not_tested | **failed**：合成环境 marker 仍继承 | not_tested |
| 宿主环回网络拒绝 | not_tested；宿主正对照 verified | **verified**：合成本地 listener 正对照、诊断内拒绝 | not_tested |
| 公网访问隔离 | not_tested（未探测真实外部地址） | not_tested | not_tested |
| 硬链接/FIFO 元数据拒绝 | verified（不是成功 OS 隔离） | not_tested | not_tested |
| Unix socket、子挂载实际边界 | socket unsupported（创建 EPERM），子挂载 not_tested | not_tested | not_tested |
| 后台子进程、逃逸、超时进程树清理 | not_tested（正向沙箱未启动） | not_tested | not_tested |
| OS CPU、内存及 PID 限制 | not_tested/无已证实 OS 机制 | not_tested | not_tested |

平台证据详见 [v11-f-isolation.md](v11-f-isolation.md)。Linux 6.18.64 x86_64、Bubblewrap 0.12.0，真实失败信息 `bwrap: loopback: Failed to create NETLINK_ROUTE socket: Operation not permitted`；未改变系统配置、所有权、权限或自动安装。macOS14.1.1 arm64 的合成 `sandbox-exec` 诊断仅证明有限路径/网络可行性，不等于可用 App Sandbox；Windows 仅评估 AppContainer + Job Objects，系统文件/网络/进程/资源机制尚未实测。受信任本地项目并非对抗恶意宿主，项目内脚本可访问项目内授权挂载，系统只读运行库可读，敏感路径检查不是完整沙箱内秘密保护；Linux 成功平台、真实公网/树清理/资源上限需要后续独立实际验证。现有 MCP stdio、扩展与 Worker 不因此成为 OS Sandbox。

A–E 的权限、原审批、外部 effect reconcile、文件内容 SHA、真实 Git 固定命令与安全拒绝必须作为 G 跨模块重点回归。针对实际用户项目、本地真实模型能力/费用、可用系统安全软件、项目脚本可信性及工具授权标记 **manual**，不得以本报告合成测试替代用户判断。

## 5. P0-G 最终检查清单

使用独立开发环境、临时数据目录与合成模型 HTTP fixture；不读取用户真实历史/凭据。F 后执行，实际最终版本检查不得仅引用 A–F 旧结果。

| 检查 | G 最终结果 |
|---|---|
| `CI=true pnpm install --frozen-lockfile` | **verified**：Node22.23.2、pnpm11.25.0、SQLite3.51.3；锁文件一致，757 项供应链策略通过；未新增依赖 |
| format / TypeScript / Lint / Vitest / build（`pnpm check`） | **verified**：47 文件、172/172 单元及集成测试；完整格式、类型、Lint 和前后端构建通过 |
| `pnpm eval`（现有确定性测试） | **verified**：9/9（SDK fixture、本地 HTTP、真实子进程恢复）；不代表真实模型质量 |
| `pnpm test:e2e`（真实 Chromium） | **verified**：Chromium158 实际 Hono 入口、60/60，2.5分钟；独立平板专项 1/1 |
| 性能 | E 的真实数据库与浏览器基准见 §3；G 的 `pnpm benchmark` 7 变体×8 场景、56/56 成功（纯 MockLanguageModelV4 执行，非真实供应商缓存）。模拟输入 baseline 333,517→combined 27,103 tokens；不声称实际模型成本或线上延迟收益 |
| 安全测试与平台矩阵 | G 回归通过；F 云环境及 CI 的启动失败、未验证/不支持结论保持。CI 五个 Node job 实际 hostControl、environmentHostControl、failClosed 为 verified；startup failed（已有系统 Bubblewrap 未达0.12.0），其余能力 not_tested；未安装或改宿主权限 |
| CLI 实际入口 | **verified**：真实 `pnpm chat --help` / `--session g-cli-smoke --prompt` / `--session g-cli-smoke --history` 全部 exit0，fixture 对话实际进入 SDK 并持久化，SQLite v2 两条原始消息、一个完整 Run、两条投影 |
| Web 生产构建和实际启动 | **verified**：真实 `pnpm start` 两次，health、HTML/CSP、JS/CSS、settings、本地 SSE 对话、跨源请求403；关闭后重启读取原会话，SQLite v2 持久化正常 |
| 桌面/平板/移动、Light/Dark UI | **verified**：102张真实最终浏览器截图，1440/1280桌面、768×1024/1024×768平板、390/375移动覆盖；平板明暗、运行与文件按需面板、草稿保留、无横溢；真实审批、状态、预览及恢复 |
| GitHub Actions Node 兼容性与 PR | F 6/6 已 verified；最终 G 以独立提交/PR 的实际 checks 为准，不提前声明远端成功 |

`pnpm eval:live` 不自动运行；真实商业模型质量、真实成本和第三方端点能力 **manual/not_tested**。无付费模型请求、无排行榜或自主评测平台。

## 6. 数据格式及升级

数据库存储格式由1升至2，用于新派生索引。旧格式库明确拒绝启动，不迁移、不预备份、不删除，也不自动改变当前数据目录。用户可为 v1.1 明确选择新目录，例如 `AGENT_DATA_DIR=.workbench/v11 pnpm start`；原始旧库文件按现有路径保留。明确不保证老历史数据自动显示于新格式。E 测试实际验证旧库拒绝且原文件字节一致。

## 7. 代码与提交记录

阶段独立提交，已核实本地验收 SHA 与 GitHub connector 提交的完整文件树一致（提交元数据/parent 不同造成 SHA 不同）。G 提交包含本报告，无法在自身内容中写入自身的哈希；最终 PR head/CI 由交付报告外部记录验证。

| 阶段 | 本地验收提交 | GitHub 验证提交 |
|---|---|---|
| 0 | `e766b650dde10a65fa31394b2f4749f648795ecd` | [`a9afa9cd3b0bc7dbfbf5ed67599335b9ddd1e322`](https://github.com/oyjt/agent-workbench/commit/a9afa9cd3b0bc7dbfbf5ed67599335b9ddd1e322) |
| A | `e0cbece18dccce332bfc0369d444e892b2e8ebeb` | [`299c4dce0f7e70bb940b9c020cd8fa9e8d9147d6`](https://github.com/oyjt/agent-workbench/commit/299c4dce0f7e70bb940b9c020cd8fa9e8d9147d6) |
| B | `5b03ca831666c947464a6c066a150813926be423` | [`27619f02494371334e2f5519b0927b27b7485ffe`](https://github.com/oyjt/agent-workbench/commit/27619f02494371334e2f5519b0927b27b7485ffe) |
| B fixture 独立修正 | `2192dbc7c8fa407238aa515fef4c27f651628ff6` | [`bfe26be371027618931a7fb4810fec011df519bd`](https://github.com/oyjt/agent-workbench/commit/bfe26be371027618931a7fb4810fec011df519bd) |
| C | `76f65292edcbd58c6a6858987c5bcfc8ae8ce2c8` | [`a1dfd7280a3eb25cb68fabc0cb77ba1521cfcde3`](https://github.com/oyjt/agent-workbench/commit/a1dfd7280a3eb25cb68fabc0cb77ba1521cfcde3) |
| D | `1015524524f59eab0e04927a869ad807e5012783` | [`d58b9aaf61544ee97639254706f8cf176cc161f5`](https://github.com/oyjt/agent-workbench/commit/d58b9aaf61544ee97639254706f8cf176cc161f5) |
| E | `e446ee9b8112b1f164a7247877c7f28599afdefb` | [`ba21811756e158de7106503d9cc5e83529b75df8`](https://github.com/oyjt/agent-workbench/commit/ba21811756e158de7106503d9cc5e83529b75df8) |
| F | `e3448391775d8a8df96b5fa1ed1d4a017852f607` | [`c90cd13081a8f010b307edc45486905471ee49ab`](https://github.com/oyjt/agent-workbench/commit/c90cd13081a8f010b307edc45486905471ee49ab) |
| G | 本报告所在阶段提交 | [最终分支](https://github.com/oyjt/agent-workbench/tree/feature/v11-p0) |

阶段 CI 真实记录：[A](https://github.com/oyjt/agent-workbench/actions/runs/52262046875)、[B 初版](https://github.com/oyjt/agent-workbench/actions/runs/52263579049)（后续两项 fixture 回归失败，未掩盖）、[B fixture 修正](https://github.com/oyjt/agent-workbench/actions/runs/52265448268)（6/6 成功）、[C](https://github.com/oyjt/agent-workbench/actions/runs/52265915637)、[D](https://github.com/oyjt/agent-workbench/actions/runs/52267406647)、[E](https://github.com/oyjt/agent-workbench/actions/runs/52271539965) 均按实际阶段检查成功；[F CI](https://github.com/oyjt/agent-workbench/actions/runs/52273216637) 6/6 成功，五个 Node job 的实际隔离探针均检测启动失败、拒绝回退通过；G 最终 PR/checks 见 [分支 Actions](https://github.com/oyjt/agent-workbench/actions?query=branch%3Afeature%2Fv11-p0)。

## 8. 实测证据索引

下列文件均为实际合成 fixture 截图或日志，临时数据库与截图不提交仓库；交付时单独提供证据包。截图不代表真实付费模型结果。

| 文件/证据 | 说明 |
|---|---|
| `v11-a-verification.png` | 实际客观验收和持久化证据 |
| `v11-b-recovery.png` | 实际 HTTP429 长等待后的暂停、恢复策略 |
| `v11-c-git-review.png` | 实际 Git 状态、Unified Diff、来源置信度 |
| `v11-d-project-tests.png` | 实际审批、Node TAP 输出、退出码和运行结果 |
| `history-load-earlier.png` / `history-paged.png` | 初始及加载更早后的真实滚动锚点 |
| `awb-v11-e-before-{browser,sql,write}.json/.log` 与 `awb-v11-e-final-{browser,sql,write}.json/.log` | 4 规模 ×3 次原始前后性能样本 |
| `awb-v11-e-final-check.log` / `awb-v11-e-final-e2e.log` | 完整 E 回归 |
| `awb-v11-f-macos-probe.log` / `awb-v11-f-linux-matrix.log` / `awb-v11-f-linux-check.log` | 实际系统诊断及失败关闭 |
| `awb-v11-F-isolation-matrix.json` / `awb-v11-F-isolation-matrix.json.filesystem.json` / `awb-v11-F-e2e.log` | F 本地平台观测与真实浏览器回归 |
| G 最终页面、性能、安全、CLI/生产、CI 日志 | `awb-v11-g-{install,check,eval,e2e,tablet,cache-benchmark,cli,production}.log`；`awb-v11-g-cache-benchmark.json`；`awb-v11-f-ci-matrix.json`；最终真实截图另附 |

## 9. 已知限制与后续

- 任务验收证明的是有限、客观、明确配置的条件，不等于自然语言目标自动完整合格。真实用户项目的业务验收依赖用户和测试设计。
- 安全恢复刻意保守，仅确认未进入外部副作用的有限场景自动重试；外部 exactly-once 不可保证，未知结果需人工核实。
- Git 原生变更归因不是所有 Shell/MCP/浏览器结果的归因引擎；测试脚本输出不是独立审计，不支持任意 CI 报告格式。
- 长会话真实读取改善，但 checkpoint 新建/提交和额外磁盘、写进程峰值内存增加；不牺牲原始历史或安全语义以掩盖成本。
- 当前没有平台已完成生产 OS 隔离全部正向验证，不把 Phase F 测试套件通过等同于可用生产沙箱。可信 Linux 宿主适用性、Mac/Windows 原生 helper/网络/资源/进程树仍有明确未测试或不支持边界。
- 不新增真实模型评测平台、排行榜、Teams、RAG、知识库、独立 Deep Research/DAG/调度器、在线 IDE、多租户或其他不在 v1.1 范围内的模块。
- 完成 G 后暂停，不自行合并 PR，不发布 Release，不继续 P1；等待用户验收。
