# Agent Workbench 扩展体系前置审查（阶段 0）

审查日期：2026-12-31（北京时间）；版本：1.1.0；基线为 [main 91775b84e9ac436d7fd4d00b8df0333dd9b1e0fe](https://github.com/oyjt/agent-workbench/tree/91775b84e9ac436d7fd4d00b8df0333dd9b1e0fe)，tree `1c7dcf8705b743f59f6adb14ffd64dde3478769d`。PR #37 已合并，审查时无开放 PR。阶段 0 只读审查业务代码；以下是已验证事实与建议的区别，不代表 A—F 已实施。

## 1. 总结

项目不是从零开始：已经有 SDK 工具循环、工具发现、Skill 渐进加载、MCP 双 Transport、可信本地扩展注册、Hook、CLI 命令、受管安装及工具管理。真正需要补齐的是 **可追溯的包级安装和作用域管理、安全的第三方扩展贡献、Skills 标准兼容、MCP 的非工具能力、统一 Web/CLI 调用与管理**。优先让 Skills 安装和手动选择可用，不打造插件市场、第二套工具执行器或第二套 Agent Runtime。

本次用户补充的 skills.sh 和 skillhub.cn 均值得接入；应区分外部目录（发现）与包来源（下载与校验）。公开搜索接口、正式 API 认证、版本和签名不能混为一谈。详见第 4 节。

## 2. 工程与运行时基线

| 模块 | 当前真实职责及版本 |
| --- | --- |
| 根 workspace | pnpm 11.25.0；6 个 workspace 项目；TypeScript 6.0.3、Zod 4.6.7、Vitest 4.1.12、oxlint 1.99.0、oxfmt 0.84.0、Playwright 1.66.1 |
| packages/core | AI SDK 7.1.20；@ai-sdk/anthropic 4.0.128、google 4.0.149、mcp 2.0.122、openai 4.0.144、openai-compatible 3.0.112；SQLite (node:sqlite)、安全文件/网络/执行工具、Run 存储 |
| packages/protocol | 浏览器兼容 Zod 协议、类型、事件和 settings/API 约定 |
| apps/cli | 共用 Core；原生 Node 直接运行 TS |
| apps/server | Hono 5.0.5、@hono/node-server 2.1.13、SSE、配置和会话调度 |
| apps/web | React 19.3.1、Radix UI 1.9.1、shadcn/ui 源码组件、Tailwind 4.3.5、Streamdown 2.8.4、esbuild 0.28.2；不是 Vite 或 Vue 项目 |

源码依据：根及各子包 `package.json`、`pnpm-workspace.yaml`、锁文件、`.nvmrc`、`.github/workflows/ci.yml`。各核心 SDK 和 Hono Node Server 仍在真实运行包中，不应删除。当前 engines **>=22.18.0**，开发 `.nvmrc` 22.23.2；CI 22.18.0 / 24.x / 26.x，24.x 执行 E2E/Eval。任务单写的 22.13.0 与实际执行方式直接冲突：`docs/runtime/node-compatibility.md` 记录旧版默认不支持直接运行 TS；22.18.0 才默认开启类型擦除。保留现行实际最低版本，不通过增加转译兼容层兑现错误承诺。若采用开发版 22.23.2 作为唯一日常 Node 22 CI，用手工最低版本冒烟保证声明真实。生产应使用已修复安全问题的 LTS 补丁；兼容环境不是生产安全认证。

实际执行链：CLI / Web REST+SSE -> Core `openEnvironment` + server `ExecutionCatalog` -> `streamChat` -> `createAgent` -> SDK `ToolLoopAgent` -> Policy/审批/guard/SDK 工具调用 -> SQLite `AppStore` (Run、Checkpoint、审批、effect ledger、plan、verification、event、artifacts) -> 会话和消息展示。Provider 原生服务端工具是独立授权的模型请求能力，不应伪装成本地 Function Tool。

## 3. 能力矩阵与源码证据

以下路径均相对于固定 main；点击 [基线树](https://github.com/oyjt/agent-workbench/tree/91775b84e9ac436d7fd4d00b8df0333dd9b1e0fe) 可定位。行号为该 SHA 的源码位置。

| 能力 | 状态 | 证据/差距与建议 |
| --- | --- | --- |
| 官方 Agent Loop、多 Provider | 已有，保留 | `packages/core/src/agent/index.ts:33` 创建 ToolLoopAgent、工具排序、单工具并发、step/length 停止、maxRetries=0、SDK approval；`providers/index.ts:39,65` 原生搜索及百炼请求参数。不要重写 SDK。 |
| 工具 Registry / Tool Discovery | 部分 | `agent/environment.ts` 汇总 builtin/workspace/skill/mcp/extensions；`agent/deferred.ts:5` 已用 SDK toolSearch/deferLoading/activeTools；`apps/server/src/execution-catalog.ts:128-184` 另构造目录，`protocol/src/search.ts:31` ToolInfo 无结构化来源/状态/owner；运行时特有工具动态绑定。只统一描述与名称检查，避免再造执行器。 |
| Policy/审批/副作用 | 已有，关键边界 | `policy/index.ts:105-160` deny 最严格、未注册拒绝、未知工具默认 ask、限制路径时禁止通用 MCP/扩展；`tools/effect-guard.ts:7-87` 复核审批、claimEffect/cached/blocked/uncertain；不能由扩展或远程清单提高权限。 |
| 会话/Run/Checkpoint/Resume | 已有 | `storage/index.ts:987-1051,1464-1576,1691,2293` 消费审批、保存 checkpoint、预算；`storage/scope.ts:15-100` SDK fingerprintTools+配置上下文，原生能力单独参与安全绑定；`storage/schema.ts:84-119` 真实事件/验收/计划/账本。保持未完成状态和副作用恢复，不恢复独立任务中心。 |
| Streaming | 已有 | `agent/chat.ts:595-693,728-817,901-1107` 真实模型请求预算、reasoning/tool-input 流、工具错误、finishReason、完成守卫、有限续接；现行 Web 和 CLI 使用相同核心。只针对新增贡献增加真实生命周期事件。 |
| Context compact | 已有 | `agent/context-snapshot.ts:399-418` 候选与预算拒绝；`apps/web/components/settings-dialog.tsx:308-331` 用户显式自动压缩开关；PR37 已合并，80% 触发条件下安全归档旧纯文本，默认关闭，不把归档等同模型语义摘要。无需另起 compact 引擎。 |
| Skill discovery + progressive disclosure | 部分 | `skills/index.ts:7-88` Metadata 与 `load_skill` 按需正文、启动 SHA-256 读时校验；路径 `tools/safe-files.ts:6-42` 检查普通文件、真实路径、软硬链接、读前后 inode/mtime/ctime、UTF8；`agent/environment.ts:63-104` 多源组合、preset allowlist。已有自动选择能力（由模型实际调用，不是自动执行任意脚本）。 |
| Agent Skills 规范 | 部分 | `parseSkillText` 是简单逐行正则，description 最大 240，允许下划线及尾连字符、连续短横；不是完整 YAML。官方 name 1–64、无前后/连续短横、目录匹配、description<=1024、可选 metadata/license/compatibility/allowed-tools；不能宣称标准兼容。仅正文 32KB 上限是合理产品限制，可保留。资源目录、脚本引用、独立手动选择不足。 |
| 内置/全局/项目级 Skills | 部分 | 仓库 `skills/analysis/SKILL.md`、`skills/document-generation/SKILL.md`；`.env.example` 的 `AGENT_SKILLS_DIR` 为显式选择，不自动全局扫描。没有独立受信项目级目录及可治理包快照。 |
| Skills 安装/启停/更新 | 部分 | `config/managed-tools.ts:19-55,100-330` 仅单文件纯文本、最多 8 份及 512KiB 总清单、校验敏感凭据、原子锁及版本、确认暂存、重启才激活。无 Git/目录/资源、有来源版本的更新及禁用。已有卸载与预览不可重复开发。 |
| MCP Tools stdio/HTTP | 已有 | `mcp/index.ts:27-105,124-165,215-389` @ai-sdk/mcp/createMCPClient、HTTP redirect error、5s 握手+分页 8 页/64 tools、节点故障独立关闭、探测元数据连接不可执行、实际运行独立连接；`mcp/stdio.ts` 真实子进程所有权。保留。 |
| MCP 管理、Resources/Prompts/OAuth | 部分 | `apps/server/src/chat.ts:427-489` 管理、测试、Skill 预览接口；当前可信服务端 JSON headers/env 配置，没有安全的 Web config editor、Resources/Prompts UI/调用、OAuth 用户流程、实时列表变更。锁定 SDK 声明 `@ai-sdk/mcp/dist/index.d.ts:1214,1379-1406` 已有 authProvider、list/readResources、list/getPrompts，优先 SDK。SDK 支持不等于应用已集成。 |
| 扩展 Registry/Plugin | 部分且边界重要 | `extensions/index.ts:54-218` 已有 ExtensionAPI、ID/name 校验、本地注册 tool/command/prompt/context/skillDirectory/theme/UI 文本、启动指纹和 seal，显式 `AGENT_TRUST_LOCAL_EXTENSIONS=1` 动态 import 本地 JS/TS；享宿主进程权限，非隔离。不能把它开放给第三方市场。需同一目录的声明式贡献，不新增并行 registry。 |
| Hooks | 部分 | `extensions/index.ts:165-183` collectContext、emit；`agent/chat.ts:256,677,1264-1286` run:start/step 在 deadline 内、run:end 仅完成后 1s 旁路；`agent/environment.ts:378` close；`agent/abortable.ts` Promise.race 只限制等待。无安全的第三方 hook 处理器；不机械添加所有事件。 |
| Commands | 部分 | `apps/cli/src/index.ts:439-446` 可信扩展命令；`apps/web/lib/composer-shortcuts.ts` 六个内置 Web shortcut，`components/chat/composer-shortcuts.tsx` 已有搜索键盘交互。缺 Skill 引用、受控 Plugin command 共用描述；Web 内置打开面板/CLI 终端行为无需强行相同。 |
| UI | 部分 | `apps/web/components/tool-manager.tsx:102-229` Tools/MCP/Skills 三个 Tab、`tool-installations.tsx` 受管确认；`settings-dialog.tsx:331-423` preset 对 Skills/Tools 选择；无统一来源版本、包文件、启停、插件详情、外部搜索及手动 Skill chips。复用现有 Dialog/Tabs/Command/Settings，避免新组件库。 |

现有测试说明：`tests/extensions.test.ts` 涵盖本地可信加载、defer discovery、context、真实 SDK 终态与超时；`tests/managed-tools.test.ts` 有清单安全及真实 Hono 子进程重启；`tests/mcp-resilience.test.ts` 有真实 stdio/Streamable HTTP、分页、关闭、CLI、重启/故障；E2E `tool-installations.spec.ts`、`composer-shortcuts.spec.ts` 已覆盖基础入口。已有能力仅回归，不复制测试。

### 必须优先处理的结构与信任风险（源码分析，不冒充已复现攻击）

1. `ExtensionRegistry.add` 在 setup 成功前逐项修改 registry；异常后的半注册、close、上下文贡献异常和多个来源碰撞需在 A 做事务式收集/提交。`reserved` 是静态清单，工具源及命令名可能随发展漂移；MCP 合成名如 `mcp_a_b_c` 存在不同 server/tool 分割但同名的可能，不能依赖 `Object.assign` 最后覆盖，必须全局 collision fail closed。当前启动工具列表、运行时动态工具列表与目录由不同文件构造，增加来源描述时优先消除重复判断。
2. `loadExtensions` SHA 只覆盖入口文件，不覆盖 import 的传递依赖；动态 import、setup、collectContext、command 与 close 是显式宿主信任。`collectContext` 在 server `chat.ts:1078` / CLI `index.ts:175` 的 start 之前等待，且自身无独立期限；`close` 未传 signal。新增第三方贡献必须不进入这些任意 JS 路径；可信宿主保留清晰警告并加等待边界，不能保证 JS 强杀或隔离。不要让 Hook 改已提交 Run、审批或预算。
3. `ManagedInstallations` 保存的是已确认文本而非包，扩展目录由本地代码提供。新来源只允许服务端下载、封闭式落盘、完整包摘要、预览、CAS/确认、discovery 再验证；软硬链接、Zip Slip、zip bomb、隐藏/.git、路径切换、大小和超时必须拒绝。`allowed-tools` 只是元数据/权限申请提示，不可升权。
4. MCP HTTPS+禁止 redirect 不等同 SSRF/网络隔离 (已有 docs/guides/managed-tools.md 明示可信管理员边界)。新 UI 若允许输入 URL，必须与可明确授信的本地/私人 MCP 单独区分，默认公网 SSRF 校验，凭据服务端存储，认证重定向/issuer/resource/audience/PKCE 需验证。现行可信 stdio 路径不能被扩展清单自动启动任意安装器、shell 或命令；工具描述/资源/Prompt 都不可信。
5. 扩展安装和更新不得改变运行中/等待审批/未确定副作用 Run 的安全绑定。暂存与生效分开、active 与 desired 状态分开；旧运行不拿新权限，不以重启清空历史。新依赖不以“统一扩展”名义删除现有 SDK 或 SQLite。

## 4. Skills 生态与真实只读协议验证

调研源码：
- Vercel [vercel-labs/skills@d39719a60cc463f507bec94c362b15b2bdd08a4e](https://github.com/vercel-labs/skills/tree/d39719a60cc463f507bec94c362b15b2bdd08a4e)：`src/sources/search.ts:32-65` 使用 `/api/search`，`src/sources/skills-sh.ts` 配置路径、安全路径规范、tree hash；`src/skills/discovery.ts`、`src/agents/installer.ts`、`src/lock/local.ts` 负责发现、安装目标、版本记录。CLI 支持多 Agent 目标，不应把它的 symlink/多目标安装行为无条件放进服务端执行。
- [skills.sh API 文档](https://skills.sh/docs/api) 明确正式 v1 认证为 Vercel OIDC，提供搜索/详情/安全审计接口。对本地优先应用不能默认假设已认证。搜索服务、发布源、审计信息分别对待。公开 CLI 查询接口在开源客户端中可观察，但不等于正式稳定 API SLA。
- 腾讯 SkillHub [官方教程](https://skillhub.cn/tutorials)、[安装说明](https://skillhub.cn/install/skillhub.md)、[签名验证](https://skillhub.cn/docs/verify-signature?slug=tccli&version=1.0.0)。与讯飞的同名 `iflytek/skillhub` 项目不同，不混用其 API。公开 API 实际参考腾讯 [LoopForge@6821c29f629c861333d83660dd55b8862c389346](https://github.com/Tencent/LoopForge/tree/6821c29f629c861333d83660dd55b8862c389346)，`internal/httpapi/skillhub_client.go:258-419` 列表、版本/文件、限额、跨域去 header；`skillhub_market.go:402-495,566-582` 选择版本、写入原子快照、更新。不要执行安装文档中的 shell 命令。

本次实际 GET（2026-12-31；没有认证、用户上下文、付费 API 或安装执行）：

| 源 | 请求 | 观察 |
| --- | --- | --- |
| skills.sh | `GET https://skills.sh/api/v1/skills/search?q=react&limit=2` | 401 `authentication_required`，确认正式 API 需要 OIDC。 |
| skills.sh | `GET https://skills.sh/api/search?q=react` | 200，真实 `skills[]` 含 id, source, skillId, name, installs；示例公共结果 `vercel-labs/agent-skills/vercel-react-best-practices`。 |
| skillhub.cn | `GET https://api.skillhub.cn/api/skills?q=markdown&page=1&pageSize=2` | 200，`code=0`, `data.skills/total`；不依赖站点页面爬取。查询参数与分页语义仍需 B 阶段核验。 |
| skillhub.cn | `/api/v1/skills/tccli` | 200，返回 namespace `clawhub_sxhoio`、latestVersion `1.0.0`、securityReports。 |
| skillhub.cn | `/api/v1/skills/tccli/versions?namespace=clawhub_sxhoio` | 200；版本数组。 |
| skillhub.cn | `/api/v1/skills/tccli/files?namespace=clawhub_sxhoio&version=1.0.0` | 200；2 个文件清单，SKILL.md 4812 bytes，SHA-256 `26d4bc1d620a1601e133fc1e121426039bd574d57994ecb5fa43096f47acbd6d`。 |
| skillhub.cn | `/api/v1/skills/tccli/file?namespace=clawhub_sxhoio&version=1.0.0&path=SKILL.md` | 302 至 HTTPS `skillhub-1388575217.cos.accelerate.myqcloud.com`，独立无认证请求读取 200，4812 bytes、SHA 与文件清单完全相同。没有执行/安装该技能。 |
| skillhub.cn | `/api/v1/open/skills/tccli/versions/1.0.0/signature` | 200，返回 signed、key_id、payload、signature、content_hash/hash_version 等字段；本次**仅验证接口形状**，没有验证可信公钥链、签名或整包。不可显示“已验签”。 |

**推荐采用双源，但非自建市场。** 默认本地内置/已安装，不因商业来源不可用导致运行失败。市场查询显式触发，中文源 SkillHub 直接走服务端开放接口，skills.sh 目录走已验证 CLI 查询接口（隔离可替换、有 401/429/错误处理），或用户配置正式 OIDC 可选；安装统一从 GitHub 固定 commit、SkillHub 固定 namespace/slug/version 的清单/包、或本地导入经过相同校验。拒绝 `curl | bash`、`npx @latest` 在线执行、自动写用户其它 Agent 的目录；不注册/发布/同步所有榜单；不给模型默认访问商店，搜索词不可含自动附带的会话、密钥和工作区路径。下载、签名、hash 校验和内容安全分别显示，任何审计“安全”均非授权。

## 5. 主流扩展体系源码对照

固定 SHA 与源文件链接（阅读实际源文件，未运行竞争产品；Claude Code 仅公开组件/文档，核心闭源部分不能从仓库证明）。

| 项目 | 已读源码证据 | 取舍 |
| --- | --- | --- |
| Kimi Code Desktop 1.9.0 / CLI 2.12.0 | 两 tag 均 `e5169a94aaa857c4c0267cef7597ba9b494e8586`；[manifest](https://github.com/MoonshotAI/kimi-code/blob/e5169a94aaa857c4c0267cef7597ba9b494e8586/packages/agent-core-v2/src/features/plugin/app/manifest.ts) 解析两个 manifest 路径、组件目录及权限；[skill catalog](https://github.com/MoonshotAI/kimi-code/blob/e5169a94aaa857c4c0267cef7597ba9b494e8586/packages/agent-core-v2/src/features/skill/session/skillCatalogService.ts) 合并优先级和 reload；[CLI registry](https://github.com/MoonshotAI/kimi-code/blob/e5169a94aaa857c4c0267cef7597ba9b494e8586/apps/kimi-code/src/tui/commands/registry.ts) 内置/插件命令。 | 版本快照+同一元数据可见性及明确冲突、插件清单。不要复制大型 DI/状态系统。 |
| Kimi Code main | `fc88f7dc420257ae6f4947909ed5c676a60f6033`；[manifest](https://github.com/MoonshotAI/kimi-code/blob/fc88f7dc420257ae6f4947909ed5c676a60f6033/packages/agent-core-v2/src/features/plugin/app/manifest.ts#L50-L223)、[pluginService](https://github.com/MoonshotAI/kimi-code/blob/fc88f7dc420257ae6f4947909ed5c676a60f6033/packages/agent-core-v2/src/features/plugin/app/pluginService.ts#L97-L175) mutation queue、reload/诊断、[MCP registry](https://github.com/MoonshotAI/kimi-code/blob/fc88f7dc420257ae6f4947909ed5c676a60f6033/packages/agent-core-v2/src/features/mcp/app/mcpRegistry/mcpRegistryService.ts) 可信项目+来源合并，[ExtensionsView.vue](https://github.com/MoonshotAI/kimi-code/blob/fc88f7dc420257ae6f4947909ed5c676a60f6033/apps/desktop/src/renderer/features/plugins/ExtensionsView.vue) UI 统一入口。 | 参考扩展启停、更新失败保留和分组；不复制 Desktop UI Plugin sandbox/marketplace、Swarm、常驻任务。 |
| OpenCode main | `7daf7e7199f6a716636d9d0b8df023229cc12de8`；[skill-scan](https://github.com/anomalyco/opencode/blob/7daf7e7199f6a716636d9d0b8df023229cc12de8/packages/core/src/config/plugin/skill-scan.ts)、[plugin hooks](https://github.com/anomalyco/opencode/blob/7daf7e7199f6a716636d9d0b8df023229cc12de8/packages/core/src/plugin/hooks.ts#L15-L120) 明确事件故障通道及 scope finalizer；[host](https://github.com/anomalyco/opencode/blob/7daf7e7199f6a716636d9d0b8df023229cc12de8/packages/core/src/plugin/host.ts) 注册域；[MCP OAuth](https://github.com/anomalyco/opencode/blob/7daf7e7199f6a716636d9d0b8df023229cc12de8/packages/core/src/mcp/oauth.ts) 认证发现及凭据状态。 | 借鉴资源释放、工具前失败可拒绝，通知失败不污染结果；不要迁移 Effect/Bun 或完整插件 SDK。 |
| Codex main | `cfbdbdcc4a6308425c91e70d30fca332f1bdd530`；[loader.rs](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/core-plugins/src/loader.rs)、[parser.rs](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/skills/src/parser.rs#L22-L75) YAML 结构解析、[invocation.rs](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/skills/src/invocation.rs) 识别实际读取/调用、[command_runner.rs](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/hooks/src/engine/command_runner.rs#L223-L390) trust 验证、总 timeout。 | 借鉴可审计安装与实际调用记录；不引入 Rust 或自己的远程执行基础设施。 |
| Claude Code 公共仓库 | `43872573d7c6487c0f7d88b08fa6f385ef719717`；[marketplace.json](https://github.com/anthropics/claude-code/blob/43872573d7c6487c0f7d88b08fa6f385ef719717/.claude-plugin/marketplace.json)、[示例 hooks](https://github.com/anthropics/claude-code/blob/43872573d7c6487c0f7d88b08fa6f385ef719717/mods/agents-md/hooks/hooks.json) 是公开配置；[manifest reference](https://code.claude.com/docs/en/plugins/manifest-reference)、[skills](https://code.claude.com/docs/en/skills)、[hooks](https://code.claude.com/docs/en/hooks) 官方规范。 | Manifest 装载声明贡献、命令匹配、路径约束、调用前后语义；不复刻私有 runtime、不默认执行 hook shell。 |
| 开放规范 | [Agent Skills spec](https://agentskills.io/specification)，对应源码仓库 [83021e2be457a9b6679148719c1f6074f0ad975e](https://github.com/agentskills/agentskills/tree/83021e2be457a9b6679148719c1f6074f0ad975e)；[MCP 规范](https://modelcontextprotocol.io/specification/latest) 当前页面指向 2026-07-28，协议能力协商、Tools/Resources/Prompts；[AI SDK MCP 官方](https://ai-sdk.dev/docs/ai-sdk-core/mcp-tools) 支持对应客户端方法。 | 开放规范优先，按实际 SDK 版本与服务器协商，不强制实验扩展。 |

### 5.1 neo-chat 专项：插件与技能列表实际来源

最新 [u14app/neo-chat@08a269bb61a6058925c30828735515b853223f28](https://github.com/u14app/neo-chat/tree/08a269bb61a6058925c30828735515b853223f28)，仓库 LICENSE 为 MIT（复用具体文件仍需保留许可并核对第三方内容）。分别核对数据文件、请求入口、安装执行与 UI，结论如下。

| 来源类型 | 真实证据 | 对本项目的决策 |
| --- | --- | --- |
| Skills 内置目录 | [skillService.ts:44-47,96-105,230-242](https://github.com/u14app/neo-chat/blob/08a269bb61a6058925c30828735515b853223f28/src/services/api/skillService.ts#L44-L47) fetch 同源 `/data/skills/skills.metadata[.zh-CN/.ja].json`，再取文件；[数据目录](https://github.com/u14app/neo-chat/tree/08a269bb61a6058925c30828735515b853223f28/public/data/skills) 实读三个目录均 64 个 skill、16 分类，正文为 JSON content；例如 `concise-summary.json`。metadata 的 sourceBasis 标注 Agent Skills、OpenAI、Anthropic 为格式参考，OpenAgentSkill API/Skills Directory API 仅参考，并非实际拉取；没有 skills.sh/skillhub.cn 请求。 | 借鉴静态精选目录、分类搜索、metadata 先行/按需加载与缓存状态、手动选择；**不直接引入 64 个私有 JSON 格式或多语言目录**，继续 SKILL.md 标准，内置少量真实可用，第三方用外部目录。 |
| 通用 API 插件 | [plugins/list/route.ts](https://github.com/u14app/neo-chat/blob/08a269bb61a6058925c30828735515b853223f28/src/app/api/plugins/list/route.ts) 固定 `https://api.apis.guru/v2/list.json`，服务端安全 fetch 20s、有固定 host/响应限额，normalizeApiGuruPlugins；`src/services/api/pluginService.ts:229-270` 客户端 cache/fresh/error；`src/lib/plugin/openapi.ts`，`src/app/api/plugins/install/route.ts` 解析注册，`execute/route.ts` 依据服务端注册 ID 执行。 | APIs.guru 是 OpenAPI 目录，不是可直接安装的 Skill/Plugin；支持任意 OpenAPI 动态调用涉及服务端鉴权、受控方法、风险、SSRF、参数校验及副作用。不接此源，不复刻其服务端注册或另起工具系统。 |
| 内置 Plugin | [config/plugins.ts:340-606](https://github.com/u14app/neo-chat/blob/08a269bb61a6058925c30828735515b853223f28/src/config/plugins.ts#L596-L606) 源码静态配置 Jina Reader、天气、Unsplash、多家图像/视频及 research adapters。 | 不因竞品有就增加依赖；已有 Provider 搜索、SSRF-safe Fetch、文档/产物等真正必要能力保持。 |
| MCP catalog | [registry.ts:12-13](https://github.com/u14app/neo-chat/blob/08a269bb61a6058925c30828735515b853223f28/src/lib/mcp/registry.ts#L12-L13) 常量 `https://registry.modelcontextprotocol.io/v0.1`；[pluginService.ts:124-140,391-423](https://github.com/u14app/neo-chat/blob/08a269bb61a6058925c30828735515b853223f28/src/services/api/pluginService.ts#L391-L423) `/servers`、latest、search、cursor 有界分页；还能手填 custom HTTP 或 bridge。 | **C 可增加官方 MCP Registry 只读发现**，版本显式确认后转入现有安全 MCP 配置/测试；不自动启动 registry 的程序/连接、不默认授信。 |
| UI | [PluginMarket.tsx:1772-1779](https://github.com/u14app/neo-chat/blob/08a269bb61a6058925c30828735515b853223f28/src/components/plugin/PluginMarket.tsx#L1772-L1779) Plugin/MCP source tabs，`src/components/skill/SkillMarket.tsx`，`src/services/api/skillService.ts` locale/cache/fallback；`src/services/api/chat/builtinTools/loadSkill.ts` 真正技能 invocation。 | 参考 shadcn 风格、已安装/发现、分类筛选、状态/来源/风险说明与参数。业务执行仍用现有 Core；不引入 Next.js/Zustand/Upstash、不照抄多层市场状态和研究平台。 |

真实无认证 GET 补充：`https://registry.modelcontextprotocol.io/v0.1/servers?limit=2&version=latest` 返回 HTTP 200、`servers` 两条与 `metadata`；`https://api.apis.guru/v2/list.json` 返回 HTTP 200、2,529 个顶层 API 条目（目录计数，不代表均可用或安全）。未连接目录所列服务。

因此可借鉴设计及目录来源；最佳组合为 **SkillHub + skills.sh/GitHub + 官方 MCP Registry + 本地少量官方技能**。Plugin 第一版只接受声明式本地/Git 包，暂不建设独立插件目录源。

## 6. 验证与限制

所有执行来自独立 checkout，`git status --short` 无已跟踪业务代码变更，冻结 lock 未变。依赖安装复用完全相同 tree 的本地缓存，`pnpm install --frozen-lockfile` 验证成功；未修改任何测试以获取绿灯。

| 验证项 | 实际结果 |
| --- | --- |
| Linux Node 24.24.0 / SQLite 3.54.1 / pnpm 11.25.0 | 冻结安装通过、格式检查 246 文件、typecheck、Lint、Vitest 48 文件 248/248、build、Eval 9/9 全过。首次本地 `CHROMIUM_PATH=/usr/bin/chromium` 失败：系统启动脚本实际缺 `/usr/lib/chromium/chromium`；不能作为业务 E2E 结果。 |
| Linux Node 22.23.2 / SQLite 3.51.3 / pnpm 11.25.0 | 冻结安装、格式、typecheck、Lint、Vitest 48 文件 248/248、build、Eval 9/9 全过。现有独立 Chromium 158 真浏览器全量 E2E 66/67（4.1 分钟）。 |
| E2E 唯一失败 `tests/e2e/session-search.spec.ts:47` | 观察到打开搜索 Dialog 时 180ms debounce 先发一次空查询，随后填入关键字再执行一次正确查询；测试断言所有 `q=` 请求恰为一次。源码 `apps/web/components/chat/session-search.tsx:60-85` 有打开时初始查询和 abort/cleanup，未观察到 N+1/安全问题。独立重启浏览器 fixture 后单测 3/3 成功；此前在同一 fixture `--repeat-each=3` 的 2 次失败为重复导入同名数据导致 locator 命中多个，不是对生产问题的独立复现。保留全量 66/67 真实数字，建议 E 或未来实际搜索修改时区分空查询与具体关键字、确保 fixture 独立，阶段 0 不改测试。 |
| 最新 main GitHub [CI 52935172590](https://github.com/oyjt/agent-workbench/actions/runs/52935172590) | 22.18.0、24.x、26.x 三 jobs 全部 success；24.x 实际 Playwright、确定性 Eval 步骤 success。 |
| 最新 main [Linux isolation positive evidence 52935172542](https://github.com/oyjt/agent-workbench/actions/runs/52935172542) | strict-linux success，`Require genuine positive isolation boundary evidence` 真正通过；不将此结论扩展为 macOS/Windows 或任意外部插件的隔离。 |

测试用例采用项目现有真实本地 HTTP、SQLite、MCP fixture 与确定性 SDK 流，不是付费在线模型质量测评。公开 API 探针单独记录，未调用付费接口。

未调用付费模型；未安装第三方 Skill/Plugin；未改业务代码、数据库或安全策略。市场验证仅公开 GET 和单文件摘要比较，不代表完整安装链路/脚本执行/数字签名已通过。真实模型自动选 Skill 可在后续获得授权后专项验收；常规 CI 使用确定性协议 fixture 和真实本地 MCP 子进程。SDK API 声明、源码静态审查、真实网络探针、实测 baseline 分开记录。

交付设计：`extension-system-design.md`；校准任务：`extension-system-roadmap.md`。阶段 0 完成后停止；需用户确认才进入 A，任何后续阶段独立测试和提交。
