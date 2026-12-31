# S3：SQLite 已完成 Run 快照共享的设计与隔离验证（仅建议）

## 结论

**保留现有 schema2 和线上行为，本阶段不实施。** 原先阶段 A 已通过真实 AppStore 证明，20/100/300 次顺序对话的完整 completed Run 快照逻辑数据达 219890/5287450/47272350 字节，相对当前会话历史分别 10.50/50.50/150.50 倍。S3 使用独立 SQLite 最小模型，证明不可变前缀节点可以将累计快照空间从近二次增长变为近线性增长，但朴素写入反而变慢；仅证明可行性，不证明可直接替换 AppStore。需要另行确认数据格式、授权域、删除生命周期、增量写入策略后再实施，也可能因总体成本不值得而延期。

审查基线：原 main `269d4973adf5072abf80574669b01bcee1131f5c`，S2 本地已提交 `90ad5d3` 后开展 PoC。Node 22.23.2、SQLite 3.51.3。所有数据为临时合成数据，未读取或改写真实数据目录、生产数据库、源码、依赖，不涉及模型请求。

## 现有真实读写边界

以下均为 `packages/core/src/storage/index.ts`；对应基线可从 [固定源码](https://github.com/oyjt/agent-workbench/blob/269d4973adf5072abf80574669b01bcee1131f5c/packages/core/src/storage/index.ts) 核对：

- 137–145：`decodeMessages/decode` 使用现有 ModelMessage 校验。190–203：同步 BEGIN IMMEDIATE/COMMIT/ROLLBACK。
- 204–282：当前展示投影读取已提交 JSON 与当前运行 JSON；起始事件保存前缀证明；不能证明时仍按原有完整输入重建派生投影。不是 completed 快照读取优化。
- 391、539、657：会话复制/分支/导入事务写入 sessions.messages；675–694：读取已提交历史、活动状态优先。它们必须保留现有模型历史、分支切点、原始前缀证明。
- 714–722：activeRow/activeHeader 分别为恢复读取和轻量状态；仅运行、待审批、暂停、需核实。851–887：start 从已提交消息创建完整 active 快照，事件包含历史证明。
- 891–1040：claim/resume 从活动行恢复，检查进程所有权、旧尝试和审批，原子写入审批响应及运行新尝试。
- 1109、1239、1438：续接、请求或工具落地、待审批的活动原文更新；1592：pause 检查不确定与孤儿 effect；1636：checkpoint 权威原文；2358–2385：工具结果归档验证真实活动调用和返回。都不改。
- 1524–1567：complete 同事务验证所有者/尝试、任务验收、审批、未知或孤儿 effect、运行中 tool/model；随后提交 Run、Git 状态、完成事件、派生索引和 Session 原文。这是唯一拟议写入替换点。若保存完整快照失败则不能生成终态。
- 1616–1629：abandon 标记不确定 effect 后保留 Run 原文；不压缩。1904–1920：历史运行列表只读 metadata，事件、审批及模型用量读取与快照内容不同。schema.ts 58–119 的审批、模型调用、上下文、事件、产物、effects 等均保留现有 FK。
- 全仓 grep `chat_runs.messages`（同时检查 SELECT *）发现非 storage/index 的 `chat_runs` 读取主要是状态、时序、scope、任务中心和关联，不是 completed 原始消息。不能因为当前无普通 UI 读取旧 Run 原文就删历史；诊断、未来回放、恢复语义需保全。现有 API/UI 不新增快照读入口。
- context_snapshots 与 context_archives 另有明确业务角色，不改；sessions.messages 权威原文保留，不把 history_entries 展示投影当成模型数据。

## 备选格式及最小安全边界

仅新成功完成 Run 可以持有不可变快照根；所有非完成状态仍持有完整现有 JSON。一个节点记录授权域、前一节点 ID、深度、JSON.stringify(单条消息) 字节，ID 为 SHA256(完整编码的 [parent,body])；共享完全相同前缀，发生分支即写新后缀。禁止通过 JSON canonicalize、按字段排序、文本提取、删除 providerOptions/providerMetadata 来去重。输入消息仍需走现有 schema，需以原始生产保存语义作逐字节对比，不接受 hash 相同即省略校验：同 ID 存在必须核验 parent/depth/bytes；读取核验链深度、完整长度、逐节点 hash、最终原始数组 hash，异常 fail closed。空数组作为专门表示或继续原样存储；PoC 未实现空完成。

根句柄归属 Run 与 session，查阅先过真实授权检查，不允许通过 hash 查询其他会话；生产域至少由 workspace/scope/safety/service 边界确定，跨 session 共享仅在明确合法的分支关系及相同安全域内，模型切换可能使数据不得共享。PoC 中手工指定共同域，只验证 session ownership 拒绝，不实现真实权限规则。实际 schema 需约束根且验证同域，禁止引用可变行。节点不可更新；删除需单独设计：避免跨授权域共享导致数据残留、级联误删、悬空根及历史证据丢失。PoC 不做 GC，不允许以迁移、VACUUM、后台重写或删除历史来达到数字。对真实用户主动删除会话的生命周期尚需设计与验证，因此生产阻塞。

建议优先测试 O(delta) append：仅当现有运行开始前缀证明与真实当前原文一致、前一可用根与该 prefix 明确绑定、canonical/raw 语义得到证明，验证成功后在同一 complete 事务新增后缀，否则完整安全写入或不压缩。PoC 尚未实现优化：每次重新 hash 整个 prefix 并检查每条旧记录，空间收益已证，CPU/SQL 调用成本不可忽略。避免引入无界递归或长事务、避免投影漂移、保存出错回滚、不改变 active_run 单执行者。可研究有界批次 chunk，但会影响小消息共享、随机访问、branch 切点及重建，不能仅凭纸面选型。

生产格式方案必须另行确认：现存 schema2 的 chat_runs.messages NOT NULL 与消息读取假设，不可直接塞指针伪装消息；若新格式版本，按项目原则显式拒绝旧库、保留原库，用户自己选择新目录，不静默转换。是否采用新增约束/表而仍保留原格式，必须先证明现有数据不变、所有旧/新读取者安全 fail closed、恢复及删除路径一致。当前 S3 不新增表到生产、不改 user_version、不改默认目录、不迁移、不删数据。此设计建议不是实现授权。

## 真实隔离实测

`s3-poc.mjs` 创建临时 SQLite 文件，采用 WAL + synchronous=FULL，full 与 chain 使用同一最小 schema 和相同输入、同样每轮 start/complete 两事务。full 保存完整 Run 原文；chain 仅在 complete 保存不可变根，Session 当前整段原文与 active 快照相同。无真实 Agent SDK/生产 AppStore/完整 30 表投影/网络或付费模型。每规模各一次写入，最后一 Run 11 次取回与 JSON 一致性断言，取中位数；正常 close 之后实测文件尺寸，重新打开断言首/末历史一致。逻辑字节为 Run 原文、根 hash/count 和节点 body/hash/parent/domain/depth 之和（不含当前 Session 原文、索引及固定 DB schema 元数据）。文件尺寸包括当前 Session 原文、SQLite 页与 freelist 及合成事件表；非实际全 AppStore 文件大小。

| Run 数 | 完整快照逻辑 B | 前缀共享逻辑 B | 完整 DB B | 共享 DB B | 完整写 ms / 共享写 ms | 完整读 ms / 共享读 ms |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
|20|249200|32051|352256|200704|12.98 / 12.07|0.121 / 0.497|
|100|6005285|160696|6381568|847872|112.70 / 223.18|0.607 / 2.709|
|300|53816985|483296|54910976|2461696|680.40 / 1937.14|1.769 / 7.244|

100→300：完整逻辑 8.96×，共享 3.01×；实际文件 8.60×/2.90×。300 Run 时逻辑约减少99.1%，文件约减少95.5%；共享写入却慢2.85×，末轮重建慢4.09×。包含 SHA 校验与最终 JSON 比较，读中位数非纯 SQL。未测多并发真实浏览器、P95、CPU/RSS、真实 provider/生产投影。正确结论仅是 S3 空间假设成立、写/读成本必须优化后再评审，不宣称生产性能提升。

真实断言全部通过：
1. 分支共享相同前缀、不同后缀，旧根 ID 和旧 Run 原始 JSON 不变，节点 UPDATE 拒绝；限定 session 的读取拒绝错误 session。
2. 精确保留原始 JSON（含 Unicode、换行、签名、加密推理字段、provider metadata、工具调用 ID 与成对结果、0），没有重排字段或重放工具。模拟独立 approval/effect 账本保留。
3. 同时存在不确定 effect 与未消费 approval 时 complete 被拒绝，该 active 状态保留。此 fixture 不是现有 AppStore 安全回归，真实两种条件拆开、owner/attempt CAS、effect orphan 检测均须继续现有生产逻辑。
4. 真实独立 Node 子进程，在 BEGIN IMMEDIATE 内写根、Run、Session、event 后报告 READY，父进程发送 SIGKILL，reopen 验证 active checkpoint、Session 原文、已记录 approval/effect receipt 与未完成事件状态仍一致。再次从同一库在 COMMIT 后 READY，父进程 SIGKILL；reopen 验证已完成根可重建、session 同步、仅一条完成事件、已消费审批及 receipt 保存、PRAGMA integrity_check=ok。另一次独立补强测试 S3_PROOF_ONLY=1 使用唯一新后缀，断言提交前 kill 节点数量保持原值、提交后新增恰好一个节点；实测通过，见 s3-crash-proof.json/log。这里验证 SQLite 事务原子性，不保证外部副作用 exactly-once、系统断电或真实恢复器。
5. 以上均无模拟计时，SIGKILL 两次为真实进程退出。日志为 Node 实验性 SQLite 提示。完整原始 JSON、脚本、标准错误日志与本报告一并提供。

## 后续验收门槛（待具体方案确认）

- 真实 AppStore 基线分别测新/旧格式 20/100/300 顺序轮和 100/1000/10000 消息，3 次以上同机重复，写 start/checkpoint/complete、重建、RSS/CPU、SQLite 实际 WAL/db、读取 P50/P95，要求避免新增的朴素扫描且无明显写入回退。
- 以原始保存值逐字节重建，真实 SDK 格式包含 provider reasoning/signature、opaque tool IDs、完整 tool-call/result、审批消息、compact/context archive、消息编辑/重试/分支/换模型，加上深层和空边界。现有历史读/展示索引/审批账本不变。
- 真进程终止覆盖新节点写入前、生成根、Run 更新/event/投影/会话提交之间、COMMIT 后；持有 owner/attempt 及副作用不确定时不得声明成功，恢复不重放。故障注入缺节点/hash/外域/非法链/超限必须安全拒绝，不能补造消息。
- 权限及删除生命周期（包括父分支删除、其他 scope、工作区隔离、真实用户删除语义）先有批准的明确设计，禁止遗留可访问内容或遗失合法证据。
- 若无法实现有界开销、精确语义、独立 schema 决策与安全说明，不上生产；保留现有架构、现有 schema2 以及所有安全/核心回归。
