# Agent Workbench 自动续接验收报告

范围：基于 `be3d778238df4eaec0846aff11cf3a7622a2e8b1` 的独立 `fix/agent-auto-continuation` 分支。仅修复同一 Run 的输出截断、资源边界、检查点及 UI；未更改默认输出上限、依赖、SQLite schema、数据、Agent Loop 架构或外部工具审批策略。未调用付费模型、未访问真实个人会话或凭据。本报告的可验证结果来自 AI SDK 7.1.20 的真实本地 HTTP/SSE、SQLite、Chromium 与确定性合成测试，不代表真实供应商的质量、记账或服务保证。

## 根因与实证

- 默认 `AGENT_MAX_OUTPUT_TOKENS=32768` 是单次模型输出请求限制；累计 Run Token 默认 200000，Steps 默认 8，活跃时间默认 180000 ms，彼此独立。用户报告的 Run 没有提供可核实的 ID/记录，不能判定每次暂停都因长度；实际 SDK 标准化 `finishReason=length` 才进入截断策略，Token 数值相近不能替代证据。
- 基线实际代码在 length 时保存完整 SDK responseMessages，却直接暂停等待手动继续。旧 SDK 单次循环 callId 被复用，存储 `INSERT OR IGNORE` 实际漏计后续模型请求；旧逐步 checkpoint 错把单步 response.messages 当累计，后续异常步骤可能覆盖之前工具结果。通过实际 HTTP 多步记录与 SDK 安装源码核实，两项均修正。最终验收另发现官方 Compatible Provider 的 `includeUsage` 默认未开启；原请求可能不会拿到供应商流式 usage，安全准入因此无法续接。旧库原始历史不回填、不推测未记录的用量。
- [阶段 0 预审](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/auto-continuation-preflight.md) 包含最新基线代码路径、官方 SDK 本地源码与固定 [OpenCode 参考实现](https://github.com/anomalyco/opencode/blob/dd14a178cea51da1a3ac3a581ad4776750fc555c/packages/core/src/session/runner/llm.ts#L494-L523)。只借鉴有限 length 续接，不引入另一个调度器或重写 ToolLoopAgent。

## 实施结果

| 阶段 | 结果 | GitHub Commit |
| --- | --- | --- |
| 0 | 审查/真实 fixture 基线 3 文件 14 项，区分单请求与 Run | [f826bc4](https://github.com/oyjt/agent-workbench/commit/f826bc45692b17c46d48a4e8cece1a6e5d083bba) |
| A | 同 Run 有限续接、事务计数、模型调用真实 length 证据、审批/未知结果保护、完整工具链 | [f95dd8d](https://github.com/oyjt/agent-workbench/commit/f95dd8d9ca5930f8f969b40206bdf252d488fde5) |
| B | 累计预算、真实请求唯一 ID、SDK 逐步及初始审批结果检查点、剩余输出 cap、未知用量安全暂停 | [a09008a](https://github.com/oyjt/agent-workbench/commit/a09008a98e608797788a4e9614887587352fafb3) |
| C | 官方 SSE metadata、权威进度与原因、Agent 指令、现有停止/恢复控制和中文指南 | [455d788](https://github.com/oyjt/agent-workbench/commit/455d788d74487999be37aae0758c8b50dd351ae7) |
| D | 核心实际回归、桌面/小屏真实验证、验收报告 | [6e8ada3](https://github.com/oyjt/agent-workbench/commit/6e8ada32538ffd95f61f45e940f0703cd912f411) |
| D 补充 | SDK 官方 Compatible 流用量请求，实际 wire 验证并保留缺失/拒绝保护 | [分支提交](https://github.com/oyjt/agent-workbench/commits/fix/agent-auto-continuation) |

### 运行行为

一次请求的可靠 length 结束后，持有相同 Run/owner 的迭代进入下一段。只有完整安全检查点、没有未决审批/未知副作用、可用预算且模型上下文允许时才能继续；最多自动领取两次，第三次暂停，手动恢复/重启不重置计数或资源预算。内部续写标记不是用户发送事件，不进入可见历史和用户来源；普通 Chat 不注册本地 Agent 工具，只承接本轮已生成文本。流式传输在一条逻辑开始/结束间保留所有真实新片段，应用不重发旧正文或工具结果，但不能保证供应商自身永远不重复措辞。

SDK 只在允许的 finish reason 下运行客户端工具；截断产生的无效或完整形状但未执行参数，不作为已执行工具。仅当现有记录证明这些末段调用未执行、无审批/账本/工具时序证据且历史可通过 SDK 校验时，清除不可用于请求的未执行意图，保留已生成正文与现有安全审计，不执行碎片。此前无完成工具结果的任务可以按原权限重新规划；若已有完成工具，自动续写仅回答，不重放工具或原生搜索。混合已完成效果与不确定未执行新工具等情况不猜测下一步，进入人工核实。存在未完成计划、未配置客观验收时，只读续写不把计划当完成；有客观验收则继续使用真实条件验证，失败仍暂停。没有配置计划与验收时，正常 stop 只能证明模型回答结束，不代表外部任务必定已达到用户全部目标。

模型结束真实 length 后、检查点尚未安全提交就退出，则持久事件形成恢复围栏；拒绝不完整工具链、未知/孤儿副作用，不重放已有外部操作。未实际执行的工具也不绕过批准；进程中断后继续仍使用同一所有权、事务与批准/副作用账本。不承诺外部 exactly-once。

### 资源边界

- 每次 SDK 请求以一次性准入许可通过真实 middleware，检查 SQLite 持久累计。未准入不写模型开始记录、不发请求；已经准入的记录是请求发起边界，不是绝对网络送达证明（崩溃窗口保守视为未知）。明确 HTTP 429 拒绝另计请求、不猜测 Token，既有受限重试也占请求次数及时间。
- 官方 Compatible Provider 开启 `includeUsage:true`，由 SDK 在流式 Chat Completions 发 `stream_options.include_usage:true`。这是实际统计的标准请求选项，不推定任意第三方中转必然支持；[AI SDK 官方文档](https://ai-sdk.dev/providers/openai-compatible-providers)、[DeepSeek API](https://api-docs.deepseek.com/api/create-chat-completion/)、[百炼流式文档](https://help.aliyun.com/zh/model-studio/stream) 明确此机制，百炼兼容接口默认不返回流式用量。实际本地 HTTP fixture 仅在收到此参数时返回末尾 usage；另外真实测试服务拒绝该参数或仍不返回 usage 时，仅一次请求并安全暂停，不降级或重试，不假造数据。
- 每次请求采用独立本地 ID，所有模型开始/结束/意图/检查点关联；同一 SDK step ID 重复不会漏记。累计 Token 仅使用完整实际供应商用量，不向 output 再加 reasoning；输入/输出缺一时 SDK 可能合成 total，因此总量显示未知并阻止进一步请求。正常 stop 不需再请求且无待执行工具时可以结束；已发请求后未知用量不再允许手动或自动发新请求，已有批准效果与检查点保留，此时应核实并放弃后新建明确任务。此项是为了安全有意收紧旧版可按缺失用量恢复的行为。
- 单次输出上限保留配置默认 32768，按剩余 Run Token、已声明窗口与本地实际请求输入估计取较小可用值；未知模型能力不根据名称猜测。auto 表示无独立配置输出上限，但仍受累计/已知窗口限制。估计不是精确供应商 tokenizer；供应商可有协议/计费差异。存在有效且有权限读取的安全 Compact 快照才复用，不能静默压缩用户、工具、审批链；无法安全投影即暂停。
- Steps 以实际请求（包括已明确拒绝的 429）累计，不随 SDK 重启而重置。活跃时间累计已持久化运行区间，明确人工等待排除，失去进程且无终点的间隔保守计入；取消/超时信号跨自动段。既有经批准的独立只读子 Agent 是不同 Run，各自额度，不宣称父 Run 汇总支付上限。原系统只有费用估算，没有独立费用硬预算配置；没有新增或虚构此配置。
- UI 仅展示真实事件：达到单次上限、自动次数、实际已发模型记录和用量/费用。如果因已知资源不足，明确调整对应真实配置后恢复或放弃；缺用量/不可安全执行须人工核实放弃；上下文无法安全投影应缩短任务、在可用时按原入口手动 Compact，或调整已知真实窗口配置。刷新期间不自动再次提交用户请求。

## 核心验收

本地最终阶段实际验证如下；GitHub 最终 CI 以 PR 的 Checks 为准，不用未完成的 CI 冒充通过。本次只增加涉及新的执行、预算、恢复与用户交互边界的必要覆盖；既有核心回归保留。所有 fixture 都是明确合成数据，不向外部供应商发送凭据、私有历史或付费请求。

| 验收 | 本地实际结果 |
| --- | --- |
| Node / pnpm / SQLite | Node 22.23.2、pnpm 11.25.0；原生 SQLite 3.51.3 |
| 冻结安装 | `CI=true pnpm install --frozen-lockfile` 通过，依赖与 lockfile 不变 |
| 格式 / 类型 / Lint / 构建 | `pnpm check` 通过；最终 Provider 补充及 CLI 历史均包含在完整 check，另有真实 CLI 专项通过 |
| Vitest | 45 个测试文件、176/176 通过（原 154），主要新增真实协议边界的参数化必要用例 |
| 确定性 Agent Eval | 9/9，原 Eval 的异常恢复场景明确使用已报告 usage 的异常 finish；验证三请求、三个唯一 ID、累计 15 Token；未知请求被阻断由核心负向回归覆盖 |
| Playwright | 56/56（原 54），真实 Chromium 连实际 Hono/SQLite 服务，2.6 分钟；核心对话/续接 4/4 重跑截图 |
| 实际 CLI | `pnpm chat` 兼容 HTTP 三轮含工具、多轮上下文与自动续接，实际共 5 请求；交互/非交互历史重开不显示内部伪用户标记，2/2 专项通过 |
| 安全隔离 | 普通环境缺少符合要求的 Bubblewrap，既有 fail-closed 测试通过；本次不修改隔离能力或宿主权限 |

| 关键场景 | 实际结论 |
| --- | --- |
| 一次 length，后续 stop | 完成同一 Run，两次实际模型请求；桌面正文前/后各一次，刷新不重复，不生成新用户消息。 |
| 连续三次 length | 三次真实标准 length、自动领取 1、2，暂停；刷新后继续按钮与同一 Run；人工第四次调用正常结束，自动次数仍为 2。 |
| 累计 Token / Steps / 时间 / Context / 缺失及部分 usage | 实际 HTTP wire cap、持久预算并重开，确认无额外调用；真实已知过小上下文在准入前拒绝，未生成 model.started 或假用量，刷新展示实际原因。 |
| 实际超时或用户取消 | 本地 HTTP 第二段流开始后真实 1500ms 总超时、明确 AbortSignal 取消，各恰好 2 请求、HTTP 关闭、首段和次数持久化、owner 释放，重开不发第三请求。 |
| 真实审批和截断工具参数 | 已批准 effect 只执行一次；非法 JSON 和形状虽合法但未执行的 length 工具只重新生成、实际执行一次；待审批仍须用户决定，完整初始审批执行结果先持久化。 |
| 恢复和未知副作用 | 真实子进程退出测试覆盖完整续接计数与未提交 length 检查点围栏，原有真实进程未知/孤儿 effect 拒绝盲重放；已知 usage 异常第二步保留早期工具结果，未知用量后手动恢复不发模型请求。 |
| 任务验收 | 已配置条件按真实证据重新验收，失败暂停；无客观验收但计划未完成的只读续接不标成功。 |
| 真实浏览器移动端/明暗 | 390×844 暗色运行中刷新看到实际 1/2 与停止，375×812 停止后无第三请求；用户明确恢复再次被未知用量拒绝，正确提示放弃，不发请求。1440×900 明色显示进度、完成、第三次暂停、真实 Run 事件。旧内部卡文案改为“系统续接上下文”，不是用户发言。 |

截图与日志：7 张真实页面截图、冻结安装/完整检查/实际 HTTP/CLI/Eval/完整 E2E 日志及中文索引单独交付，不把合成验证的截图称为真实付费模型运行。

## 限制与交付

真实供应商的 maxOutputTokens 参数映射、原生搜索、签名推理、多模态计费可能有差异；某些不完全兼容的中转可能拒绝标准 usage 请求，此时不擅自二次请求或自动降级。没有测试任何真实用户模型请求，不能声称所有模型都遵守估计或同样继续生成。自动续接仅是一项有界的 length 处理，不是无限任务规划或外部效果重试机制。未知/不合法历史或预算不足时仍可能需要人工操作。已发生在外部工具与数据库事务之间的不确定副作用保持待核实。没有历史迁移、备份、修复用户真实数据或 Release。

PR：[oyjt/agent-workbench #21](https://github.com/oyjt/agent-workbench/pull/21)；[完整分支提交](https://github.com/oyjt/agent-workbench/commits/fix/agent-auto-continuation)。最终 Commit 与远端 CI 链接以 PR 实际 Head/Checks 为准；PR 不自行合并、不发布 Release，等待用户确认。
