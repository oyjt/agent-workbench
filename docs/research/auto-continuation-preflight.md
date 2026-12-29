# 自动续接改造预审（阶段 0）

基线：`be3d778238df4eaec0846aff11cf3a7622a2e8b1`，独立分支 `fix/agent-auto-continuation`。本次只使用本地合成模型和临时库；没有取得用户实际 Run ID 或运行记录，不能判定用户每次暂停均因 length。

## 实际现状

| 位置 | 核实事实 | 处理 |
| --- | --- | --- |
| `packages/core/src/agent/limits.ts:4–31`、`agent/index.ts:43–49`、`config/index.ts:154–160` | 32768 是默认单请求输出上限，可被用户模型配置覆盖；200000 是累计已报告 tokens 默认上限，8 步及 180 秒为默认执行资源限制 | 保留默认，按剩余资源约束请求 |
| `agent/chat.ts:108–119,290–355,519–588` | 对 SDK 标准 length 显式保存完整 responseMessages 并暂停；stop 才进入验收。usage 缺失按零、step/timeout 随手动进入 streamChat 重置 | 同一所有者迭代、可信 finish 分类；累计预算；无 usage 保守 |
| `storage/index.ts:802–899,1027–1042,1189–1283` | claim 事务检测进程存活、审批、未知/孤儿 effect；length 手动续写已有隐藏上下文及禁工具机制；检查点确保只由所有者写；16 attempt 总上限 | 不 pause/claim 自动循环，不创建新 Run；已有事务新增续接事件与检查点原子记录，最多2次 |
| `tools/effect-guard.ts`、`storage/index.ts:1262–1283` | 现有 effect cache 按调用 ID/hash 保证同一调用复用，不保证新 ID 不重复副作用；人工审批恢复有 consumed-approval 例外 | 自动续接严格检查真实配对 tool result；未知执行、孤儿、审批优先人工 |
| `agent/context-snapshot.ts`、`agent/context.ts` | 已有手动 Compact 的安全归档、读取权限与字符预算，活动 Run 不直接修改已提交历史 | 复用既有合法投影；无法安全压缩明确暂停 |
| `agent/metrics.ts`、`storage/index.ts:1451–1486,1658–1805` | 原意为每次模型调用记录；阶段 B 实证发现 SDK ID 重用导致旧代码漏记；429 拒绝另有记录；estimatedCostUsd 是估算指标，无独立费用预算配置。output tokens 已含 reasoning | 不重复加 reasoning；不虚构费用硬上限；累计 steps/实际请求和未知消耗 |
| `apps/server/src/chat.ts:980–1040`、`apps/web/app.tsx:574–725,1240` | 当前 SSE 单所有者，断开只脱离传输；Web 现有停止/恢复、权威状态与运行详情。历史投影隐藏内部续写标记 | 保持一条 stream、真实续接提示和详情事件，避免重复开始/结束 |
| `agent/chat.ts:537–557` | 当前验收权限从续写禁工具注册表判断，已配置验收的续写可能无法结束 | 仍按原授权、实际证据执行最终验收，不降权限 |

## SDK 实证及参考

锁定 AI SDK **7.1.20**。本地安装源码 `node_modules/ai/src/generate-text/stream-language-model-call.ts:629–730` 提供标准化 finishReason、独立 rawFinishReason、实际 usage；`is-tool-execution-allowed-finish-reason.ts` 仅允许 stop/tool-calls 执行客户端工具；`execute-tools-from-stream.ts:125–190` 审批可先于结束，`to-response-messages.ts` 将无效工具输入转换 SDK 合法调用/错误结果，但完整形状不代表已执行；`stopped-by.ts` 区分 stop-condition 与 finishReason，存在工具输出时不能仅依赖默认停止。回调异常由 SDK notify 捕获，预算阻断需在真实请求前并通过 abort fail-closed。PrepareStepResult 实际支持 maxOutputTokens 覆写。标准 length 才是证据，不能按输出 token 值推定。流结束后的完整 responseMessages 包含审批恢复的 initialResponseMessages，不能仅用最后 step。

OpenCode dev 固定 [dd14a178cea51da1a3ac3a581ad4776750fc555c 源码](https://github.com/anomalyco/opencode/blob/dd14a178cea51da1a3ac3a581ad4776750fc555c/packages/core/src/session/runner/llm.ts#L494-L523)：OutputLimit handler 查询最新三个 assistant length，第三次报 output-limit，前两次用内部 synthetic continuation；[续接指令](https://github.com/anomalyco/opencode/blob/dd14a178cea51da1a3ac3a581ad4776750fc555c/packages/core/src/session/runner/llm.ts#L52)。本项目只借鉴明确 length 和有限次数，不照搬 session runner/inbox 或 streak 重置。

实际基线：Node 22.23.2、本地 HTTP 兼容 SDK fixture 及 MockLanguageModelV4，`pnpm exec vitest run tests/chat-experience.test.ts tests/limits.test.ts tests/recovery.test.ts --maxWorkers=2`，3文件14测试通过；其中两项复现 length 暂停后人工继续（含已批准工具仅执行一次），不代表线上模型真实截断。后续新增必要的真实截断参数/三次 length/预算/恢复竞争验证。

## 按阶段最小修改清单

- A：chat.ts 外层迭代持有相同 run owner、共有取消信号；每段 SDK stream 仍由 ToolLoopAgent 控制。store 记录原子 checkpoint/length/自动计数，持久上限2，不重置手动次数；长度未经证明或 tool chain 不合法则暂停；已执行工具保留，判断未知效应不重放。保留真正 pending approval 优先级。更新现有 chat-experience/recovery fixture。
- B：limits/metrics/storage/chat 现有边界累计；保留不确定用量及时间、拒绝请求记录，剩余上下文使用已知声明与实际估计（不承诺精确 tokenizer）。Context 无安全投影则停；预算耗尽不自动，无新费用配置。
- C：chat prompt 仅 Agent 执行模式加阶段性进度约束，SSE 真实元数据/既有状态区与 Run timeline，统一流边界；普通 Chat 不加工具要求，不新增设置。
- D：复用 existing tests，实际 Chromium 桌面/移动端，完整 check、Eval、本地生产入口、恢复/取消/资源/副作用回归；最终报告，独立 PR 不合并不 Release。

不引入依赖、数据库迁移、独立循环调度器或新测试框架；不读取用户私有历史、不调用付费模型。

## 阶段 B 实证修正

- 本地 AI SDK 7.1.20 真实 HTTP 工具循环中，同一 `callId` 会跨多个实际模型请求复用。原 `INSERT OR IGNORE` 使后续请求与用量被静默忽略；改为每次实际请求独立生成记录 ID，模型开始、结束、意图和检查点一致关联。`model.started` 是紧邻 SDK dispatch 的持久化准入记录，不承诺网络已实际送达；崩溃/取消发生在该窄边界时保守视作未知。本地明确拒绝无调用记录。没有推算或回填历史用量。
- SDK `stream-text.ts:1763–1794` 的 `StepResult.response.messages` 只是当前步骤响应，并非旧代码注释所称累计响应。现使用 SDK `prepareStep.responseMessages` 的前序累计及当前步骤响应生成检查点；初始审批结果在第一次真实请求前归入 `tool.checkpoint`，最后仍使用 SDK 返回的完整 `responseMessages`；无法证明完整或不确定效应仍由既有账本规则保守阻断。已完成工具结果不会因后续步骤的检查点覆盖而丢失。
- 默认 32768、Run Token 200000、Steps 8 和 Timeout 180 秒不变；实际请求 cap 取已配置上限（auto 无固定上限）、累计已知剩余额度减去本地输入估计、已声明上下文窗口减去估计的最小值。字符与 Token 估算不是供应商精确 tokenizer 或计费承诺；费用仍只做指标。明确 HTTP 429 拒绝计请求而非伪造 Token；SDK `addTokenCounts` 会把缺失一侧当零计算 total，故必须输入及输出都报告才认作完整消耗；其他缺失/部分报告无后续请求，最终正常 stop 仍可以合法结束。用户可放弃当前任务后开始新 Run；已知预算不足可调整实际生效配置后恢复。
- 时间按持久化开始/恢复至暂停/审批/结束区间累计，明确人工等待不计；进程异常而无结束记录的时间保守计入。既有独立审批研究子 Agent 是单独 Run，有各自限制；父 Run 不冒充聚合计费。
- 真实 SDK 请求前的一次性许可和 middleware 是准入边界，禁止仅依赖会吞异常的生命周期回调。已知预算不足不会领取自动续接；下一段真实输入最终以 SDK 标准化的消息、指令、工具定义重新校验。安全 length 保存仍使用既有 `reason:length` 并附 `budgetReason`（`budget-tokens`、`budget-steps`、`budget-time`、`budget-unknown`、`budget-context`），确保手动恢复检查点识别与刷新后的真实说明。其他预算暂停直接记录相应 reason。无验收条件但计划仍未完成时，只读回答续接不会假装任务完成。

## 阶段 D 最终验收补充

- 锁定的 `@ai-sdk/openai-compatible` 官方源码 `src/openai-compatible-provider.ts:179,279` 与 `src/chat/openai-compatible-chat-language-model.ts:585–586` 实际仅在 `includeUsage` 为 true 时发送 `stream_options.include_usage:true`。基线未开启此设置。[AI SDK 文档](https://ai-sdk.dev/providers/openai-compatible-providers)、[DeepSeek API](https://api-docs.deepseek.com/api/create-chat-completion/) 与 [百炼兼容流式用量文档](https://help.aliyun.com/zh/model-studio/stream) 确认此请求选项；百炼协议默认不返回流式用量。现仅开启官方 SDK 配置、不猜模型名，实际本地 HTTP fixture 在真实 opt-in 时返回用量；若参数被拒绝或仍缺用量，仅一次请求并暂停，不自动降级重试。不推断真实中转供应商一定支持。
