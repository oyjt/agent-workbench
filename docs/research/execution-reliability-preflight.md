# 执行可靠性与流式交互预审

基线 `2509152f0056f7f4a0ad81c3475fd1854067caa9`，独立分支 `fix/execution-reliability`。已核实 main、无开放 PR，前一轮累计预算与 length 自动续接已合并。本次复现不是用户实际 Run：没有获得用户 Run ID、模型/代理原始响应、实际 Preset 或日志，不读取用户数据库或凭据；以下只证明合成协议和代码缺口，不判断该用户截图一定源于某项服务故障。

## 实际复现

云端连接暂不可用，在 Mac 独立临时目录克隆精确 main、使用临时 HOME/cache/store 安装锁定依赖；Node 24.22.1、pnpm 11.25.0、官方 AI SDK 7.1.20。没有修改真实用户项目或系统配置。已有 `tests/chat-experience.test.ts` + 临时本地 HTTP/SSE 复现 2 文件 16/16 通过；临时诊断用例不提交，事件清单保存于验收证据。单独重跑 4/4：

| 合成场景 | 实际核心观测（毫秒，样本非性能承诺） |
| --- | --- |
| 慢首包，服务端刻意等待180ms | SDK start 10ms；start-step/首 text 224ms、第二 text 265ms、finish 279ms。没有正文之前不能说模型已生成内容。 |
| 仅实际 reasoning | reasoning-start/delta/end 10–11ms，未产生任何 text-delta；正常 stop 当前仍 complete。 |
| 工具 JSON 分片 | input-start 7ms、两次 delta 7/58ms、input-end 59ms、tool-call/result 60ms；实际合法参数执行一次，第二模型请求继续输出，finish 122ms。输入分片与执行边界可区分。 |
| 实际输入“实现一个小米汽车展示网页” | 本地 Provider 只发承诺一句及 stop，完整 usage；模型调用1、工具实际执行0、计划0、Verification unconfigured，基线 **返回 completed**。直接复现未交付却完成。 |

合成证据确认 SDK 能解析当前兼容协议中的分片正文、 reasoning、工具参数和真实用量；不能证明用户真实 Provider 曾发送这些事件，也不能判断真实反向代理是否缓冲。Web 的直接端到端和断线/刷新/停止将在阶段 B/E 以实际 Chromium 核验。

## 源码核对

| 位置 | 发现与边界 |
| --- | --- |
| `packages/core/src/providers/index.ts:9–30,83–99` | 官方 SDK Compatible includeUsage 已启用；真实能力仅来自模型配置/实际诊断，不按名称猜；现有 model-diagnostics 实际探针不等同实际工具执行。 |
| `agent/chat.ts:160–287,432–513`、`agent/index.ts:35–48`、`agent/deferred.ts` | Chat 仅网络工具、Agent 工具依权限/Preset/延迟发现，SDK 默认 tool choice，不强制调用。已记录实际发送的工具声明数量、manifest hash、标准 finishReason、用量；声明数不是实际调用数，现有 TTFT 是 SDK 首输出不是首正文；需补齐有证据的诊断。 |
| `agent/chat.ts:543–690`、`apps/server/src/chat.ts:980–1055` | core 真正转发 SDK text/reasoning/tool-input 等部件；已有隐私过滤、SSE、keepalive、断线不等于取消；无一般性丢包证据。 |
| `apps/web/app.tsx:629,683–702,2131–35`、`apps/web/components/chat/message.tsx:31–70,267–285`、`apps/web/lib/tool-presentation.ts` | busy&&!live 只显示通用“正在接收模型响应”；没有精确区分等待首事件/正文/推理/工具参数/执行。input-available 被标为执行中，但参数解析成功不证明真实执行；部分工具输入可能显示。可复用现有折叠消息和真实 timedTools 起止记录，安全隐去半截敏感参数。 |
| `agent/chat.ts:781–827`、`storage/index.ts:1388–1410` | stop 后，仅 answer-only 续接有未完成计划时才挡；正常非续接且无 Verification 可直接 complete。store.complete 仅核验已有配置验收与账本，无交付意图判断。由真实 fixture 复现。 |
| `storage/index.ts:823–839,1534–1593`、`agent/verification.ts`、`storage/artifacts.ts` | 实际新用户输入来源记录和 Agent/Chat 模式已持久；计划、不可随意修改的验收、原始 effect/产物版本、工作区文件/哈希、真实来源已经存在。可复用，不新建分类服务。已有产物、模型承诺、工具次数不能当成本次交付证据。 |
| `agent/chat.ts:109–136,297–329,703–775`、现有 store.autoContinue/claim/ledger | 同 Run 累计 Steps/Token/活跃时间、真实模型请求准入、length 最多2次、暂停与恢复所有权、未知效果阻断均已实现，保持不回退。 |

## 最小化改造方案

- A：复用实际 SDK V4 Provider 流与现有 model.started/model.finished 记录，补安全的首真实事件/首正文耗时、发送工具与实际调用/执行区分、无用量/无能力显示未知。保留 SDK 与有效权限/工具集，工具分片交给 SDK 完整校验。
- B：现有官方 UI SSE metadata 传递真实阶段，不用心跳声称模型活动；工具参数生成由 SDK 事件、真实执行由持久 tool timing；仅持久关键边界，不每 token 写 SQLite。普通问答仍流式回答，刷新/停止复用现有状态。
- C：从真实本轮 user provenance + 模式、明确执行动作和交付对象、明确仅文本/方案排除项及结构化计划/验收组合判断，意图不明确保守，不按单词/回答长度/工具次数判定。实际 HTML 产物或授权工作区同 Run 已改变文件、文档格式、真实来源及已有验收证据检查。计划未完成、只有承诺、不可证明交付时不 complete。无已执行未知/外部副作用、审批、取消、权限或预算阻碍时同 owner 最多一次安全补救事件和检查点同事务，原有 length 计数不重置；否则暂停/需核实。保留原始历史与批准/副作用账本，不自动同意工具。
- D：真实状态、原 Run Inspector、实际产物预览/下载/源码、安全 HTML 策略与现有恢复/放弃按钮；保持 Neutral 明暗布局，不新增配置或永久面板。
- E：原测试、既有模型/工具保护、实际 Hono/Chromium 小屏与桌面合成小米网页，实际文件/HTML Artifact、未完成、断线/刷新/取消和累计安全；不声称真实模型生成质量或动态 JS 已验证。

不新增依赖、数据库迁移、调度器、历史兼容、真实付费模型请求或 Release。若实际后续证据发现其他根因，仅按实证调整。

## 阶段 A 实证与改造

- 保留 SDK 7 当前兼容 Provider 的 `includeUsage:true`、实际 tools/activeTools 与权限过滤；不强制 tool choice。`model.started` 增加实际 SDK 请求中声明的工具数、最多 64 个安全工具名称和实际 SDK toolChoice 类型（未知为 null）；声明工具不代表供应商支持或执行。普通 Chat 无工具声明仍是合法回答。
- `model.finished` 增加 `firstEventMs`（从调用 Provider 到首个 SDK 解析事件，排除 stream-start、response-metadata、raw）、`firstTextMs`（首个非空正文增量），只在内存观察，不记录正文、推理或参数，不产生每个 token 的 SQLite 写入；仅推理/工具调用没有正文时保留 null。已有 `ttftMs` 仍表示 SDK 首个输出时间，而不是首正文时间；未正常结束的请求缺失结束指标仍为未知。
- `requestedToolCount`、`providerToolCount`、`invalidToolCount` 分别来自实际 SDK 返回的工具调用、供应商执行标记和无效参数标记；不得称作本地执行次数。实际执行以现有 `tool.execution.started/finished` 为准。结束原因沿用 SDK 标准化 finishReason，不落盘供应商原始错误或敏感元数据。
- 本地真实兼容 HTTP fixture 验证：35ms 分段延迟、两段 JSON 工具参数完整后仅执行一次、下一段正文实时返回、仅推理无正文、普通对话工具清单为空；本地合成验证不代表线上供应商模型表现，截图对应用户 Run 未取得。阶段 C 继续处理实际交付任务缺少工具或未完成，正常问答仍不强制工具。

## 阶段 C：真实交付与有限补救

- 只对实际本轮 Agent 用户明确提出的动作与交付对象执行守卫；普通聊天、方案、讲解、单纯输出源码/文本不强制工具。现有未完成计划与配置验收优先，原有用户消息位置、摘要和执行账本不变。
- 交付依据是本轮已确定的真实效果：可读产物当前版本及内容、经授权读取且与本轮文件变更摘要一致的工作区文件、实际网络结果与来源。HTML 检查真实非空结构及明确的本地 CSS/JS 引用是否存在/可读，不运行 JS、不访问额外网络、不证明视觉效果；文档检查实际格式。明确代码文件目标与变更路径绑定；不确定目标不冒充成功；明确测试请求须有实际验收或新鲜测试证据。明确 URL 须逐条有实际读取正文与来源；一般搜索来源不代表结论正确。
- 若缺少证据且没有既往效果、审批、子任务、原生供应商执行、未知副作用、权限/取消/预算阻碍，可在原 Run、原 owner 和累计预算下最多一次补救。事务持久化实际补救事件及合法 SDK 检查点，原 length 上限保持，不重放工具，不自动审批，不补造用户消息。仍缺证或存在阻碍时暂停；已完成外部效果但证据不足时同样暂停，不自动重试。
- 合成本地 HTTP Provider 复现“小米汽车展示网页”：承诺一句后触发同 Run 补救，必须真实审批才生成 HTML；SQLite 重开后实际产物验证通过。失败、先前产物、脚本空页、错误目标、文本请求、权限和预算场景均覆盖；URL 仅出现模型文本而无实际读取的旧测试改为预期暂停，保持原协议断言。无真实模型 API 请求；不能据此声称线上模型输出质量。
