# v0.8.0 联网搜索与引用核查

> 历史核查记录：联网搜索现已精简为模型供应商原生协议；旧独立 Tavily/SearXNG 适配不再提供，现行使用说明见[联网工具指南](../guides/web-tools.md)。

基线：`72b409e01a947be887b3a6739dad3301c6a33f23`，原 P0/P1 PR #6 已合并。核查时间：2026-12-26。保留现有 pnpm workspace 和 AI SDK 7 ToolLoopAgent、Policy、Checkpoint、Context Management、Tool Discovery，不新建检索服务框架。

| 用户目标 | 源码与处理 |
| --- | --- |
| 官方原生工具 | 已实现 `packages/core/src/providers/index.ts` 对 OpenAI Responses / Anthropic / Google 的官方 Provider tool；独立工具审批/原生 ask 或 deny 不注册。 |
| DeepSeek 官方 Web Tools | 核查官方协议及已安装 AI SDK 实际 HTTP，详见下文。未添加未验证的原生支持；官方 DeepSeek 地址明确不注册其它供应商原生工具。 |
| Tavily、SearXNG | 已实现 `tools/web-search.ts` 固定/用户信任的独立服务，响应限长、去重、不自动回退、连接测试及环境变量密钥。 |
| web_search、web_fetch | 已实现当前 registry，审批、超时及取消由原执行链负责；`tools/web-fetch.ts` 公网 DNS 与连接地址绑定、跳转校验、正文提取 Markdown。 |
| Auto / On / Off | 已实现每 Run 冻结选项，不影响独立配置的 MCP。On 提示模型优先真实搜索而不是强制供应商执行；Off 不注册两个内置工具。 |
| 用户 URL、搜索多轮 | 已通过模型工具注册启用；独立 search/fetch 仍需按原策略审批。补同一 Run 两次搜索、去重及事件顺序回归。 |
| 搜索过程 | 已实现真实 Tool Call 与审批结果展示，沿用 v0.7.0 的统一工具展示，不再造状态机。 |
| 来源联动 | 本轮补齐按 Run 来源事件编号、真实 Markdown URL 对应引用按钮、原生 SDK 文字块 citations、可定位来源面板；未知 URL 走 Streamdown 原链接安全规则。 |
| 设置、测试、持久化及历史 | 已实现 SQLite 事件与恢复；补当前 Run 来源事件无重搜恢复、跨轮隔离和 UI 刷新回归。 |
| 安全 | 保持现有策略、SSRF DNS 固定连接、每跳验证（4 次）、15 秒、1 MiB、16k 字符预算。网页内容是数据，不读取/执行子资源或脚本。 |

## DeepSeek 官方 Web Tools 与 AI SDK 7 兼容性

- [DeepSeek 官方 Web Tools](https://api-docs.deepseek.com/guides/web_tools/) 适用于 Chatbot，`deepseek-flash` 支持搜索、深度搜索与 URL 阅读，工具需声明 `deepseek_web_search` / `deepseek_read_url`；官方明确建议 Agent 使用独立 [Search API](https://api-docs.deepseek.com/guides/search/) 和 Fetch API。
- Messages 中为 DeepSeek 扩展工具名、工具块与签名；Responses API 的 `web_search_call` 扩展 `kind`、结果及签名；Chat Completions 通过 `server_tool_calls`、`server_tool_event` 与 annotations 返回。多轮须保留供应商原始块（含 URL 阅读签名）。服务端执行搜索无法实施本地单次工具审批。已用 Web Tools 的截断回答不能原地续写。
- 实际锁定版本：`ai@7.1.20`、`@ai-sdk/openai-compatible@3.0.112`、`@ai-sdk/openai@4.0.144`、`@ai-sdk/anthropic@4.0.128`。已安装源码中 OpenAI Compatible 的 `src/chat/openai-compatible-prepare-tools.ts` 明确将 provider tool 标为 unsupported，且其 Chat 响应不解析上述 DeepSeek 扩展。已有 OpenAI Responses HTTP 测试则证实发送的是标准 OpenAI `web_search` 而非 DeepSeek 专属工具。不能用标准兼容接口冒充 DeepSeek 原生协议，不能丢弃上下文签名也不能自行伪造调用轨迹。
- 新增真实 SDK + 本地 HTTP fixtures 验证兼容 transport 不发送 provider tool、不会保留 DeepSeek 扩展引用/签名，并限制官方 DeepSeek 地址的 native 注册。暂不在核心加自研协议转换层；用户可通过 Tavily/SearXNG 结合本地 web_fetch 使用 DeepSeek 模型，之后官方 SDK 真正支持完整协议时再接入。
- 未使用付费 API key 发起真实服务商请求。HTTP fixtures 用于协议与错误边界验证，不等同于供应商账号模型能力验证。DeepSeek 文档的商用产品效果也不是本项目实机验收。

## 引用的可信边界

来源仅接受真实 SDK source / citations 或内置 web_search/web_fetch 返回结构，UI 不把模型编造的裸数字或未知 URL 转为引用。以实际事件顺序形成本轮唯一来源目录。SDK 文字结束事件的原生 Web citation 单独持久化文本 hash 与 URL，恢复和刷新保留；未精确定位字区间的供应商引用只显示于相关文字块后。Markdown 已验证 URL 可在正文点击编号定位并展开面板。不存在可以证明网页内容本身真实性的机制，用户仍应打开来源核实。
