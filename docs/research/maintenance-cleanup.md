# Agent Workbench 维护精简报告

## 基线与范围

实际 Git fetch 确认最新 main 为 `d6ca391ab5792e29e7686aaed3c1f826668403ff`（PR #18 已合并，shadcn UI 更新是当前基线），tree `a372173e933afce6a685ee478310e0a5ab4bc275`。在独立 `feature/simplify-maintenance` 分支实施，不修改既有 PR、不改生产 UI、不合并或发 Release。保留 AI SDK 7、Node engines >=22.18.0、本地 .nvmrc 22.23.2、安全部署建议、SQLite schema2、原始历史/审批/副作用账本。历史审计与性能报告是当时真实证据，不重写。

## CI 精简

- 常规矩阵由 5 个版本 + 1 个历史候选探针缩为 3 个版本：22.18.0（功能最低版本）、24.x、26.x。22.13.0 已确认不支持默认原生 TS，不再重复探测；22.23.2/22.24.0 不重复跑套件。
- Node 24.x 只跑一次真实 Chromium E2E 和一次独立确定性 Eval；一般 `pnpm test` 排除 Eval 文件以杜绝重复执行，但 `pnpm eval` 完整保留。每个矩阵仍安装冻结依赖并执行 `pnpm check`，核心安全/SQLite/恢复回归均保留。
- 从常规 CI 移除每次缓存 benchmark；手工 `pnpm benchmark` 和长会话真实性能脚本保留。
- 独立 Linux 严格隔离工作流保留，使用 Node22.18.0，真实可信 Bubblewrap/隔离条件与 fail-closed 不变。普通 CI 仍记录实际负向/正向矩阵。部署需使用最新安全补丁，不以功能兼容代替安全推荐。

## 测试删除与合并（只移除重复、保留独立核心证据）

最新 main 实际 CI Node22.23.2 为 48 文件/180（含 Eval 9），E2E 基线62。第一轮 47 文件/174（普通46文件/165与独立Eval9）、E2E59；按能力/风险复核第二轮，最终实际 46 文件/163（普通45文件/154与独立 Eval9）、E2E54。Eval 独立执行不算删除。

| 清理测试 | 删除/合并理由与保留覆盖 |
|---|---|
| agent.test：官方 Agent 时间工具 SDK mock 演示 | 已有同文件真实 CLI pnpm chat 多轮时间工具和 Eval；保留配置/URL真实拒绝，去掉通用 typeof 实例断言 |
| storage.test：独立进程在副作用执行与结果记账间退出 | 与 recovery.test 同一真实 storage-crash fixture；合入独立的 claimEffect 拒绝/abandon→idle，保留 run.test 不同崩溃窗口 |
| policy.test：Bubblewrap 自检失败不回退 | 由专用 os-isolation 真实 Workspace 和严格矩阵完整覆盖，保留 policy 路径拒绝测试 |
| sessions.test：旧库拒绝及原文件不清空 | 重复 history-sql-semantics v1 原字节不变验证，保留一个明确安全拒绝；不提供迁移 |
| history-page.test 整文件：分页/追加游标/跨会话/权威历史 | 合入 history-sql-semantics：同原文跨会话拒绝、双向页、q、50/total/附件、分支隐藏敏感参数、追加权威不变；10k真实增量和真实 SQL范围仍保留 |
| limits.test：默认/指定/auto 单独 SDK mock | 实际预算流程保留 runLimits，provider HTTP真实验证32768、65536、undefined到实际 max_tokens |
| E2E shadcn-ui.spec 两项 | 第三方 Radix 自身行为、data-slot、Portal、精确尺寸非业务。真实空值继承合入 presets，诊断选项及付费确认合入 model-diagnostics |
| E2E workbench 移动端计划独立项 | 合入 v11-layout 真实刷新计划持久化，final-design 手机 sheet/可用性仍覆盖 |
| 其他 E2E 微断言 | final-design 固定宽高，ui-refinement ghost/data state/像素间距，重复发送状态去重。保留手机无横溢、关键状态和真实主题安全值等独立业务验证 |
| context-observation.test 两项→一项；E2E未知窗口/超窗独立展示两项删除 | 保留各估算分项、未知 null、真实超限比率；真实 E2E 一般请求估算/供应商用量区分与手动压缩保持，去掉视觉阈值 |
| composer-shortcuts.test 两项/整文件 | 由5项真实浏览器精确光标、引用、IME、异步取消、斜杠与未知命令提供更有价值的业务验证 |
| run-timeline 展示标签映射 | 去掉纯文案/颜色映射；真实跨 Run 排除、权威 ID 去重和排序保留 |
| artifact-preview 扩展名映射 | JSON/CSV/代码围栏等手写解析风险和真实 HTML/SVG 无权限 iframe/CSP/加载拒绝测试保留 |
| session-search 字面 Unicode 单项 | emoji UTF-16、换行、转义标点字面和非匹配合入真实 Hono 搜索 |
| harness-core 静态排序与 BasicAgent wrapper mock 两项 | 真实 Anthropic HTTP 追加两轮并反转配置输入、比较实际 system/tools 和历史，保留 OpenAI/Compatible cache wire；动态上下文由 extensions 真实流程覆盖 |
| workbench-center 简单任务索引和工具耗时统计两项 | 真实运行/后台job筛选、隐藏参数合入 Hono；保留真实 SDK 耗时、未知用量不伪造、所有独立审批/拒绝/异常/副作用及死 PID/no-replay 行为 |
| extensions 预设重复项 | research deny 合入真实 presets openEnvironment，workspace planning 权限保留原测试 |
| workbench-center E2E 两项 | 跨会话实际记忆搜索/确认删除合入记忆 CAS；任务筛选/聚焦权威审批及输入禁用合入真实全局提醒审批，不自动执行；实际时间统计已有真实 SDK 测试 |
| workbench E2E 单独新会话模型选择刷新 | 合入真实新模型与工作区配置、启动会话后刷新核实绑定，模型切换分支及预设另有真实业务验证 |


保留的独立回归覆盖真实模型流/Provider 协议/工具调用、权限/审批/拒绝、停止/暂停/恢复、未知外部副作用和真实进程退出多个窗口、SQLite 原子性/跨连接/真实历史和增量索引、SSRF/Worker/沙箱、安全文档与产物、会话/搜索/分支及真实关键 Web 交互。数量不是淘汰配额，未来按必要性和实际风险新增。

## 源码清理

| 清理项 | 证据与保留边界 |
|---|---|
| 删除 apps/server/src/history-page.ts | 旧全量 JS paginator/output reader 已无调用，实际 Hono 使用 SQLite history-index 范围查询，不回退全量 |
| 删除 apps/server/src/search-history.ts 和 chat.ts visibleHistory 重导出 | 唯一调用方为测试，直接使用 Core history-projection；运行时不变 |
| 删除 storage/session-search.ts 的 sessionSearchMatch | 无调用的旧全量搜索，实际 SQL 选择匹配后用 searchEntryMatch |
| 删除 config/search.ts 的 migrateSearchSettings | 当前只支持 none/native；旧 tavily/searxng 不静默转换，Zod 明确拒绝未知设置，用户自行更新合法配置，无自动迁移、无擅自扩大联网权限 |
| 不再针对缺失/无效 Run-start 证明重复 canonical 比对 | raw 字节完全相等或有效、完整绑定的证明才允许现有增量路径；raw 不一致且证据不足完整写投影，保持事务、原始历史和安全等价，旧库不自动迁移/清理 |
| 私有 core exports 收敛 | agent/cache、tools/safe-files、workspace/process 无外部引用的子路径取消；实际内部使用留存。移除未调用 instructions 和 messageSearchLocator 重导出；第二轮替换唯一演示测试后，无生产、文档或 benchmark 调用的 createBasicAgent 便捷 wrapper 与根 barrel 对应导出也删除（统一调用 createAgent）。仅在同文件引用的声明不再 export：ExecutionConfig、cacheConfigSchema、cacheConfig、ChatResult、contextArchiveTool、contextChange、DEFAULT_MAX_OUTPUT_TOKENS、TokenPrices、instructions、modelCatalogSchema、AgentPreset、attributeGitChanges、WorkspaceMode、IsolationProbeResult、gitFingerprint（按最终源码实际声明核对）。保留公开扩展/协议/CLI 管道及真实依赖 |

不删 schema2 旧格式拒绝（防误用/数据破坏，此非兼容迁移），不删完整写事务安全回退（处理当前不可证明边界，不是旧版兼容），不删 Vercel provider compatible、现行 PDF.js legacy build 官方入口、主题/模型配置、真实 CLI/Web 入口及当前使用的 Skill/MCP。无依赖盲目升级/降级。无未合并 #18 冲突，因为实际基线已经包含 #18。

## 实际验收

第一轮实际冻结安装、check 46文件165/165、独立 Eval9/9、Chromium59/59；第二轮非E2E专项8文件25/25。最终实际 Node22.23.2 冻结安装、格式234文件、两套 TypeScript、Lint、pnpm check（45文件154/154、构建）全部 exit0；独立 Eval9/9；真实 Chromium54/54（2.4m），不调用付费模型。相对 main，源代码与 workspace exports 净减122行，测试净减764行（包括E2E净减265行），合计净减886行。测试文件删3个，案例180→163（含Eval），62→54，普通CI 6→3 job；独立 Linux严格 job仍保留，早期精简提交实际成功（[52464261690](https://github.com/oyjt/agent-workbench/actions/runs/52464261690)）。最终 PR 与最新 GitHub Actions 结果以实际记录为准，不提前声明远端全部通过。
