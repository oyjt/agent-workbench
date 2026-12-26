# 内置工具与联网能力审计（2026-12-25）

> 历史核查记录：联网搜索现已精简为模型供应商原生协议；旧独立 Tavily/SearXNG 适配不再提供，现行使用说明见[联网工具指南](../guides/web-tools.md)。

基线 main: [96f5a5a57350a64fb3c17661bc8e725fd7db866a](https://github.com/oyjt/agent-workbench/tree/96f5a5a57350a64fb3c17661bc8e725fd7db866a)。审计以实际代码、锁定 AI SDK 7.1.20 和本地测试为准，不以产品宣传等同能力。基线 Node 24.24.0 冻结安装及 46 项测试通过。

## 源码级差距与优先级

| 能力 | 当前源码与状态 | 决策 |
| --- | --- | --- |
| Agent 与 Provider | `packages/core/src/agent/index.ts`、`chat.ts`、`providers/index.ts`：官方 ToolLoopAgent、五种 Provider、真实调用/审批与预算 | 已实现；保留 |
| Policy / Recovery | `policy/index.ts`、`tools/effect-guard.ts`、`storage/index.ts`：deny > ask > allow、运行所有权、审批、效果账本、断点 | 已实现；网页读操作与副作用区分，原生工具不得绕过审批 |
| 内置本地工具 | `workspace/index.ts`：list_files、read_file、search_files、create_file、replace_text、project_command、Git；无 glob | 部分；只增加 glob_files，复用安全遍历。grep 字面文本搜索，不引入任意 Regex/Shell；不新增重复别名 |
| todo / ask / skill | `agent/chat.ts` 的 update_plan、ask_user；`skills/index.ts` 的 load_skill | 已实现；UI 汇总现有能力 |
| Web Search | `tools/builtin.ts` 原只有当前时间；`providers/index.ts` 没有 provider tool；无独立搜索 | P0：原生 OpenAI Responses、Anthropic、Google；Tavily、SearXNG 只配置一个；无隐式多服务回退 |
| Web Fetch | 无可靠正文读取或公网请求安全工具 | P0：Node fetch、固定 DNS 地址、逐跳校验、响应限制、Readability + linkedom + Turndown |
| 引用与工具展示 | `apps/server/src/chat.ts` 关闭 sendSources，工具历史已有折叠展示 | P0：真实来源流、SQLite run events 持久化、React 链接；不把模型自创引用当作已核验事实 |
| 上下文与缓存 | `agent/context.ts` 使用 SDK mapToolResults/splitMessages/validateModelMessages；`context-snapshot.ts` 保留原始 / 压缩投影；`limits.ts`、`cache.ts`、`prompt.ts` 有预算、排序和缓存策略 | 已实现；新工具结果限制尺寸，不建立第二套压缩、缓存。复用 benchmark |
| MCP、Skills、工具发现 | `mcp/index.ts` 官方 SDK、`skills/index.ts` 安全加载、`agent/deferred.ts` 官方 toolSearch/deferLoading | 已实现；P1 浏览器通过显式配置 Playwright MCP，不注入宿主 Shell |
| Document Reader | `agent/attachments.ts` 原仅 UTF-8、图片 | P1：真实 PDF、DOCX、XLSX 文本提取，CSV 复用 |
| Artifacts | `web/components/chat/message.tsx` 原只下载回答 Markdown | P1：独立会话级文本产物，限制类型/大小、审批、版本、下载 |
| Memory / Task Center | `storage/index.ts` 已有会话、运行、计划、后台任务，缺跨会话 FTS 与任务入口 | P1：用户显式保存/删除的同 scope FTS5 记忆；复用 Run/Job/Approval |
| Observability | `agent/metrics.ts` 和 `usage-panel.tsx` 已报告模型真实 Token/缓存/延迟/费用 | P1：补实际本地工具耗时；未知字段不填 0，不估算 provider tool 费用 |
| Deep Research/RAG/队伍/市场/mini-workflow | 不在本轮范围 | 延后，不扩张 Harness |

## 参考项目与官方能力

- [OpenCode Tools](https://opencode.ai/docs/tools/) / [Web Search](https://opencode.ai/docs/websearch/) / [Permissions](https://opencode.ai/docs/permissions)：工具可独立组合、查询与正文读取分离，保留细粒度审批；不采纳任意命令参数和多服务自动回退。
- [Claude Code 工具与权限](https://code.claude.com/docs/en/permissions) / [OpenAI Codex 配置](https://developers.openai.com/zh-Hans/docs/config-file/config-basic) / [Gemini CLI Web Search and Fetch](https://geminicli.com/docs/cli/tutorials/web-tools/)：显式联网开关、操作权限、结果来源；当前设计不等价于商业产品全部功能。
- Pi 与 DeepSeek Harness：已记录源码路径及 commit 的 [Harness 对比](./harness-research.md)，保留工具排序、SDK 消息交换边界、归档和仅在真实用量返回时统计缓存。当前大结果限制在工具边界，无法无损压缩则暂停。
- [AI SDK 官方 Web Search Agent](https://ai-sdk.dev/cookbook/node/web-search-agent)、[Tool Calling](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)、[OpenAI](https://ai-sdk.dev/providers/ai-sdk-providers/openai)、[Anthropic](https://ai-sdk.dev/providers/ai-sdk-providers/anthropic)。官方 provider-executed 工具不由 SDK 本地审批拦截，因此选择 native 即明确允许该供应商执行搜索；若策略 ask/deny，不将该原生定义发给 provider。普通 Chat Completions/Compatible 不猜测搜索 API。
- [Tavily Search API](https://docs.tavily.com/documentation/api-reference/endpoint/search)、[SearXNG Search API](https://docs.searxng.org/dev/search_api.html)：使用原生 fetch 的小适配器，统一 URL/标题摘要结构，零额外搜索 SDK。

## 改造清单与实施顺序

1. P0 core：search.ts DTO、config/search.ts、tools/web-search.ts、web-fetch.ts、providers、policy、environment、chat、storage run events、workspace glob。依赖锁定 Readability 0.6.0、linkedom 0.18.15、Turndown 7.2.5、Undici 7.30.5（连接级 DNS pin，HTTP 仍使用 Node fetch）、ipaddr.js 2.5.0 及 Turndown 类型。保留最低 Node 22.18.0。
2. P0 server/Web：execution-catalog、chat API、SettingsDialog、composer、Message / ToolManager。配置与运行模式分离，模式随本次 Run 持久化。验收：独立/provider HTTP、拒绝、取消、错误、不可信 URL、来源恢复；真实 Chromium。
3. P1：文档读取、产物、官方浏览器 MCP、同 scope 记忆、跨会话任务中心、工具耗时。独立模块和现有 Registry/Policy/SQLite 组合，不创建 Agent Harness 或工作流。
4. 所有阶段运行格式、lint、typecheck、test、build、Playwright，Node 22.23.2 核心复验，按阶段提交 Git。Mock HTTP 验证协议，不能据此声称付费线上 Provider 已验证。P2 不启动。

## 当前实际验证

- P0 Node 24.24.0：52 项核心回归、类型检查、Lint、构建、真实 Chromium 联网 E2E、缓存 benchmark 通过。首轮云端旧浏览器用例发现共享 SQLite 时复用了上一测试会话，不代表生产重复执行；P1 测试以真实 UI 新建独立会话，保留原有不重复断言。
- P1 Node 22.23.2：frozen lock 安装、63 项核心测试、类型、Lint、构建通过；SQLite 3.51.3 及 FTS5 trigram 实测可用。Playwright MCP 0.0.88 使用独立安装、真实 Chromium 158 本地静态网页验证审批、导航、快照与持久结果。该烟测只在明确的一次性测试环境关闭浏览器沙箱，产品配置不允许自动回退。
- 模型、SearXNG HTTP 和 Tavily 请求契约使用明确 Mock 或本地服务器验证；云环境公网 DNS（example.com）返回 EAI_AGAIN，故没有宣称真实公网网页或付费模型已端到端验证。

- 最终 Node 22.23.2 实机 14/14 Chromium E2E 全通过，包含既有 10 项浏览器回归与新增联网、文档、产物、记忆/任务测试；缓存 benchmark 7 个变体各 8/8 断言通过（仅确定性模拟，不宣称真实供应商缓存命中）。

- CI 追踪：PR 矩阵全部通过后进一步定位 push 端偶发记忆 E2E 超时：旧断言可能误命中编辑框的未保存文本，提前关闭弹窗。用实际 POST 响应与已保存条目断言、明确关闭弹窗替代，不弱化功能验收。最低 Node 22.18.0 实机复验完整 63/63 Vitest、14/14 Chromium E2E，并重复记忆/任务中心用例 3/3 通过。
