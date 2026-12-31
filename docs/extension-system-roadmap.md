# Agent Workbench 扩展体系最终任务清单（阶段 0 校准稿）

基线 `91775b84e9ac436d7fd4d00b8df0333dd9b1e0fe`，版本 1.1.0。详见 [审查报告](./extension-system-preflight-review.md) 与 [设计](./extension-system-design.md)。本任务单不自动授权开发/合并；每阶段完成后独立审查、提交 PR、暂停等待用户确认。若 main 变化，阶段开始重新核对 diff，跳过已实现项。没有业务代码改动的阶段 0 专门交付三文档。

## 取舍总览

| 优先级 | 任务 | 范围收敛 |
| --- | --- | --- |
| P0 A | Registry 与安全底座 | 在已有 registry/catalog 上修补冲突、来源、冻结与异常边界；不新建工具执行器。 |
| P0 B | Skills 完整闭环 | 标准 YAML、项目/包快照、资源、受控脚本、手动选用、外部目录；先 Git/本地，再 skills.sh/SkillHub。|
| P0 C | MCP 完整闭环 | 复用 SDK 和实际生命周期；Resources/Prompts、安全认证、官方 Registry 只读发现（参考 neo-chat）。 |
| P1 D | 声明式组合扩展 | 轻量 manifest、生命周期、Commands、必要 Hooks；不开放 arbitrary JS 插件/新的工具执行框架。 |
| P1 E | 扩展管理体验 | 渐进把 B/C/D 的可用入口归一，统一现有 UI；无市场发布、无多余一级导航。 |
| P0 F | 集成安全与精简 | 真正测试安装、恢复、关闭和禁用；跳过重复例子和不必要测试。 |

**明确删减原任务重复项**：新建 Tool Registry、Extension Registry 空白模块改为扩充现有实现；MCP stdio/HTTP、发现/超时/错误隔离/测试、Skills 按需正文/纯文本预览/卸载、Tool Discovery、自动 compact、Run 生命周期、预算与恢复只回归/补实缺陷；现有可信 JS 扩展不新增同类 SDK；不需要全部 session/model/tool/compact hooks 或未来 Subagent 占位。保留真实已验证功能，暂不开发 APIs.guru 通用 OpenAPI 插件、独立插件市场、Provider SDK 插件、RAG、Cron 或资源同步平台。

## A：扩展基础与执行安全（建议下一阶段）

- [ ] A1 复核 main 后使用统一来源元数据，实际 tool name/permission/schema 与 Run 动态工具目录一致；检测跨来源、MCP 合成名字、分隔符、扩展保留名的冲突；严格区分 Provider-native/parameter/probe-only/registered/available/denied/disabled。继续 SDK toolSearch，不修改 Agent loop。
- [ ] A2 `ExtensionRegistry.add` 局部收集后全量校验/原子提交，失败不暴露部分工具；生命周期资源持有者可释放；没有真正执行权限的诊断对象不进入 ToolSet。对可信宿主 `setup/collectContext/command/close` 加有界等待、失败诊断，无声称强制隔离；现有 run:start/step/end 只核实，不重复实现。新增作用域/版本/摘要纳入已有冻结指纹，desired 与 active 的重启边界明确。
- [ ] A3 回归现有 SDK 真实 reasoning/tool input/result 事件、Run 停止/预算/审批复用/恢复、已有 compact/自动续接/完成守卫。只修复观察到的实际缺陷；不重构整体 Runtime、不重置预算、不恢复任务中心。
- **预期文件**：`packages/core/src/agent/environment.ts`, `deferred.ts`, `extensions/index.ts`, `config/managed-tools.ts`, `mcp/index.ts`, `storage/scope.ts`；必要的 `apps/server/src/execution-catalog.ts`, `packages/protocol/src/search.ts`；必要时 `agent/chat.ts`, `apps/cli/src/index.ts`, `apps/server/src/chat.ts` 的等待边界。不要机械新增文件。
- **验收**：两来源同名、MCP 歧义、setup 半失败、挂起 context/close、有副作用工具批准后配置变化、拒绝/禁用、未知 effect 与 checkpoint 不可绕过；真实 SDK HTTP fixture 不执行额外工具、不多审批、provider native 不虚构本地结果。现有 tests/extensions、mcp-resilience、policy、recovery、context-compaction 运行；仅增加能捕获新增安全回归的测试。阶段提交并暂停。

## B：Agent Skills（标准、安装、外部来源）

- [ ] B1 完整 YAML 首部解析 + Zod（选之前核对成熟 YAML 库及 Node engine、供应链，必要才新增依赖）；名称、目录、描述、可选字段、非可信 allowed-tools、上限、metadata-only discovery；单包安全遍历和 digest，资源按需加载。内置两项修正如需，发现全局/可信 workspace/插件贡献优先拒绝歧义。
- [ ] B2 包级本地/GitHub 导入、固定 commit/路径、版本/全树 digest、预览并确认、启停/更新/卸载、错误/待重启显式，复用 `ManagedInstallations` 与现有 safety scope。支持语义清晰的 references/assets；scripts 只在已登记受控命令、隔离、明确配置和审批下才执行，无法安全运行显示不可用，绝不任意 shell。禁止线上安装器与目录越界。
- [ ] B3 手动调用 ID+digest 绑定、可移除的 Composer 引用、`/skill` 命令候选、Model 自动工具选择、实际加载状态/SSE，兼容普通 Chat 与 Agent 权限。模型自动选中需真实 tool call，不添加额外分类器请求；必要时提供有界测试。
- [ ] B4 **接外部目录**：skills.sh（公开 CLI `/api/search` GET 实测成功；正式 v1 401 无认证，应提供可选 OIDC 或明确降级为 GitHub 导入；不自建服务器）、腾讯 SkillHub.cn（公开 list/detail/versions/files 与固定版号、实际 SHA 校验、官方可信 key 签名验证），统一预览确认和固定版本存储。源码/目录准入、响应结构、限额、重定向、安全状态单独验证；不支持的接口显示失败原因。不得执行远程 CLI、自动无确认安装、绕过本地 registry；热门不等于安全。中文/国际源分别筛选，不将对话自动发送给第三方。
- **文件**：`skills/index.ts`, `config/managed-tools.ts`, `tools/safe-files.ts`, `agent/environment.ts`, `storage/scope.ts`, protocol/api/search 与 Server 安装 endpoint；新模块只在有独立职责时如 `skills/sources.ts`（有界来源发现）、`skills/package.ts`（验证快照）；复用 `tool-installations.tsx`, `tool-manager.tsx`, Composer shortcut；文档 `docs/skills.md` 或归入既有 managed-tools 指南（避免长期同义重复）。
- **验收**：有效/非法官方 fixture YAML、多行 description、重复键/路径和 ZIP-slip/链接/超限；安装一个经过审查且不需任意脚本的真实固定 commit 第三方 Skill，确认前零执行；市场真实 public GET 与版本文件 hash、错误/超时；安装、实际模型协议 fixture 调用 Skill/资源、手动选择、启停、更新失败保留原版、卸载，重启与冻结；实际 paid model 自动选择仅获授权后验证，未验证标注。浏览器必要的真实交互。阶段提交并暂停。

## C：MCP（安全发现/管理与非工具能力）

- [ ] C1 只补 SDK `listResources/readResource`, `listPrompts/getPrompt` 与真实 capability 状态；基于确认的会话/权限，输入验证、响应限额、不可信内容、取消与真实事件。不支持的能力明确 disabled，旧 Tools 不改造。
- [ ] C2 现有固定配置正常连接/断开、独立错误隔离、测试真实 stdio/HTTP、max pages/5s/close；项目/全局配置管理须可信且 scope 明确，敏感环境变量/header 服务端保留。按真实使用需要完善安全 reconnect，而非后台跑无穷重试；未知副作用不自动重放，刷新不能让旧批准复用。
- [ ] C3 官方 MCP Registry（neo-chat 同款源）只读发现 `registry.modelcontextprotocol.io/v0.1/servers`，先预览，显式确认后选择已受信本地/远端服务；不自动执行 stdio registry package 安装命令。公网上游 DNS/IP/SSRF、防重定向/敏感凭据跨域；本机受信 MCP 与公网发现严格区别。安全 OAuth 在锁定 SDK authProvider 基础上验证真实测试授权服务器 code/PKCE/state/token 生命周期，服务端 token 遮蔽，issuer/resource/audience 核验。如果无法安全确认真实协议就记录并不启用 OAuth。
- **文件**：`mcp/index.ts`, `stdio.ts`（仅确认的缺陷）, `config/managed-tools.ts`, `agent/environment.ts`, `apps/server/src/chat.ts`, `execution-catalog.ts`, `packages/protocol/src/search.ts`, 原 `tool-manager` 和安装组件；必要 MCP auth 文件，现有 `docs/guides/managed-tools.md` 及 MCP 指南。
- **验收**：实际本地 stdio/Streamable HTTP server tools、resources、prompts（支持/不支持/异常取消）、坏 server 不拖死健康节点、断开 close、重启后 scope 不变；SSRF、OAuth 真实本地开发服务器、凭据不进入前端/Run；Registry 公开数据实际探针及确认入口，区分真实目录浏览与已连接。无授权不连接第三方服务器、不发送用户数据。阶段提交并暂停。

## D：声明式 Plugins + Commands + 必要 Hooks

- [ ] D1 一个小 manifest，版本、兼容、权限意图、相对贡献路径（Skills、MCP、Commands、可控 Hooks）；复用 B 安装流程和 A registry，不另建 Plugin SDK；扫描内置/可信全局/项目，不自动执行第三方 JS。只有实际用途的贡献字段，不留无用 Subagent 占位。
- [ ] D2 组合 Plugin 原子安装/更新/启停/卸载及错误回滚。禁用同时移除其所有实际贡献，原历史和冻结 Run 不被篡改。更新引入新权限需确认，插件来源的 MCP 必须单独确认真实连接，安装本身不启动。
- [ ] D3 从现有生命周期回调选择最少实际 use case：run:end 本地通知/审计、必要 tool-before 拒绝，不允许增强权限/注入上下文秘密或修改已提交状态；声明 hook 执行 timeout/限数/失败处理，不开放任意 shell、JS、HTTP、额外模型任务；有真实隔离的执行器才支持更丰富操作。若只有展示配置而无执行，不能算实现。
- [ ] D4 共享 command 描述/resolver 与冲突处理，CLI 内置、Web UI 内置动作仍分端，Skill and Plugin commands 实际调用同一安全路径；slash query、参数提示、键盘导航，不强制端功能完全同一。
- **文件**：`extensions/index.ts`, `config/managed-tools.ts`, `agent/environment.ts`, 必要 `agent/chat.ts`, `tools/effect-guard.ts` 新 hook 点需明确理由，`apps/cli/src/index.ts`, `apps/server/src/chat.ts`, `apps/web/lib/composer-shortcuts.ts`, `components/chat/composer-shortcuts.tsx`, protocol；必要 manifest 解析模块及 `docs/plugins.md`,`docs/hooks.md`，组合插件 fixture/只在确实可运行时保留少量官方实例。
- **验收**：真实组合插件（使用已验证 SKILL.md + 本地可信测试 MCP + 命令 + 可控 hook），安装、启停、调用、更新失败、卸载实际贡献；非法文件/重复 ID、权限提高、恶意 hook、截止/拒绝、通知失败不污染完成，停止后的后台资源关闭。禁止测试以假工具结果冒充实际实现。阶段提交并暂停。

## E：Extensions Management UI

- [ ] 先基于当前 UI 给一个原型/实际截图确认复杂交互，统一 Tools/Skills/MCP/Plugins 入口，不增加多余一级导航；桌面侧边栏/手机清晰，使用现有 shadcn/Radix。现有管理 Dialog/Tabs/Settings 尽量少改。
- [ ] 已安装/发现、来源/名称搜索、状态及安全标签、版本、详情、资源预览、配置确认、错误及空状态；SkillHub/skills.sh 分组，MCP 官方目录可见；Plugin 贡献/权限/版本，可进入 Skill/MCP 详情；Hooks 和 Commands 只在相关扩展详情显示，不建常驻任务面板。
- [ ] Composer `/`、Skill 搜索、选中引用、键盘/触屏，和现有工具菜单/发送/暂停保持一致。普通聊天不虚构运行事件。UI 状态分 desired/active，不把点击安装变成已连接，所有按钮真实 backend。
- **文件**：现有 `apps/web/components/tool-manager.tsx`, `tool-installations.tsx`, `settings-dialog.tsx`, `chat/session-sidebar.tsx`, `chat/composer-shortcuts.tsx`, `lib/composer-shortcuts.ts`, `app.tsx`, 必要协议/服务端目录 API。若需独立 `extensions-manager.tsx` 应迁移旧入口而非同时保留两套 UI。
- **验收**：真实 Chromium 桌面/移动端/浅暗主题：查询、来源选择、预览确认、安装待重启、启/停、失败更新、资源/提示/命令、实际调用、关闭、未授权拒绝；不显示重复菜单、不同风格或秘密。阶段 0 发现会话搜索 E2E 偶发多一次打开 Dialog 的空查询；若触及搜索或相关测试，明确区分具体查询与初始列表，独立 fixture，保留真实核心断言；不为测试绿灯盲删。附实际截图与逐项清单。阶段提交并暂停。

## F：安全、回归、文档、收尾

- [ ] 安全审查贯穿 A–E；F 汇总包路径/链接/摘要/签名/Zip bomb、资源 URI、MCP SSRF/OAuth、凭据、用户配置、禁用、作用域、hook/脚本、确认流程、资源释放、超时、上下文预算、安全回退。没有安全机制不得假设通过。
- [ ] 最终实际案例：第三方真实 Skill 安装 + fixture 自动选择/手动引用；真实 stdio/HTTP MCP+Resources+Prompts；真实组合插件；失效来源/更新失败/非法配置/取消；配置更改不能覆盖旧审批、副作用、checkpoint；长任务 compact 之后继续；静态 HTML preview、会话状态、CLI/Web 无回归。真实付费模型仅获得明确授权后，单独报告。远程签名测试区分接口、crypto 验证及已通过的整包，不以 mock 冒充线上。 
- [ ] 精简被替代的旧 UI、重复 ToolInfo 构造、过时入口和配置、必要才移除重复测试；不要删除 SDK runtime deps、不删用户数据或已冻结历史。`README.md`, `AGENTS.md`, `DESIGN.md` 与 `docs/README.md` 归类；已有 `docs/guides/managed-tools.md` 作为合并/链接入口，新增 skills/mcp/plugins/hooks/extension-security 文档必须有独立职责；最终 `docs/extension-system-final-review.md`。不要把每次历史测试报告无限堆叠在 README。
- **统一每阶段验证**：`pnpm install --frozen-lockfile`（依赖变更时）；`pnpm check`（格式、类型、Lint、Vitest、build）；`pnpm eval`（确定性，不访问付费模型）；变化所涉 Playwright 关键 E2E；F 完整 `pnpm test:e2e`；严格 Linux `isolation-positive` 维持原要求；记录真实 Node、SQLite、CI SHA、耗时、通过/失败/无法执行及原因。开发 22.23.2；按现有安全最低 22.18.0 维持兼容，不承诺 22.13.0；若变更 CI 另行确认。真实源码+运行证据，确认后才合并、才进入下一阶段，不发布 Release。

### 阶段 0 待用户确认的决策

1. 同意 A—F 按上述收敛范围进行，A 优先、每阶段暂停；不再构建平行 Registry/Runtime。
2. Skills 采用 SKILL.md、双外部发现源（skills.sh、腾讯 SkillHub），同一受管包安装通道；MCP C 采用官方 MCP Registry；不接 neo-chat 的 APIs.guru API 市场或批量照搬 JSON Skills。
3. 保留 22.18.0 实际最低版本，22.23.2 为开发验证；不强制降低最低版本，不在本轮重做 CI/运行时。
4. 初版第三方插件仅声明式组合与有限可信 Hook。若未来需要任意 JS 插件、主动联网安装/运行 Shell 或跨用户作用域，作为独立架构/安全决策另审。

完成阶段 0 后停止，不开始 A。
