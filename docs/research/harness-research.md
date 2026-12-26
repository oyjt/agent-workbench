> 历史能力审计：记录当时实测结果，不是当前项目规范；当前实现以 ../architecture.md 为准。

# Harness 优化源码与 SDK 能力审计

调研：2026-12-24，基于 Agent Workbench v0.5.0 `4c15c5c5cf1ff80971a139d20ad8068acbfc3ffc`。直接 clone 四个公开仓库并读取对应 Commit 的源码。本次仅在 feature/harness-optimization，不清空历史或修改 main。用户确认从原生 HTML 前端迁移 React + Tailwind v4 + shadcn/ui，按需复用 AI Elements。

## Pi Agent

Commit: [3065853127b223e54ad207b45bb29f8bfda23239](https://github.com/earendil-works/pi/tree/3065853127b223e54ad207b45bb29f8bfda23239)

- [packages/agent/src/agent-loop.ts](https://github.com/earendil-works/pi/blob/3065853127b223e54ad207b45bb29f8bfda23239/packages/agent/src/agent-loop.ts)：Agent Core/Loop 以 AgentMessage 处理，LLM 边界转换消息，事件流、tool 执行；declareToolChanges 比较已提交 transcript 的工具集合与实际 runtime 集合，系统消息记录 toolsAdded/Removed。其协议专用，不能假设 Vercel provider 支持相同的线协议。
- [packages/coding-agent/src/core/agent-session.ts](https://github.com/earendil-works/pi/blob/3065853127b223e54ad207b45bb29f8bfda23239/packages/coding-agent/src/core/agent-session.ts)：会话驱动执行、setActiveToolsByName、direct/deferred/codemode exposure，状态统计，缓存预热及队列。借鉴独立能力目录及不变的基础 loadout；不引入主动收费预热。
- [packages/coding-agent/src/core/extensions/types.ts](https://github.com/earendil-works/pi/blob/3065853127b223e54ad207b45bb29f8bfda23239/packages/coding-agent/src/core/extensions/types.ts)：Extension API registerTool/registerCommand、context/context_with_system、before_agent_start、session_before_compact 等事件；使用明确上下文，注册和执行生命周期分开。
- [packages/coding-agent/src/core/extensions/loader.ts](https://github.com/earendil-works/pi/blob/3065853127b223e54ad207b45bb29f8bfda23239/packages/coding-agent/src/core/extensions/loader.ts)：加载扩展，收集路径和来源，模块包装；不复制动态依赖安装与项目自动执行。
- [packages/coding-agent/src/core/extensions/runner.ts](https://github.com/earendil-works/pi/blob/3065853127b223e54ad207b45bb29f8bfda23239/packages/coding-agent/src/core/extensions/runner.ts)：将事件分发到扩展，按执行顺序处理结果；最小实现显式 register/on 与运行边界。
- [packages/coding-agent/src/core/resource-loader.ts](https://github.com/earendil-works/pi/blob/3065853127b223e54ad207b45bb29f8bfda23239/packages/coding-agent/src/core/resource-loader.ts)：统一扩展、skills、prompts、themes、context files 加载与刷新，不把所有内容注入 prompt。
- [packages/coding-agent/src/core/system-prompt.ts](https://github.com/earendil-works/pi/blob/3065853127b223e54ad207b45bb29f8bfda23239/packages/coding-agent/src/core/system-prompt.ts)：以明确选项生成稳定 prompt；自定义工具摘要/指南只在相应配置启用时参与构造。
- [packages/coding-agent/src/extensions/tool-search/tool.ts](https://github.com/earendil-works/pi/blob/3065853127b223e54ad207b45bb29f8bfda23239/packages/coding-agent/src/extensions/tool-search/tool.ts)：搜索目录、延迟激活工具，data exposure 与实际可执行列表分离；Vercel SDK 已有 toolSearch，无需复制。
- [packages/coding-agent/src/core/session-manager.ts](https://github.com/earendil-works/pi/blob/3065853127b223e54ad207b45bb29f8bfda23239/packages/coding-agent/src/core/session-manager.ts)：Append-only session entries / 分支上下文 / compaction entry，保存原始历史而非只保留压缩摘要。
- [packages/coding-agent/src/core/compaction/compaction.ts](https://github.com/earendil-works/pi/blob/3065853127b223e54ad207b45bb29f8bfda23239/packages/coding-agent/src/core/compaction/compaction.ts)：估算 token 与上下文阈值，保留完整近期轮次，摘要和历史裁切不破坏工具交互。
- [packages/ai/src/providers/all.ts](https://github.com/earendil-works/pi/blob/3065853127b223e54ad207b45bb29f8bfda23239/packages/ai/src/providers/all.ts)：provider registry、模型适配，借鉴直接 provider 实例，不重复建立底层协议。
- [packages/coding-agent/src/modes/interactive/theme/theme-tokens.ts](https://github.com/earendil-works/pi/blob/3065853127b223e54ad207b45bb29f8bfda23239/packages/coding-agent/src/modes/interactive/theme/theme-tokens.ts)：语义化 theme token 与 UI 分离。
- [packages/coding-agent/src/modes/interactive/theme/theme-controller.ts](https://github.com/earendil-works/pi/blob/3065853127b223e54ad207b45bb29f8bfda23239/packages/coding-agent/src/modes/interactive/theme/theme-controller.ts)：主题选择及系统色彩变化独立于 Agent 会话。
- [packages/coding-agent/src/core/package-manager.ts](https://github.com/earendil-works/pi/blob/3065853127b223e54ad207b45bb29f8bfda23239/packages/coding-agent/src/core/package-manager.ts)：扩展包解析、资源来源、安装/配置；P2 仅评估本地 bundle，避免网络自动安装。

## DeepSeek Harness

Commit: [e018ed8b99eca2bef24dcd5299146e4e9ab002c4](https://github.com/deepseek-ai/deepseek-harness/tree/e018ed8b99eca2bef24dcd5299146e4e9ab002c4)

- [packages/boot/app-boot/src/profile-plugins.ts](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/boot/app-boot/src/profile-plugins.ts)：配置驱动插件来源和组合；不复制 Cordis DI、进程权限桥。
- [packages/bundle/sdk-preset/presets/standard.patch.yml](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/bundle/sdk-preset/presets/standard.patch.yml)：配置组合 persona、工具、skills 和权限等，非每个 preset 独立 loop。
- [packages/preset/agent-preset-registry/src/composition-inventory.ts](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/preset/agent-preset-registry/src/composition-inventory.ts)：组合 inventory 明确 preset 能力来源；借鉴简洁白名单。
- [packages/core/system-prompt/src/admission.ts](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/system-prompt/src/admission.ts)：named section 按 order/name 管理，已提交文本不变则无增量；变化 append replacement/retirement，必要时全量 reset。
- [packages/core/system-prompt/src/projection.ts](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/system-prompt/src/projection.ts)：从 session log 折叠已接纳 section，压缩后需重建的标记；只在实际 commit 后推进投影。
- [packages/core/agent-loop/src/runtime-context.ts](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/agent-loop/src/runtime-context.ts)：RuntimeContextProjection 对比已保留 snapshot，不变不注入；变更以新 user reminder 说明替代以前事实，clear 与 compaction 都有明确语义。此处为上下文数据，不提升外部内容权限。
- [packages/core/agent-loop/src/agent.ts](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/agent-loop/src/agent.ts)：ToolStep.capture 冻结每步可调用工具，构造 request/context 和 tool-addition/removal 记录；事件与会话持久化分离，cache 前缀优化不绕过 tool scope。
- [packages/core/tools/src/registry.ts](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/tools/src/registry.ts)：工具 registry 可按 Agent/Preset scope 解析，冲突 fail-closed。
- [packages/core/tools/src/pipeline.ts](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/tools/src/pipeline.ts)：分批执行工具，固定本步 bindings 和安全边界。
- [packages/core/tool-registry-ptc/src/ptc.ts](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/tool-registry-ptc/src/ptc.ts)：programmatic tool calling 需要调用者路由、执行策略、状态；本项目不增加任意代码执行。
- [packages/compaction/compaction-basic/src/summarizer.ts](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/compaction/compaction-basic/src/summarizer.ts)：保留近期消息和任务状态，摘要与模型策略关联。
- [packages/compaction/compaction/src/checkpoint.ts](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/compaction/compaction/src/checkpoint.ts)：压缩 checkpoint 同会话持久化边界。
- [packages/core/session/src/store.ts](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/core/session/src/store.ts)：事件与 session storage 边界。
- [packages/api/session-controller/src/client/sessions/session.ts](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/api/session-controller/src/client/sessions/session.ts)：client/server 事件驱动 session 视图，不把运行状态交给 UI。
- [packages/client/ui-theme/src/theme-settings.ts](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/client/ui-theme/src/theme-settings.ts)：主题设置持久化，偏好与 Agent runtime 解耦。

Pi bridge：本次 HEAD 仅定位到实验 WebWorker 的 pi-coding-agent 外部包入口及公开扩展接口，未把兼容性宣称为完整稳定的 Pi Extension API 复刻，不引入 bridge。

## Vercel AI SDK / AI Elements

Commit [d772fe3868e9822eab3fe91aacef2b34a050f0d4](https://github.com/vercel/ai/tree/d772fe3868e9822eab3fe91aacef2b34a050f0d4)，现有锁定 ai 7.1.20，实际已安装正式包；HEAD 仅源码参考，新增功能须验证锁定版本。

- [packages/ai/src/agent/tool-loop-agent.ts](https://github.com/vercel/ai/blob/d772fe3868e9822eab3fe91aacef2b34a050f0d4/packages/ai/src/agent/tool-loop-agent.ts)：Agent loop、prepareStep、callbacks，保留。
- [packages/ai/src/generate-text/prepare-step.ts](https://github.com/vercel/ai/blob/d772fe3868e9822eab3fe91aacef2b34a050f0d4/packages/ai/src/generate-text/prepare-step.ts)：允许每步动态 messages、activeTools、call settings；messages override 作为后续步 base，不能直接将压缩后的投影覆盖完整历史。
- [packages/ai/src/tool-search/prepare-tool-search.ts](https://github.com/vercel/ai/blob/d772fe3868e9822eab3fe91aacef2b34a050f0d4/packages/ai/src/tool-search/prepare-tool-search.ts)：generation-local discovery state，从 history 恢复，先 capture 当前可执行工具再发现下一步；activeTools/caller eligibility。
- [packages/ai/src/tool-search/tool-search.ts](https://github.com/vercel/ai/blob/d772fe3868e9822eab3fe91aacef2b34a050f0d4/packages/ai/src/tool-search/tool-search.ts)：官方 toolSearch + deferLoading，限额与搜索。
- [packages/ai/src/types/usage.ts](https://github.com/vercel/ai/blob/d772fe3868e9822eab3fe91aacef2b34a050f0d4/packages/ai/src/types/usage.ts)：统一 input/cacheRead/cacheWrite/output/reasoning 及 raw usage；undefined 不是 0。
- [packages/anthropic/src/get-cache-control.ts](https://github.com/vercel/ai/blob/d772fe3868e9822eab3fe91aacef2b34a050f0d4/packages/anthropic/src/get-cache-control.ts)：Anthropic message cache breakpoints，providerOptions 生效边界。
- [packages/anthropic/src/convert-anthropic-usage.ts](https://github.com/vercel/ai/blob/d772fe3868e9822eab3fe91aacef2b34a050f0d4/packages/anthropic/src/convert-anthropic-usage.ts)：Anthropic 输入包含 cache read/write，统一 SDK 字段，避免二次加算。
- [packages/openai/src/chat/convert-openai-chat-usage.ts](https://github.com/vercel/ai/blob/d772fe3868e9822eab3fe91aacef2b34a050f0d4/packages/openai/src/chat/convert-openai-chat-usage.ts)：OpenAI Chat cached prompt details 与 reasoning 映射；不猜测兼容接口营销字段。
- [packages/ai/src/generate-text/tool-fingerprint.ts](https://github.com/vercel/ai/blob/d772fe3868e9822eab3fe91aacef2b34a050f0d4/packages/ai/src/generate-text/tool-fingerprint.ts)：官方 fingerprintTools/detectToolDrift，保留。
- [packages/harness-ai-sdk/src/ai-sdk-compaction.ts](https://github.com/vercel/ai/blob/d772fe3868e9822eab3fe91aacef2b34a050f0d4/packages/harness-ai-sdk/src/ai-sdk-compaction.ts)：官方 adapter compaction；现有 Harness Gateway-only 自定义端点阻塞 PoC 见旧审计，不强切。
- [packages/harness/src/agent/v2/harness-agent.ts](https://github.com/vercel/ai/blob/d772fe3868e9822eab3fe91aacef2b34a050f0d4/packages/harness/src/agent/v2/harness-agent.ts)：运行环境、session、审批与生命周期；完整 Harness 需满足直接 provider 条件才考虑替代。
- [packages/harness-ai-sdk/src/ai-sdk-skills.ts](https://github.com/vercel/ai/blob/d772fe3868e9822eab3fe91aacef2b34a050f0d4/packages/harness-ai-sdk/src/ai-sdk-skills.ts)：skills 发现和按需读取；原 just-bash UTF8 差异最小修补保留。
- [content/docs/03-ai-sdk-core/19-tool-search.mdx](https://github.com/vercel/ai/blob/d772fe3868e9822eab3fe91aacef2b34a050f0d4/content/docs/03-ai-sdk-core/19-tool-search.mdx)：Direct discovery 会改变 provider-visible tools，影响 KV prefix；codeMode conversation 模式可保留某些 provider-visible schema，但需要额外代码执行能力和权限，不启用。
- [content/docs/03-ai-sdk-core/22-compaction.mdx](https://github.com/vercel/ai/blob/d772fe3868e9822eab3fe91aacef2b34a050f0d4/content/docs/03-ai-sdk-core/22-compaction.mdx)：tokenUsage/onStepEnd、splitMessages/groupMessageExchanges/mapToolResults、summary markers、validateModelMessages，优先复用。
- [content/docs/03-agents/06-policy-tool-approvals.mdx](https://github.com/vercel/ai/blob/d772fe3868e9822eab3fe91aacef2b34a050f0d4/content/docs/03-agents/06-policy-tool-approvals.mdx)：SDK 工具审批与拒绝；跨进程未知副作用仍需业务 durable guard。

[AI SDK Loop Control](https://ai-sdk.dev/docs/agents/loop-control) · [OpenAI Provider](https://ai-sdk.dev/providers/ai-sdk-providers/openai) · [Anthropic Provider](https://ai-sdk.dev/providers/ai-sdk-providers/anthropic) · [Tool Search](https://ai-sdk.dev/docs/ai-sdk-core/tool-search) · [Compaction](https://ai-sdk.dev/docs/ai-sdk-core/compaction)。

AI Elements [3f8282d135ca36a51120a3400c9ff5e12bc1dc51](https://github.com/vercel/ai-elements/tree/3f8282d135ca36a51120a3400c9ff5e12bc1dc51)：README 正式公告迁移到 [shadcn/ui AI Elements](https://ui.shadcn.com/docs/ai-elements)。源码 packages/elements/src/{message,conversation,tool,reasoning,code-block}.tsx。MessageResponse 引入 Streamdown，Tool 使用 AI SDK UIMessage parts，Reasoning 需要真实 reasoning 数据（v0.7 仅下发 Provider 实际返回的文本推理，不下发签名、加密内容或原始元数据），CodeBlock Shiki 按需。仅复用满足真实数据契约且可用的 registry 组件，不复制整套旧包。

## 当前模块 Capability Audit

|当前模块|SDK / 参考实现|结论、风险|
|---|---|---|
|agent/index、chat|ToolLoopAgent、streamText、step callbacks；Pi Loop|保留官方循环，配置稳定 prompt、deterministic tools、usage 和 prepareStep；不再写第二个循环。|
|agent/context|splitMessages、mapToolResults、validateModelMessages；Pi/DSH compaction|替换只裁掉旧轮次的字符算法为可恢复投影；完整历史不丢失；硬预算无法安全满足则暂停，不误删待审批链。|
|providers/config|官方 OpenAI Chat、Anthropic、OpenAI Compatible|保留直连。Anthropic explicit cacheControl；OpenAI cache key/自动缓存按实际 Chat API；兼容接口不假定协议。|
|storage/index/scope|SDK fingerprintTools，tokenUsage；Pi session|SQLite 保留，增量 usage、context snapshot、压缩记录；官方 SDK 不提供应用业务 session DB/approval 原子性。|
|policy/effect-guard|SDK approval、Policy；DSH scoped registry|保留业务强制 ask/deny 和工具效果幂等 guard；不得通过插件同名或搜索绕过。|
|skills|SDK harness helper；Pi resources|保留 UTF-8 安全读取，稳定元数据排序，工具按需加载；不重复安装技能包。|
|mcp|官方 createMCPClient stdio/HTTP|保留，排序与名称隔离；官方 deferLoading + toolSearch。|
|sandbox|官方 just-bash / tool-bash|保留虚拟环境，不宣称 OS 隔离；宿主目录只读复制，无权限放宽。|
|workflow|官方 WorkflowAgent/Local World|保留持久任务流程及恢复、安全批准；不重写、未验证的 chat 优化不自动扩展到 durable workflow。|
|web|官方 UI 流协议、React useChat/transport；AI Elements/shadcn|React 迁移已获用户确认；复用已有可信 server 状态，不让客户端上传任意历史或密钥。|
|扩展/主题/preset|Pi loader / DSH scoped composition|新增最小显式可信注册接口、preset 与 theme tokens；默认不自动执行第三方代码、动态安装或任意 PTC。|
|扩展包|Pi package manager|P2 评估本地 manifest 与现有注册；不引入市场/沙箱/兼容桥。|

**缓存效率边界**：稳定前缀是条件，不是实测命中率。供应商实际缓存读取取决于模型、缓存协议、TTL、阈值、并发、序列化和工具声明。所有 Mock benchmark 只报告模拟数据、真实本地耗时与前缀稳定性，不声称真实模型省钱。真实付费测试另行确认。

基线实测：Node 24 + pnpm frozen lockfile 成功，npm registry 正式 latest ai 7.1.20 与现有锁定一致；`pnpm check` typecheck/lint、完整 9 文件/32 测试（含 Workflow 真中断测试）与 build 全部通过。已安装 OpenAI Chat 源码明确序列化 prompt_cache_key，GPT-6 后 retention 选项不同；Anthropic 源码存在 cacheControl 断点。不会自动传不受模型支持的 retention。

## Phase 5 复用结论（实际代码）

| 组件/能力 | 策略 | 原因 |
| --- | --- | --- |
| shadcn Button、Dialog、Collapsible | 官方 new-york-v4 registry 源码 | 基础交互及无障碍语义；按需保留，Radix 依赖，不安装所有组件 |
| AI Elements Task | 官方 task registry 源码 | 持久任务实际计划、步骤与产物，直接映射现有 API，不参与调度 |
| Message、Conversation | 轻量 React 页面 | 既有历史/流式状态由 Hono 权威管理；不复制 useChat 状态、不强制加 Streamdown |
| Tool | 现有官方 UIMessage stream + Collapsible | 实际工具名、参数、结果和审批，兼容后端既有批准记录；不重复 AI SDK 流解析 |
| Reasoning | 暂不启用 | 后端默认不下发内部推理，无真实数据就不能生成输出 |
| Prompt Input | 原生 textarea + Button | 单文本输入、Enter/Shift+Enter、流式停止；不预引入上传、音频等依赖 |
| Code Block | 轻量 CodeOutput | JSON/unified diff 语义色；Shiki 全语言高亮暂未引入 |
| Plan | Task + 真实 Workflow 计划 | 当前已有有限结构化计划，不需要另一个编排/状态层 |
| Canvas、Node、Edge | 暂不启用 | 本专项非 DAG 编辑器，不引入 React Flow 或图编辑能力 |

实际复用源、许可证及下载来源见 [第三方组件说明](../../apps/web/THIRD_PARTY.md)。本次 Web 新增依赖为 React/DOM 19.3.1、Radix UI 1.9.1、Lucide React 1.96.0、class-variance-authority 0.7.1、clsx 2.1.1、tailwind-merge 3.7.3，Tailwind 4.3.5 保持不变；开发依赖 Playwright 1.66.1。没有 Vite、React Router、状态库或额外构建器。
