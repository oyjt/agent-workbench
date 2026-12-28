# v1.1 Hardening 阶段 2：历史索引写入成本

## 1. 基线与边界

基线为已合并 v1.1 的 main `018d6da5e9d1a3206ad4d74340b857f000a5bac9`，E 阶段已实现 SQLite 真正范围读取，详见 [v11-e-history.md](v11-e-history.md)。本阶段不改变 schema 2、不新增表/列/索引/依赖，不改变模型原始 ModelMessage、原有确定性审批、effect ledger、Run 所有权、检查点与分支协议，不迁移/覆盖用户数据库，不引入 GET 全量重构兜底。用户原始历史仍按原有字节序列存储（包括 SDK 消息字段顺序）。

实际依据：主路径 `storage/index.ts` 原有 start/claim/waiting/checkpoint/pause/complete 在同一 SQLite BEGIN IMMEDIATE 权威事务内维护索引，在任何边界对全部累计历史重复 decode、合并、JSON 序列化、附件/输出引用哈希及 SQL 行级检查。已在 E 解决来源/引用/推理事件数百毫秒完整重投影，本轮仅处理普通 Run 写边界。

## 2. 仅在证明成立时使用增量尾部

1. **Start**：刚在同一权威事务从真实已提交历史读取出的 canonical 前缀已知，不从内存跨事务缓存或外部请求猜测。可证明当前新轮首个真实用户边界时，使用 SQL `INSERT … SELECT` 从 committed 视图批量复制相同会话的 meta、entry、output，保持同一 ordinal、游标及输出引用。只投影新轮 suffix；普通 start 首轮仍为真实新用户。在同一创建事务的既有 run.started 内部事件保存真实会话/Run 及原始前缀数量、原始持久化 JSON 字节和 SDK canonical JSON 字节两个 SHA-256 摘要；不新增持久表或缓存，不把摘要给前端。
2. **检查点、claim、wait、pause**：基于当前持久化 `sessions.messages` 的数组长度、精确原始 JSON 字节比较。若该 Run 的内部创建证明绑定会话、Run、数量且当前原始存储摘要一致，则可对新检查点的前缀按精确 canonical JSON 字节 SHA-256 证明；原始摘要不一致时完整写回退。既有 schema2 活动 Run 没有证明，或 canonical 证明无效，则用与原全量投影完全相同的 `decodeMessages` 解码真实已提交原文后再次严格比较 canonical JSON 字节；**不是任意对象字段顺序无关的结构比较**。任意工具输出对象键顺序、内容、provider metadata、消息计数或原始前缀无法证明时保守走原有完整写投影。
3. **显示前缀证明**：当前 committed 物理行数与 meta.total 一致、ordinal 不越界、无 dirty hash；已有活动视图则 SQL 左连接逐前缀哈希比较，缺失/dirty/不一致即不使用增量。这个 SQL 比较仍读取有界于前缀长度的索引元数据，不将 10k 行哈希数组或累计原始消息带入 JS。推理时长事件如果修改历史行，其 dirty 流程保留，不跳过必要重投影。
4. **工具、审批及来源**：suffix 必须由真实可见用户开启（可在前含识别到的只读上下文 marker），不能包含跨前缀审批 response；按 suffix 内真实 request/response 顺序校验。历史来源组的结束原始消息位置必须位于前缀内，当前组真实用户位置及检查点范围必须位于 suffix。上一轮独立来源占位和重复文字的引用归属保持原 projector 语义。在原 `projectHistory` 中使用真实原始消息索引和推理 ordinal offset，现有 locator、cursor、output ref、attachment、文件写参数脱敏、question identity 完全共用原逻辑；有歧义即原有完整写路径。
5. **Complete**：仍先验证 Run 所有权、任务验收及未知 effect 等原逻辑；同一权威事务内，在原始 sessions.messages 被覆盖前用旧真实前缀完成证明，直接将最终 suffix 写入 committed 视图，并只写 suffix 的原始用户问题键。更新真实原始历史、完成状态/事件和删除活动视图全部仍在同一事务，未经过审批/Run 的其他写路径不受改变。失去证明时全量 committed 投影，绝不错误提升活动视图或旧结果。

代码：`packages/core/src/storage/history-index.ts` 共用完整/增量投影写入，`packages/core/src/storage/index.ts` 权威写事务接入；无 schema 变化。新旧已有 schema2 均可使用，旧活动 Run 只在证明通过时走快路径。内部摘要只存在应用的写一次 Run-start 事件，`events()` 公开接口明确删除这个内部字段而保留原事件 ID 和用户原有字段。它不是权限/副作用凭据，也不是抵抗可任意直接修改 SQLite 的对抗性用户的密码学签名：信任本地 SQLite 和应用写入契约，外部攻击者若能同时伪造合法事件摘要和数据库不能靠此检测。无单独前缀指纹表、状态缓存或全局并发状态。

**限制**：仍存储完整权威 ModelMessage JSON，真实已提交原始 JSON 在检查点写边界仍传到 JS 计算摘要（不是 GET），原有校验、JSON serialization、SQLite 持久化及副作用检查仍可能随长度增长；start SQL clone 仍复制活动前缀真实行，物理数据库写行数没有凭空减少。未引入共享历史 overlay、迁移/回填或完整模型历史按块持久化。完整写 fallback 是明确安全边界，不宣称所有异常 checkpoint 都更快。

## 3. 专项与实测方法

Node22.23.2 / SQLite3.51.3 / Chromium158.0.8127.0，Linux6.18.64 x64、9逻辑 CPU、9.73GiB内存、1440×900。基线从 exact main 独立克隆，冻结 lockfile 相同、复制已冻结安装的精确依赖并验证 workspace links 指向克隆内源码；不是该克隆重新联网安装。最终工作树包含已完成阶段 1 和本阶段 2，真实生产 Web 构建；4 规模 100/1k/5k/10k，各三次同 fixture、相同脚本、隔离真实 SQLite/Hono/Chromium、无用户文件/真实模型付费调用，单独连续运行，避免相互争用 CPU。中位数报告时延、CPU、内存及响应体等；每次完整样本在 JSON 保留，未剔除慢样本。

`benchmarks/history-write-benchmark.ts`、`history-sql-benchmark.ts`、`history-benchmark.ts` 使用版本已提交的同一脚本；额外独立 diagnostic-only 脚本 `awb-v11-hardening-write-sql-diagnostic.mjs` 在同一真实 AppStore 流程统计实际 StatementSync 调用、结果行和 `run().changes` 直接变化行，不混入计时、不是物理页读写、未计 SQLite cascade 行。

新 `tests/history-incremental.test.ts` 5/5 已通过：真实 10k 正常快路径与完整旧参考投影相同；旧游标、惰性工具结果、重复文本、附件、分支问题键；独立来源占位+隐藏上下文、重复 call/approval、改写和恢复原始前缀触发回退；任意输出对象字段顺序改变时旧引用拒绝、真实同文引用分离、schema2 重新打开及历史 timing dirty 回退；实际子进程在开始/提交事务内退出后重启、第二连接所有权拒绝、人工 SQLite abort 中断 committed 插入后原始会话、活动视图、Run 事件、问题键保持事务一致。额外证明测试覆盖已有旧事件缺失、验证摘要修改后保守回退、公开事件不泄露内部摘要以及同长度 provider metadata 修改拒绝复用。真实专项 typecheck + 7 文件 /25 tests 通过。

## 4. 实际写入数据（前 → 后，中位数）

| 原始消息量 | 初始化 seed ms | start ms | checkpoint ms | 后续 checkpoint ms | complete ms |
|---:|---:|---:|---:|---:|---:|---:|
| 100 | 24.76 → 21.80 | 12.96 → 9.35 | 10.23 → 4.02 | 6.38 → 4.50 | 9.31 → 2.93 |
| 1,000 | 115.60 → 87.37 | 75.13 → 50.53 | 48.52 → 22.46 | 54.23 → 26.95 | 64.47 → 20.14 |
| 5,000 | 389.78 → 350.10 | 359.15 → 235.56 | 224.52 → 101.86 | 210.22 → 104.72 | 280.83 → 119.88 |
| 10,000 | 748.18 → 600.34 | 748.06 → 443.17 | 411.55 → 230.61 | 425.10 → 222.63 | 570.84 → 268.84 |

| 原始消息量 | 写入进程最大 RSS KiB | DB 关闭后字节 | 推理时长事件 ms | 来源事件 ms | 引用事件 ms |
|---:|---:|---:|---:|---:|---:|---:|
| 100 | 131,216 → 128,828 | 987,136 → 987,136 | 0.27 → 0.29 | 1.12 → 1.01 | 0.92 → 0.88 |
| 1,000 | 198,308 → 174,760 | 7,184,384 → 7,118,848 | 0.58 → 0.42 | 1.31 → 1.24 | 1.12 → 1 |
| 5,000 | 332,712 → 250,364 | 35,176,448 → 35,188,736 | 5.46 → 3.18 | 3.52 → 3.10 | 2.64 → 2.45 |
| 10,000 | 387,064 → 378,116 | 69,783,552 → 70,180,864 | 6.37 → 6.74 | 6.73 → 6.59 | 6.59 → 5.80 |

10k 的 start 下降约40.8%，首次 checkpoint 44.0%，后续 checkpoint 47.6%，complete 52.9%。首次优化仅使用严格 canonical 比较，10k checkpoint 实测381.87ms；追加同一权威事务创建的双摘要证明后降至230.61ms，保守旧 Run 降级仍保留。初次优化 start424.54ms 与最终443.17ms 亦如实保留。10k 写入峰值 RSS 387,064 → 378,116KiB，关闭后文件 69,783,552 → 70,180,864B；其他事件时延/小规模指标波动见表。不能将所有 CPU、内存或体积指标宣称普遍改善。

| 10k 真实写路径 | 索引 SQL 执行数 | JS materialized 索引结果行 | 直接变化行 | 旧行 hash 返回 JS 的数量 |
|---|---:|---:|---:|---:|
| start | 18,005 → 11 | 0 → 2 | 10,002 → 10,003 | 0 → 0 |
| checkpoint | 7 → 11 | 9,001 → 4 | 3 → 3 | 9,001 → 1 |
| finalCheckpoint | 9 → 13 | 9,003 → 6 | 4 → 4 | 9,003 → 3 |
| complete | 14 → 18 | 13,000 → 3 | 7 → 7 | 9,000 → 0 |

start 逐行 SQL 变批量 SQL，虽 SQL 次数显著下降而真实直接变化行略增（额外 meta 写）；checkpoint/complete 从全量 hash/用户问题键获取缩小到实际尾部，新增少数前缀证明 SQL 查询。SQL 内部仍扫描前缀元数据。摘要证明在 10k checkpoint/complete 每次新增一次已提交原始 JSON 的读取，合成 fixture 的已提交前缀为 7,944,686B（实际 SQL 诊断该语句返回一行）；这是写侧验证成本，不是 GET 回退或全展示重建。以上结果行/变化行不能当作物理 I/O 或内部扫描行数。

## 5. 真正读取和浏览器回归

| 原始消息数 | 首屏 Hono wall ms | 首屏 CPU ms | 读取进程峰值 RSS KiB | 原始累计 JSON bytes |
|---:|---:|---:|---:|---:|---:|
| 100 | 8.43 → 8.10 | 8.54 → 8.13 | 175,824 → 171,240 | 0 → 0 |
| 1,000 | 8.70 → 9.54 | 8.73 → 9.57 | 176,456 → 177,640 | 0 → 0 |
| 5,000 | 15.34 → 12.06 | 15.39 → 12.09 | 177,932 → 177,804 | 0 → 0 |
| 10,000 | 19.69 → 17.56 | 19.73 → 17.65 | 178,436 → 180,036 | 0 → 0 |

10k 其他读取路径 wall（毫秒）：older 3.63 → 4.44；after 3.13 → 3.67；searchListing 11 → 11.09；locate 3.31 → 3.04；query 9.57 → 9.54；output 2.96 → 3.31；attachments 10.11 → 8.31。所有八类路径相同规模 HTTP 响应体积一致，既有 SQLite 范围查询和 lazy output 回归无累计原始 JSON 读取。

| 消息数 | Chromium 最新消息可见 ms | 更早页 ms | 搜索结果 ms | 旧消息定位 ms | 初始 API bytes | 锚点偏移 px（前后相同） |
|---:|---:|---:|---:|---:|---:|---:|
| 100 | 254.37 → 287.50 | 139.22 → 139.47 | 246.85 → 346.80 | 113.23 → 90.94 | 21,135 | -0.44 |
| 1,000 | 247.23 → 239.45 | 139.33 → 138.73 | 340.98 → 339.64 | 164.82 → 137.52 | 22,552 | 0.06 |
| 5,000 | 262.68 → 275.44 | 138.63 → 152.43 | 341.01 → 354.96 | 162.29 → 158.03 | 23,983 | 0.06 |
| 10,000 | 290.16 → 342.09 | 138.69 → 164.76 | 363.16 → 370.85 | 158.49 → 215.11 | 24,851 | 0.06 |

浏览器四规模前后均初始50条、消息区域1043 DOM、6 API/25总请求，滚动偏移稳定在1px内。10k 首见 290.16 → 342.09ms、定位 158.49 → 215.11ms；10k 滚动 P95 17.70 → 17.20ms。此任务写边界优化，既有读取行为不发生功能变化，不把浏览器实测波动冒称全面提速。

完整原始证据：awb-v11-hardening-before-{write,sql,browser,write-sql}.json/.log、awb-v11-hardening-after-{write,sql,browser,write-sql}.json/.log 与第一次实现的 .initial 原始文件、真实 diagnostic-only 脚本；均离线合成 fixture，不将临时用户历史、DB 或输出提交仓库。

## 6. 独立阶段验收

- 最终 pnpm check：exit 0，224 个文件 format check、TypeScript、Lint、Vitest 48 文件 /177 项、Web/生产构建全部通过。
- 最终 pnpm test:e2e：真实 Chromium 60/60（2.9 分钟，exit 0），包括历史分页/滚动锚点、真实搜索、大工具输出懒读、会话分支及模型切换、附件、审批、恢复、外部副作用、待发送队列、Git、真实项目测试、MCP/Skills 与 Artifact 功能。真实截图 history-load-earlier.png / history-paged.png 可核实同一条消息锚点保持。
- 最终独立完整性能、诊断脚本均 exit 0。所有测量来自隔离临时合成数据与本地真实入口，不请求实际商业模型。
- 原始检查日志 awb-v11-hardening-stage2-check.log / awb-v11-hardening-stage2-e2e.log；专项 awb-v11-hardening-stage2-focused.log。阶段证据由最终验收包提供。
