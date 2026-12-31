# Agent Workbench 扩展体系设计（待确认）

基于 `91775b84e9ac436d7fd4d00b8df0333dd9b1e0fe` 前置审查。此处为目标设计，不代表现有实现；不改变 SDK Agent Loop、Provider、SQLite、现有安全边界和 Final UI。借鉴 Kimi Code、Codex、OpenCode、Claude Code、Agent Skills、neo-chat；不复制大型架构。

## 架构

```mermaid
flowchart TD
  Web[Web / 统一扩展管理 / Composer] --> API[Hono API]
  CLI[CLI / Slash Commands] --> Core
  API --> Core[现有 Core Runtime / ToolLoopAgent]
  API --> Catalog[现有扩展与安装目录的扩充]
  CLI --> Catalog
  External[skills.sh / SkillHub / GitHub / MCP Registry] --> Fetch[服务器受限发现及下载]
  Local[内置 / 可信本地手工包] --> Fetch
  Fetch --> Stage[暂存、校验、预览、确认]
  Stage --> Catalog
  Catalog --> Snapshot[不可变已激活包及贡献快照]
  Snapshot --> Core
  Core --> Policy[现有 Policy / approval / effect ledger]
  Policy --> Tools[SDK ToolSet / MCP client / workspace tools]
  Core --> Store[现有 SQLite Run / Checkpoint / Events]
  Store --> Web
```

### 单一职责

- Registry 是描述和可用性组合，不是第二个执行引擎。保留现有 `ExtensionRegistry` 及 `ManagedInstallations` 的职责并收敛。由 `openEnvironment` 合并内置、工作区、Skills、MCP、可信扩展；`ExecutionCatalog` 复用同一来源元数据和统一碰撞检测；`streamChat` 仍只处理真实 Run 绑定的工具。普通 SDK ToolSet 不另包装 execute；Provider 执行型能力（含百炼请求参数）单独标明、不能伪造本地 executor。
- Tool 描述最少字段：`id`, `displayName`, `sourceKind`, `sourceId`, `description`, `inputSchemaSummary`, `enabled`, `availability`, `permission`, `deferred`。`sourceKind` 区分 builtin/workspace/skill/mcp/plugin/provider/runtime。Schema 用现有 SDK/asSchema；展示脱敏结构，不泄露秘密和原始默认值。权限仍由现有 Policy 与 frozen scope 计算；未知/重复 ID 失败，来源可诊断，禁止用名字覆盖。
- Extension 描述最少 `id, kind, source, scope, version, digest, desiredEnabled, activeVersion?, status, diagnostics`。此目录只是状态投影；不可从 UI 状态反推运行权限。来源可为 built-in/local/git/skills.sh/skillhub/mcp-registry，明确 URL/commit 或 namespace+slug+version。保留已有 trusted host 扩展专门入口；不默认为社区扩展提供宿主 JS 权限。
- Scope：内置只读；全局已确认安装；项目仅对可信登记 workspace 有效。项目新贡献默认不可用，显示来源和同名冲突。默认禁止同名跨层静默覆盖；若确需同一技能不同项目配置，明确选择稳定 ID 且指纹包含 scope。插件内相对 ID namespace 化，限制规范长度和全局唯一性。MCP 映射需检测完整字符串碰撞，不靠分隔符安全假设。

## 安装及激活（坚持最小化）

利用现有 `managed-tools.json` 原子清单、锁、revision、预览与确认流程，不增加独立数据库服务。包内容用 `AGENT_DATA_DIR` 下受控内容摘要目录保存（物理去重仅在需要时实现），清单记录引用、来源、启用状态和完整 tree SHA。若现行模型不能扩展，可升级 schema（新项目无迁移兼容要求），但旧已安装用户内容不得擅删，失败明确拒绝并保留原文件。另立扩展数据库表或插件管理器不在初版需要。

1. Discover：静态来源/外部显式搜索；只返回脱敏候选，远程目录不可直接注册执行。请求固定协议/域、超时、大小、分页及去重；429 可见，短缓存可选，不因网络失败卡住启动；不上传当前聊天/用户数据。
2. Stage：固定 commit 或确定版号，先下载到非执行暂存区；限制总字节、文件数、深度、单文件、展开大小，拒绝符号/硬链接、绝对路径、`..`、重复/大小写冲突、设备、执行安装脚本、`.git` 等；GitHub 通过固定 owner/repo/ref/path 的数据文件或官方归档读取，禁止 arbitrary git helper/clone hooks/包管理器自动运行。现有 yauzl 安全解析逻辑可以提取少量共享验证，支持真实需求才引入 tar 解包依赖。校验 metadata/schema、许可、文件摘要和完整树 digest。
3. Preview：显示身份、版本、文件列表（含脚本）、差异、兼容要求、权限意图、可选来源安全报告；hash 与签名分开展示。远程提示或 `allowed-tools` 不能授予权限，元数据审计不能证明运行安全。
4. Confirm：服务器一次性 revision+digest 绑定、写前重新校验、同目录原子 rename/CAS；仅用户发起安装、更新、删除、启停；网络/解析/冲突失败不改变旧 active。初版明确“待重启”，不承诺热加载、更不强停执行。当前已有只读外部目录不能由 Web 删除或覆盖。
5. Activate：新环境验证真实来源/权限/资源完整性，freeze 快照并纳入 `sessionScope`/`modelBinding`。运行中、待审批、reconcile/unknown effect 不热变更或悄悄启动后续任务。新配置只允许安全新会话/运行；旧 scope 无法恢复新权限时明确提示原运行需安全处理，不能通过丢弃审批/ledger 解锁。
6. Uninstall：删除已管理的安装引用，而非随意删宿主路径；当前快照正在运行不立即销毁，引用安全回收；已完成历史可只读展示、未完成需要的版本保留或明确阻塞。更新失败保持旧可用目录和版本。禁止自动更新串改权限。

## B. Skills

**格式只用开放 `SKILL.md`。** 内容 Markdown，严格 YAML frontmatter；使用成熟的 `yaml` 等维护良好解析器（B 通过 npm/engines/依赖审查后选定，当前无新增依赖），安全解析限制 aliases/标签/深度/重复 key；Zod 校验 name/description/optional metadata/license/compatibility。保留合理 32KB 正文上限，不让描述爆炸，超限清楚诊断。`allowed-tools` 声明作为展示/请求，不赋权；额外未知字段不执行。

- 文件包支持 references/assets 只读（受控类型/大小/相对路径）；`scripts` 可展示和读取，**只在现有受控 workspace 已登记命令和真实隔离、审批、时间预算都满足时执行**；若环境不支持，显示脚本不可用。绝不为 Skill 新建任意 Shell，也不因 vendor 签名直接允许运行脚本。
- 元数据发现启动/运行按 scope、preset 和已激活启用状态过滤；保留 `load_skill` 第三层资源访问可使用受限 `read_skill_resource` 或现有 read tool 的同一安全实现，只有版本已选/授权时可读。UI 手动选择绑定 `{id,digest}` 至请求，API 复核 active/version/permission；加载文字作为外部不可信 Skill 指令，明确用户意图及工具权限优先。`/技能名` 和 Composer 选择引用同一 ID；有参数时只作文本参数而不执行任意模板代码。自动选择仍用模型真实 tool call，避免额外模型调用/全部正文注入；通过真实 `load_skill` 或手动附加记录事件、运行详情展示来源和版本。
- 来源：先实现 GitHub 固定 commit 通用导入和本地包；此为 skills.sh 发现后的同一下载路径。skills.sh `/api/search` 已真测 200，封装极薄的可替换 discovery；正式 `/api/v1` 需要 OIDC，若未配置显示未认证且保留 GitHub 导入，不强制 Vercel 部署。SkillHub 数据目录接口已实际证实，采用版本固定、清单/文件/包；签名按官方可信公钥与原始 payload 真正验证（key_id、版本摘要、签名覆盖整包），未签/不可验证则标识并依风险阻止或明确人工确认，不展示伪造认证。签名/文件清单若无法验证，保守拒绝标记已验证；禁止跨域转发 header。两源显式切换或并列结果，按规范 source identity 去重，不自动安装。
- 内置：先保留 analysis/document-generation 两个已有真实技能，仅在标准兼容和真实工具能交付的前提下修正/增加少量常用精选（如代码审查、网页分析；需证明不等同已有工具），不批量塞 neo-chat 的 64 个模板。可参考分类与本地静态目录，无需建大量 JSON 技能文件。

## C. MCP（继续 SDK）

维持 `mcp/index.ts`, `stdio.ts`, `McpStartup`：启动 discovery 只元数据、实际运行独立连接，原有 5s/页数/工具数/关闭边界，故障隔离。完善目录启停和编辑 trusted server，仅激活受用户明确确认的配置。可参考 neo-chat 的官方 `https://registry.modelcontextprotocol.io/v0.1/servers` 只读发现，有界 cursor/filter，注册数据不是可信可执行代码。第一版 Registry 可选择远程 Streamable HTTP 预览；stdio package 指令不能由 UI 自动安装运行；保持已有可信管理员本地配置。显式本机/内网信任与公网上游分离，公网 SSRF DNS+连接绑定、重定向拒绝、凭据不跨 host。

Resources：在 SDK `listResources/readResource` 支持下显示 capability、有限列出、用户引用后读取，读操作仍依会话 Policy、资源 URI 不由 UI 直接 fetch，不按服务器指示读本地文件；返回体限额、模型输入不可信标签。Prompts：`listPrompts/getPrompt`，参数 Zod/SDK schema 验证，确认后作为用户可见提示上下文，不提升为系统权限。OAuth 用锁定 SDK authProvider 和官方 2.1 流程，PKCE/state/HTTPS discovery issuer+resource 验证、服务端 token/metadata 安全存储、刷新/注销、scope；没有合适认证试验服务则标阻塞并明确保留 header 配置，禁止自创 OAuth 协议或泄露 token。列表变化可手动测试/安全重启，只有实际可靠场景才做动态重连/通知。

## D. Plugin / Hooks / Commands

Plugin 是声明式贡献包（不是 JS SDK），用一个 `plugin.json`（id, version, title, description, compatibility, permissions, contributions.skills, contributions.mcp, contributions.commands；hooks 仅支持白名单可控事件/动作）。所有路径相对包根，对文件树同样验证；manifest 表达期望权限而非授权；贡献复用同一 Skill/MCP/command 目录及 registry，插件归属引用传递有效性。禁止插件 install 时自动执行、第三方远程 JS/TS import、UI/Provider 动态注入、任意 Shell。初版插件不注册独立任意本地执行器，可组合现有 MCP/Skills/受控命令；无需 Plugin Tools 的另一执行层。

Hooks 先修可信扩展等待边界，加清楚的诊断和取消。阶段 D 仅开放有实际用例的声明式生命周期 hook，例如 Run 完成后的非副作用本地通知/审计，或受限的 tool-before deny 条件；沿用现有 Run 回调和工具 guard，限定 deadline、数量和数据白名单，不开放 model call payload/secret、禁止 hook allow 覆盖 deny/ask。记录真实 hook 结果，不影响已提交 Run；before hook 安全失败拒绝，after hook 失败只警告。没有安全执行需求时不新增 hook 类型；不发起外部请求或新任务。不把 Promise.race 当终止宿主 JS。若第三方执行不可安全约束则只保留声明配置并明确不支持其执行，不能作为已完成能力。

Commands：共享 registry 描述（ID/name/description/type/arguments/scope），Web 特有打开 UI 的六个快捷指令保留；CLI 特有终端操作保留，跨端 Skill/Plugin 通过服务端 resolve、现有指令解析，用户显式调用；同名冲突提示，不把输入当 shell，不新建运行调度。所有协议扩展采用现有 Zod + Hono，响应脱敏。

## E. Web 设计建议

侧边栏原 Tools 管理入口收敛为“扩展”，已有对话 UI 不移动。仅一个入口，Tabs：Skills / MCP / Plugins（Tools 当前会话实际许可可作为现有详情，不增一级导航）；每 Tab “已安装 / 发现”二级筛选，Skills source selector：内置、我的、项目、skills.sh、SkillHub；MCP：已连接/待生效/不可用/官方目录；Plugin：本地/Git 导入、详情/包含贡献。搜索、来源标签、版本、状态、更新时间，按钮显示真实可用性；详情 Sheet 预览 SKILL.md、资源/脚本、许可/版本/风险、贡献和操作。安装先预览再确认，更新显示 diff（不宣称签名已核对），错误和 stale 有文字提示。沿用 shadcn/Radix Tabs、Dialog、Badge、Command、Popover、Sheet 与明暗主题；现有 Composer `/` 选 Skill/Commands，chips 可移除、回车/方向键/无障碍且手机版保持图标优先。新交互先提供原型/真实截图确认，不重做视觉系统。

## 安全及非目标

唯一权威是 Policy、Run/SSE、SQLite/Scope，而非目录 UI。扩展来源不可信；允许读只读资源不授予数据上传和脚本执行。无用户明确许可的连接、安装、启用、更新、命令执行和敏感数据共享一律不自动进行。无付费实测默认 CI。保留隔离测试、旧 Run 安全和预算累计、不静默降级。没有 mini-workflow、市场发布、Redis/ORM、Agent Teams、插件 SDK、任意第三方 UI、独立数据库或兼容层。
