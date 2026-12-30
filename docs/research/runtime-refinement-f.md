# F 阶段：工具按需发现评估（只读，DEFERRED 新网关）

## 版本和复现边界

- 主分支精确提交 `16315f2b2952cf61d23827d3fa154dc7be437c10`，Git tree `460debebedbcee76f1207181ab8ea650aebb86fb`。独立 detached checkout，`git status --short` 无输出。
- Node.js 22.23.2、冻结依赖 AI SDK 7.1.20、AI SDK MCP 2.0.122、官方 MCP SDK 1.32.3。
- 仅执行独立 scratch `probe.mjs` + `probe-mcp.mjs`，使用真实产品 `openEnvironment → streamChat → ToolLoopAgent → MockLanguageModelV4.doStream`，官方 MCP stdio 子进程真实握手 / tools/list / tools/call；SQLite 内存库真实审批、Effect Ledger、历史、模型调用统计。
- 模型输出由固定 synthetic 脚本提供；MCP schema 是同一份包含文字、范围、嵌套枚举参数的合成 schema，目录中 n 个授权候选 + 1 个显式 deny 工具（n=0 不启动 MCP）。默认阈值 8，`AGENT_DEFER_TOOLS=off/on` 对比。所有输入、marker、工作目录及配置均临时独立，无真实供方网络、API Key 或付费调用。执行内部已取消/关闭和清理。
- 真实传给 SDK Mock LanguageModel 的 **tools 定义数组**，序列化 `JSON.stringify(opts.tools)` 后 UTF-8 字节数；Token 估算统一 `ceil(bytes/4)`，与每次持久的产品 `model.started.context.toolDefinitionTokens` 全部一致。不是供应商最终 HTTP 线格式，不含 prompt、历史与工具结果中的发现目录，不是模型 tokenizer 或计费结果；这些附加上下文意味着不能把 Schema 节省当成整个 Run 价差。

## 实际测量

数字格式为单次请求 工具数 / UTF-8 B / Schema 估计 Token。目标任务直接调用时：模型提出调用→人工审批→真实 MCP result→最终文本；deferred 时增加一轮真实 SDK search result 后才提出调用。所有审批均本地测试显式决定。

| 可发现 MCP 数 | 直接 off 各轮 | 原生按需 on 各轮 | Run Schema B off→on | Run 模型调用 off→on |
|---:|---|---|---:|---:|
|0（普通问答）|11/10049/2513|同左|10049→10049|1→1|
|4|15/12788/3197 ×2|同左|25576→25576|2→2|
|7（另有1个 deny）|18/14870/3718 ×2|同左|29740→29740|2→2|
|8|19/15564/3891 ×2|12/10533/2634；13/11190/2798 ×2|31128→32913（+5.7%）|2→3|
|16|27/21122/5281 ×2|12/10533/2634；13/11190/2798 ×2|42244→32913（−22.1%）|2→3|
|32|43/32242/8061 ×2|12/10533/2634；13/11190/2798 ×2|64484→32913（−49.0%）|2→3|

另测32候选、无需调用的 Agent 问答：43/32242/8061 → 12/10533/2634，首轮 Schema 字节减少67.3%，调用次数1→1。这里是 Agent 模式，不是仅文本 Chat；Chat 模式本身只选择已注册联网工具。

配置决定注册与实际暴露范围。无工作区、关闭联网、无 MCP/Skills/扩展、默认 Agent 预设：环境注册2（current_time、web_fetch），本轮运行时加入10项并去掉关闭联网的 web_fetch，实际11项。临时 read-only 工作区注册13、实际22项/13631B/3408估计 Token；临时 edit 工作区无注册命令时注册15、实际24项/14594B/3649估计 Token。未配置的 Skills、MCP、联网、项目命令不计为实际已启用。记录完整名称以便复核（`probe-results.json`）。

## 安全、正确性及边界

- 7个可发现+1 deny不会触发阈值8；8个可发现触发；直接及按需模式首轮均无 deny schema。目标发现后第二次 request 实际增加指定 MCP schema；未发现的其他 schema 不进入。
- 宽泛 catalog 查询（16候选）真实下一轮只增加5个工具，与 SDK maxResults=5 一致。返回目录无 deny。
- 每个批准目标案例在审批前 marker 为空、审批显示精确工具，用户确认后 MCP 只执行1次，Effect Ledger done，真实 MCP 返回值出现在最终权威 history，最终完成。拒绝审批案例0执行/0 effect。
- 强行在固定模型响应中输出已 deny 的 MCP 工具名：直接和按需两种均0审批、0执行、0 effect；原策略不被名称、搜索绕过。
- 一个实际限制：当用户通过 policy 明确 deny `search_tools`、其他 MCP 仍是 ask、候选数达到8时，defer on 的首次请求只剩11个内置工具，所有候选 MCP 不可见；defer off 则仍有19项（包含8个允许人工审批的 MCP）。这不是权限提升漏洞，而是组合配置可用性边缘；用户可立即使用现有 `AGENT_DEFER_TOOLS=off`。若后续另获授权，可只让 SDK defer 在 search_tools 被当前策略允许/预设包含时开启，保留所有原 deny 和审批；不需要新网关，本次不修改。
- 任务希望的真实模型工具选择准确率、生产缓存命中、账单 Token、不同供方 HTTP 序列化，以及广泛工具使用行为：**NOT TESTED**。Mock 的 usage 是明确的固定 synthetic 20+4，不能用来证明节省、缓存命中或模型准确率。只验证既定调用真实执行/返回和安全不回归。

## 源码依据与结论

- [deferred.ts:1–31](https://github.com/oyjt/agent-workbench/blob/16315f2b2952cf61d23827d3fa154dc7be437c10/packages/core/src/agent/deferred.ts)：SDK toolSearch/deferLoading，阈值、排序、deny 过滤。
- [agent/index.ts:33–49](https://github.com/oyjt/agent-workbench/blob/16315f2b2952cf61d23827d3fa154dc7be437c10/packages/core/src/agent/index.ts#L33)：官方 ToolLoopAgent/activeTools/toolApproval。
- [chat.ts:367–394](https://github.com/oyjt/agent-workbench/blob/16315f2b2952cf61d23827d3fa154dc7be437c10/packages/core/src/agent/chat.ts#L367)：先原守卫，再工具发现；预设不包含 search_tools 时禁用 defer。
- [MCP index.ts:136–157](https://github.com/oyjt/agent-workbench/blob/16315f2b2952cf61d23827d3fa154dc7be437c10/packages/core/src/mcp/index.ts#L136)：真实官方 MCP tools/list + 前缀；schema 源自实际服务。
- [context-snapshot.ts:200–225](https://github.com/oyjt/agent-workbench/blob/16315f2b2952cf61d23827d3fa154dc7be437c10/packages/core/src/agent/context-snapshot.ts#L200)：UTF-8 bytes/4 同一估算。
- [现有安全策略](https://github.com/oyjt/agent-workbench/blob/16315f2b2952cf61d23827d3fa154dc7be437c10/packages/core/src/policy/index.ts) 与 [effect-guard.ts](https://github.com/oyjt/agent-workbench/blob/16315f2b2952cf61d23827d3fa154dc7be437c10/packages/core/src/tools/effect-guard.ts)：deny 和审批、已完成效果复用、未知效果阻断。
- 固定安装 SDK 源码 `node_modules/ai/src/tool-search/tool-search.ts`：真实公开 toolSearch({maxResults:5}) 公开 API，匹配名称和描述，下一轮才激活；项目既有 [AI SDK 固定源码参考](https://github.com/vercel/ai/blob/d772fe3868e9822eab3fe91aacef2b34a050f0d4/packages/ai/src/tool-search/tool-search.ts) 及 [官方 ToolLoopAgent 文档](https://ai-sdk.dev/docs/reference/ai-sdk-core/tool-loop-agent)。

**建议 F DEFERRED（新增网关不实施）**。直接调用在小工具集下足够；原生 SDK 已按需加载，大目录在此合成任务有 Schema 成本收益，但在8项且必调用工具时额外模型轮反而增加累计 Schema 字节。真实模型计费、缓存和准确率未证实，没必要为这些未知收益重造发现网关。现有开关可做实际配置取舍；不改变默认阈值、不引入新依赖。上述组合配置缺口单独记录，不扩大F实现范围。原始证据：`probe.mjs`、`probe-mcp.mjs`、`probe.log`、`probe-results.json`。未修改仓库或打开 PR。

正式收束：E 补充 #32 已合并至 main `1f6088161998f8bc8ad945c6fabd2bed6b896d73`（tree `688c3908050aff08d2e046a6aa74982f12d11165`），其补充仅测试与阶段报告，无生产变更；[独立 main CI](https://github.com/oyjt/agent-workbench/actions/runs/52795987697) 3/3成功。因此上述实际 22 场景、40 次 SDK 模拟请求结果适用当前 Core，F 正式评估完成、新网关标记 DEFERRED；此文件仅记录评估，汇入 H 文档验收，不为只读结论制造代码PR。
