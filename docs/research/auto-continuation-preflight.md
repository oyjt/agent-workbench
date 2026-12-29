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
| `agent/metrics.ts`、`storage/index.ts:1451–1486,1658–1805` | 每次模型调用实际记录；429 拒绝另有记录；estimatedCostUsd 是估算指标，无独立费用预算配置。output tokens 已含 reasoning | 不重复加 reasoning；不虚构费用硬上限；累计 steps/实际请求和未知消耗 |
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
