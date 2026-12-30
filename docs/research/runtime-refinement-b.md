# Runtime Refinement B：安全结束原因诊断与有限自动续接复核

基线 main `b6b42129db49c5f61c77952d0ab03c489fba3569`（阶段 A #27 已合并，与已验收树完全一致）。核心续接已实现，不再新增循环、次数、存储、依赖、配置或付费调用。继续参考 Pisper release `fb970e31b97ee463802e5ef9e7dc5bfc47fcfadc` 的 [限制续接](https://github.com/ling-kong-ran/pisper/blob/fb970e31b97ee463802e5ef9e7dc5bfc47fcfadc/runtime/runtime/output-limit-continuation.mjs) 中的有限次数思想，但不使用 Pi 私有 monkey patch。

## 已实现（复核，不重复开发）

`agent/chat.ts` 使用 SDK unified length 及当前累计预算，`storage/index.ts` `prepareLengthContinuation` 逐项核对真正完成结果、未执行意图、权限及审批账本、未知效果和完整消息链；`autoContinue` 同 Run 当前 attempt 中原子写入安全检查点及 `run.auto_continued`，最多2次。已完成工具只允许回答续写，不重放。用户取消或实际用量不明停止继续请求；手工恢复不重置原次数/Token/时间/Steps。默认32768不提高，普通对话不强制工具或交付。原始正文、工具结果与历史保留，内部续写不是用户发送的新消息。阶段 A 的终态/attempt保护继续有效。已有真实本地 HTTP/SQLite重开、实际子进程退出、待审批、合法/非法截断参数、单次副作用、累计预算及浏览器恢复回归保持不变。

## 唯一真实缺口及本次最小修复

锁定官方 AI SDK 7.1.20 的公开 `LanguageModelCallEndEvent` 仅含统一 `finishReason`；其公开 V4 LanguageModel finish 流事件同时含 `finishReason.raw`。实际 `@ai-sdk/anthropic@4.0.128` `src/map-anthropic-stop-reason.ts` 将 `max_tokens` 与 `model_context_window_exceeded` 都映射为 `length`。真实本地合成 Anthropic HTTP SSE 红/绿验证（不是真实线上供应商调用）：

| 实际原始结束码 | 改造前 | 改造后 |
|---|---|---|
| `model_context_window_exceeded` | 自动续接、2次请求、completed | 1次请求，0次自动续接，安全暂停 `budget-context` |
| `max_tokens` | 2次请求、1次自动续接 | 行为不变，区分并保存固定结束码，下一调用正常 `end_turn` |
| 未识别合成字符串 | 1次请求、paused | 仍1次请求、paused；只保存固定 `unrecognized`，原文不进入事件 |

在已有 SDK `wrapStream` 真实 finish chunk 记录每次调用独立原始结束码：只允许当前锁定 OpenAI、Compatible、Responses、Anthropic、Google 已知固定枚举，未知记录 `unrecognized`、缺失不推测；绝不保存原始供应商正文或错误。`AppStore.finishModelCall` 再次规范化，随现有 `model.finished` 原事务持久并在既有运行时间线显示，仅诊断，无新增事件/数据表。SDK unified length 仍是原续接语义；唯有明确报告上下文窗口耗尽的特殊已知码阻止追加更长输入，既有安全长度检查点仍保留，运行暂停预算原因是 `budget-context`，显式人工恢复保持同 Run、仅回答且不重放，未知工具链仍 reconcile。没有将任意 raw 文本作为执行信号，没有新增 Provider 重试/超时逻辑（留给 D）。

## 验收

新增3项真实官方 Anthropic SDK 合成 SSE 核心回归；核实上下文窗口与输出上限、原始未知码不泄露、SQLite重开后安全人工恢复且续接计数不改。已有真实浏览器连续三次 length 用例额外核验精确 `length` 供应商码和时间线，未增加 E2E 数量。精准原核心相关用例 47/47 通过。最终完整结果在下方记录。

| 最终实际本地验收 | 结果 |
|---|---|
| Node / pnpm / 冻结锁 | 22.23.2 / 11.25.0，冻结安装成功，依赖、锁文件、schema2不变 |
| `pnpm check` | 格式、类型、Lint、构建全通过，45文件 / 201项测试（A 为198） |
| `pnpm eval` | 9/9 本地合成与官方 Mock，不付费 |
| `pnpm test:e2e` | 真 Chromium / Hono / SQLite，62/62（3.4分钟）；实际运行时间线展示供应商 `length` 码，第三次输出限制仍暂停，手动继续原 Run，无新增浏览器测试 |

真实供应商的具体可用性、账单费用硬上限、Provider 连接/静默/配额分类不在 B 中声称已解决，后者留 D。最终独立 PR 精确 head 及合并后的 main CI 验证随交付证据提供。
