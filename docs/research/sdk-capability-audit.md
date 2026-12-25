> 历史能力审计：记录当时实测结果，不是当前项目规范；当前实现以 ../architecture.md 为准。

# SDK 能力审计（Phase 0）

> 此文包含 v0.5.0 历史决策与审计结果；生产级 Monorepo 及统一 Runtime 以 [当前架构](../architecture.md) 为准。

审计日期：2026-12-24。以 npm registry 的实际 latest 稳定发布、安装的版本化源码/文档以及本地可重复运行的 PoC 为依据。真实服务使用本地 HTTP / stdio mock，不用真实模型密钥；结论仅覆盖测试的场景，不声称真实模型效果或全面安全认证。

## 版本

| 包 | 验证版本 | 定位 |
|---|---:|---|
| ai | 7.1.20 | Core、Agent、UI、compaction、Policy |
| @ai-sdk/openai | 4.0.144 | OpenAI Chat/Responses 适配 |
| @ai-sdk/anthropic | 4.0.128 | Anthropic Messages 适配 |
| @ai-sdk/openai-compatible | 3.0.112 | 本地/第三方兼容接口 |
| @ai-sdk/harness / @ai-sdk/harness-ai-sdk | 2.0.14 / 1.0.14 | V2 审计测试；不作为产品 Agent Runtime |
| @ai-sdk/mcp | 2.0.122 | 官方 AI SDK MCP client 与工具适配 |
| @modelcontextprotocol/sdk | 1.32.3 | 真实 MCP server 测试 fixture；产品端不必重复实现协议 |
| @ai-sdk/sandbox-just-bash | 1.0.226 | 虚拟 Bash/文件系统，实验性 |
| @ai-sdk/tool-bash | 2.0.20 | 官方 Bash 工具 |
| @ai-sdk/workflow | 2.0.142 | WorkflowAgent |
| workflow / @workflow/world-local | 5.13.2 / 5.7.3 | 官方编排及本地 SQLite World |
| Hono / Zod | 5.0.5 / 4.6.7 | HTTP、业务输入校验 |
| @hono/node-server | 2.1.13 | 本地 HTTP |
| Node.js / pnpm | 24.24.0 / 11.25.0 | 执行与包管理 |

npm 查询 `@ai-sdk/skills`、`@ai-sdk/policy`、`@ai-sdk/sandbox-local` 返回 404；不是可安装的正式模块。Skills、Policy 是现有 SDK/Harness 的能力，而不是凭名称虚构新依赖。官方沙箱适配器包括 `@ai-sdk/sandbox-vercel`（托管 VM，需要凭据，未实际启动）和 `@ai-sdk/sandbox-just-bash`。Tailwind CSS v4.3.5 及 @tailwindcss/cli v4.3.5 已核对发布，Phase 4 才引入。

## 能力矩阵与实际证据

| 模块 | 实测 | 决策 |
|---|---|---|
| Core | 真实 HTTP 非流式/流式，Output.object 结构校验，MockLanguageModelV4 | 直接使用 generateText、streamText、Output.object |
| Provider | OpenAI Chat、Anthropic Messages、Compatible 均命中测试服务器 Base URL，使用假密钥；不经 Gateway | 官方三个 provider 工厂；仅自定义配置 |
| Agent | ToolLoopAgent 自动执行工具，真实求和结果进入下一次模型请求，isStepCount 限制轮次 | 不写自研循环 |
| Context | splitMessages(keepCurrentTurn) 保留工具链，validateModelMessages 通过 | 官方 compaction helper；业务选择预算，SQLite 保留原记录 |
| Harness V2 | 实例包装自定义兼容 provider 的 ToolLoopAgent，设置 direct auth，实际拒绝；源码明确限定 AI Gateway | 不使用该 harness adapter；仅最薄环境组合 |
| Skills | readWorkDirSkillsV2 能发现技能；组合 just-bash 时中文正文被破坏，而 sandbox.readTextFile 返回正确 UTF-8 | 元数据发现/按需 UTF-8 加载用小型本地适配；不自动运行脚本 |
| MCP | 实际官方 stdio 和 Streamable HTTP server，createMCPClient.tools() 发现并执行 echo | 官方 client，应用管理信任、命名冲突、审批和关闭；不自研协议 |
| Sandbox | official just-bash overlay 能读项目文件，虚拟写入不修改原文件，测试外部文件读取失败；resume(sandboxId) 明确抛错；官方 Bash tool 在虚拟环境执行 | 仅声称虚拟执行与已验证的文件边界，不是 OS/VM 隔离；宿主真实命令默认不开放 |
| Policy | toolApproval 'user-approval' 暂停，false 不执行，true 执行；再次提交同一已批准历史副作用从 1 变 2 | SDK 审批 API，应用须存储可信请求、一次性审批及持久执行记录，不能信任前端自己构造历史 |
| Workflow | Standalone CLI 编译 + Hono flow route + Local World SQLite；独立进程 SIGKILL 后重启，hook 恢复且已完成前置步骤只执行一次；普通失败可重试，取消成功 | 不引入 Nitro；使用官方 workflow build、start/getRun/resumeHook；单一进程持有 World |
| WorkflowAgent | 官方模型工厂 `'use step'` 在 durable model step 内构造兼容 provider，真实本地 HTTP 直连返回结果 | 可作为持久任务 Agent；凭据在 host step 内获取，不进入 workflow 参数 |
| 重试与副作用 | 测试非幂等步骤 maxRetries=0，写入外部标记后进程被杀，恢复后 run failed、标记仅一条；允许 maxRetries=1 的失败步骤实际再次执行 | 已完成步骤 replay ≠ exactly-once。外部副作用步骤禁自动重试，应用另设幂等键/SQLite 执行账本；未知状态必须人工核实 |
| UI | ai/ui DefaultChatTransport + readUIMessageStream 消费 SDK SSE 响应；纯 JS 环境中运行，无 React | 使用官方协议、transport 与 reader；轻量 DOM 负责渲染及明确审批按钮 |

### 关键限制

1. Harness V2 是契约，多 provider 适配器可有各自认证能力；此处验证的是官方 `harness-ai-sdk@1.0.14`，不能把其他 Harness 的能力当成它的能力。安装源码 `src/ai-sdk-drive.ts: resolveModel` 拒绝非 ai-gateway；`createAiSdk({ agent })` 只保留符合 provider/model slug 的 model 字段，否则使用默认 Gateway 模型。因用户要求自定义 Base URL，不能采用这一适配器。Core 和 WorkflowAgent 的直连均实测可用。
2. Just-bash 是进程内解释器，不是 OS 安全边界，也不支持原生 npm、git、任意宿主命令。overlay 只保证本次验证的复制写入语义，不能作为对恶意代码完全隔离的证明。默认不把整台机器或含密钥目录挂入沙箱。跨进程恢复时不能恢复虚拟进程原状；持久任务必须从明确的可恢复数据重建，未确认的外部写入不得重放。托管 Vercel Sandbox 需云账号/凭据，不在本地测试中直接承诺。
3. Local World 官方文档将它定位为开发用、单机 SQLite；本地重启恢复能力实测符合单用户 Workbench MVP。官方文档指出启动恢复可能释放旧执行租约，多个活跃进程共享数据目录会导致重复执行。因此 CLI 不各自启动同一 World；由单进程 owner 持有，避免同时多个恢复 worker；不宣称分布式生产保障。
4. SDK 内建 Policy 决策不是业务授权系统；模型不能提供权限。外部工具注解不可信，MCP 和文件访问/执行必须经过配置与人工审批。副作用出现在执行与结果持久化之间时，没有通用的 exactly-once 保证。
5. 官方 UI 协议可以不用 React，但需要应用把可信会话历史、审批、工具结果落盘，并在 DOM 中安全呈现；不接收客户端伪造的历史。浏览器端真实界面测试在 Phase 4。

## 可重复验证

```bash
pnpm install --frozen-lockfile
pnpm check
```

- `tests/core.audit.test.ts`：Core/Provider/Agent/Policy/Context/UI；
- `tests/environment.audit.test.ts`：真实 MCP、官方 Sandbox、Skills UTF-8、Harness 认证否定测试、Bash；
- `tests/workflow.audit.test.ts`：真实子进程重启、SQLite 文件、hook、retry、cancel、未知副作用、WorkflowAgent 直连；
- `workflows/audit.ts`、`tests/fixtures/workflow-server.mjs`：官方编译和 Hono 本地 flow handler 的最小 PoC。生成文件不提交。

## 官方资料

- [AI SDK Core tools 和审批](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)
- [Provider Registry](https://ai-sdk.dev/docs/ai-sdk-core/provider-management)
- [ToolLoopAgent](https://ai-sdk.dev/docs/reference/ai-sdk-core/tool-loop-agent)
- [Compaction](https://ai-sdk.dev/docs/ai-sdk-core/compaction)
- [AI SDK Harness adapter](https://ai-sdk.dev/providers/ai-sdk-harnesses/ai-sdk)
- [Harness V2 migration](https://ai-sdk.dev/docs/ai-sdk-harnesses/migrating-from-v1-to-v2)
- [WorkflowAgent](https://ai-sdk.dev/docs/agents/workflow-agent)
- [Workflow Local World](https://useworkflow.dev/docs/worlds/local)
- [Workflow standalone integrations](https://useworkflow.dev/docs/how-it-works/framework-integrations)
- [MCP client](https://ai-sdk.dev/docs/ai-sdk-core/mcp-tools)
- [UI Transport](https://ai-sdk.dev/docs/ai-sdk-ui/transport)
- [Vercel just-bash 源码和安全模型](https://github.com/vercel-labs/just-bash)
