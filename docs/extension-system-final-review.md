# 扩展体系 A–F：最终安全审查与实测验收

## 1. 审查基线与交付范围

2026-12-31（北京时间）。版本仍为 1.1.0。原 main 为 [91775b8](https://github.com/oyjt/agent-workbench/tree/91775b84e9ac436d7fd4d00b8df0333dd9b1e0fe)。本轮依赖逐级 PR，最终 F 从 E 的 `032e2a10b80563b120fb04d1f183433875b5538b`（tree `d10db191fb1a2dac3e3cca249da50b2df1acc3df`）创建独立分支，未合并 main，未发布 Release。阶段 0 的[审查](https://github.com/oyjt/agent-workbench/blob/1410e6cdf52e4674f733122abd4360dc54b272b6/docs/extension-system-preflight-review.md)、[设计](https://github.com/oyjt/agent-workbench/blob/1410e6cdf52e4674f733122abd4360dc54b272b6/docs/extension-system-design.md)及[路线图](https://github.com/oyjt/agent-workbench/blob/1410e6cdf52e4674f733122abd4360dc54b272b6/docs/extension-system-roadmap.md)保留在独立 PR #38，未改动它。

| 阶段 | GitHub 提交（堆叠 PR） | 主要实际结果 |
|---|---|---|
| A | [#39](https://github.com/oyjt/agent-workbench/pull/39) · `37549adaefe1ddf6af71486d9d18af82b7a3fb33` | [统一来源、冲突检测、冻结 scope、边界与资源释放](research/extension-system-a.md) |
| B | [#40](https://github.com/oyjt/agent-workbench/pull/40) · `e4e3bc4d31b5e2aa5311febf5ab64162734cc55e` | [SKILL.md 标准、受管包、外部目录与真实引用](research/extension-system-b.md) |
| C | [#41](https://github.com/oyjt/agent-workbench/pull/41) · `32ee5e235c7bf317c309ad024f9c8cc703e1072c` | [MCP Resources/Prompts、官方 Registry、安全 OAuth](research/extension-system-c.md) |
| D | [#42](https://github.com/oyjt/agent-workbench/pull/42) · `b6360a7001aa51aaa30c29034d94c9a25a9a1f2a` | [声明式组合插件、命令及本地审计 Hook](research/extension-system-d.md) |
| E | [#43](https://github.com/oyjt/agent-workbench/pull/43) · `032e2a10b80563b120fb04d1f183433875b5538b` | [统一扩展管理、Composer 命令、移动/主题及错误状态](research/extension-system-e.md) |
| F | `feat/extensions-final-validation` | 两个真实缺陷的最小修复及完整回归；最终 SHA、CI 状态以本 PR 的实际记录为准 |

A–D 的每阶段精确提交分别触发四组 CI（push/pull_request 两个普通 CI 和两组严格 Linux）；E 只改变 Web/文档，普通 CI [pull_request](https://github.com/oyjt/agent-workbench/actions/runs/52948569222) / [push](https://github.com/oyjt/agent-workbench/actions/runs/52948548574) 两组均 success，没有触发严格隔离路径。F 修改 MCP/Chat 安全路径，按原 workflow 配置应触发严格证据；普通 CI 成功不能代替严格证据。D 的精确 SHA [PR 严格 Linux Job](https://github.com/oyjt/agent-workbench/actions/runs/52946664883/job/163925832833) 已实际确认 `Require genuine positive isolation boundary evidence` 步骤 success；E 无 Core 改动，F 仍重新触发严格验证。

## 2. 能力与取舍

| 能力 | 实施结论与证据边界 |
|---|---|
| 发现及注册 | 已实现：实际 SDK ToolSet 与同一来源元数据、冲突整组拒绝、禁用/探测不注册执行；原生工具不伪装为本地工具，Web/CLI 原 runtime 不变。 |
| Skills 安装及使用 | 已实现：本地受限包、固定 GitHub 版本、清单、标准 YAML、安全文件遍历、按需资源、手动引用/命令/真实模型工具协议。启停、更新失败及重启边界。外部目录连接成功仍受网络约束；包内脚本不执行。 |
| MCP | 已实现：SDK 真实 stdio/HTTP、Resources、Prompts、明确用户引用及模型工具，官方 Registry 发现与公网上游固定传输；固定配置 PKCE/state 本地 OAuth。真实第三方服务授权及在线安装未验证；远端 refresh/吊销与订阅/动态模板暂不支持。 |
| Plugins / Commands / Hooks | 已实现：声明文件、Skills/MCP/命令组合、受管生命周期；MCP 另确认，命令只作文本，唯一 `run:end` 本地审计动作。未开放 arbitrary JS、Shell、网络 Hook、Provider/UI 插件或插件市场。 |
| Web 管理 | 已实现：一处入口、默认本地、显式发现、状态/来源/版本/权限/预览、待重启/失败信息、键盘和移动端。公开目录 UI 用可复现 HTTP fixture 测试，不代表公网实时查询成功。 |
| 没有重复功能 | 继续使用 ToolLoopAgent、Policy、Checkpoint、Run、Ledger、SQLite、Hono、官方 SDK Provider 与 Radix/shadcn。没有工作流、子调度器、第二 Agent Runtime、独立扩展数据库或新的侧栏入口。 |

## 3. 安全审查

本表为源码与既有测试证据，不是对任意输入、第三方程序或任意生产宿主的绝对安全认证。

| 检查面 | 实际约束与核验证据 |
|---|---|
| Skills 元数据与文件 | `skills/package.ts`、`tools/safe-files.ts`：YAML 严格重复键、tag/alias/锚点、深度与字段校验；仅允许有界普通文件，拒绝相对路径穿越、链接、特殊路径、大小写冲突，实际读取核对 inode/mtime/ctime；包无 ZIP 解包路径、无在线安装器。脚本或二进制为惰性数据，不自动执行/提升权限。相关 `tests/skills-packages.test.ts` / B 报告。宿主同用户进程恶意并发修改不是 OS 沙箱保证。 |
| 来源、包摘要与安装 | `skills/sources.ts` 固定 HTTPS 来源，验证公网地址并绑定连接，限定 SkillHub COS 跳转；固定 Git commit、tree、Git blob 文件内容；SkillHub Ed25519 原始 payload 与清单/字节摘要在受限数据路径校验。签名不是内容安全许可，namespace 仍由固定官方 HTTPS 接口关联。 `config/managed-tools.ts` 一次性确认、digest/revision/CAS、原子写、重启后校验；更新失败不覆盖旧配置，删除仅已管引用，不主动删除用户历史或宿主文件。旧已安装安全单文件保留，未另建迁移/兼容层。 |
| MCP 公网/凭据 | `mcp/network.ts` DNS 校验所有 IP、固定连接地址、HTTPS 主机 TLS、拒绝跳转、2 MiB/10 s；信任管理员本地 stdio/HTTP 独立，不能由 Registry 变成任意内网访问。 `mcp/oauth.ts` SDK PKCE S256/state 一次性、固定 issuer/client/resource、凭据本地文件 0600、到期/删除/配置变化拒绝后续请求，凭据不进入 UI/Run。清除本地 token 并不代表服务端撤销。 |
| Resources/Prompts / 停止 | `mcp/references.ts` 只允许实际目录指纹、限定页数/大小/5 s、文本与 URI 对应，远端 role 只是数据；参数先验证。F 修复继承原型属性冒充必填参数的缺陷。用户手动引用需明确确认；模型工具走既有 Policy + guard。Hono 发送准备与实际 Run 共用停止控制器，取消准备后不会继续调用下一条 MCP 引用；已接收请求不保证撤销。 |
| 插件、权限与副作用 | `extensions/declarative.ts` 严格 manifest，不允许 JS/脚本入口，来源权限只是意图。贡献冲突、禁用、作用域和版本变化拒绝；独立 MCP 确认检查。可信宿主 JS 与社区声明分开，有界等待不代表能抢占同步或不合作代码。审计 Hook 仅有限脱敏 SQLite 事件，失败不影响已提交实际终态。普通命令参数不拼 Shell。 |
| 恢复、预算及执行 | `agent/environment.ts`、`storage/scope.ts`、`tools/effect-guard.ts`、`storage/index.ts` 保持既有实际工具冻结/审批/副作用账本；批准后的精确配置改变、撤销或未知结果不能静默复用授权；有界续接、上下文与预算不重置。D 真实组合 MCP/CLI/Hono/SQLite 及批准后恢复用例证明实际执行记录，而非模拟工具结果。不能承诺第三方 exactly-once。 |
| 隔离 | 严格 Linux Bubblewrap 正向证据独立于普通 fail-closed；无宣称 arbitrary host JS、远端 MCP、CPU/内存/PID 配额或脚本天然安全；保留现有严格检测，不降低标准。 |

## 4. F 实际发现与修改清单

1. **缺失 Prompt 参数可触发真实远端调用**：旧代码通过 `!args[a.name]` 判断必填字段，名为 `toString`（或 `constructor`）时，继承自 Object.prototype 的属性被误视为调用者提供的值。用真实 stdio 服务注册必须有 `toString` 的 Prompt、传空参数。未修复时本地断言收到远端实际错误 `Invalid input: expected string, received function at toString` 而非本地参数拒绝，证明请求已经发出。修复为 own-property 且非空，避免无效请求离开进程。修改 `packages/core/src/mcp/references.ts` 与现有 stdio 测试。
2. **准备消息时停止仍会继续远端读取**：旧 Hono `stopRequested` 只在真正创建 Run 后处理，MCP 引用在此前读取。真实 Hono 路由配合 stdio 延时资源和第二资源测试，先开始 slow 再请求 stop，旧源码实际 marker 为 `slow\nnext\n` 且响应 200。修复在已有 starting 状态内持有同一 AbortController，发送准备与 Run 阶段共用；取消、关闭时传播信号。修复后仅记录 slow，返回 409，不产生 Run；不会重发已批准或已发出的请求。删除旧 `stopRequested` Set，不增加调度器或持久状态。

文件：`apps/server/src/chat.ts`、`packages/core/src/mcp/references.ts`、`tests/fixtures/reference-mcp.ts`、`tests/mcp-extensions.test.ts`。仅新增一个有必要的取消集成测试，原必填参数边界强化现有测试；没有重复测试或新增运行时依赖。文档同步 `AGENTS.md`、`README.md`、`docs/README.md`、`docs/security.md`；已有 `DESIGN.md` 在 E 已完成更新，不重复重写。保留当前真实 fixture、核心 SDK、容错代码和用户数据；没有证据表明其他文件可以安全删除，因此不为“精简”删除核心实现。

## 5. 实际来源和环境限制

B 阶段真实公开探针：skills.sh 公开 GET 200（正式 v1 未认证 401）、SkillHub 公共 GET 200；tccli 1.0.0 官方 key `skillhub-platform-v1` 验签 Ed25519 成功，实际 SKILL.md 4,812 bytes，SHA-256 `26d4bc1d620a1601e133fc1e121426039bd574d57994ecb5fa43096f47acbd6d`，签名内容 hash 匹配。固定第三方 GitHub [vercel-labs/skills find-skills](https://github.com/vercel-labs/skills/tree/d39719a60cc463f507bec94c362b15b2bdd08a4e/skills/find-skills) 的真实字节经 Git blob 校验、包摘要 `6c447a6003a7fc14aa406d144cf516bb221744c8daab0444c8c5ec7292fa17f9`、预览确认及重新打开临时清单，实际激活一个技能，未执行其指令。公网 GET 与使用已保存真实响应回放的应用安装验证分别记录，不能冒充生产直连。

F 通过真实生产传输入口 `new SkillSources().discover(...)`、`new McpRegistry().discover(...)` 再次进行三个公开查询（未携带任何秘密或聊天数据），skills.sh、api.skillhub.cn、registry.modelcontextprotocol.io 的 DNS 均返回 `EAI_AGAIN`。不放宽 DNS 校验、跳转限制或 SSRF 来制造成功。完整在线 SkillHub 安装、真实第三方 MCP OAuth 和付费模型质量验证仍未完成。真实本地 stdio/HTTP/OAuth 测试，与外部真实服务验证不能混为一谈。

## 6. 技术栈与依赖

现有六 workspace，不迁移架构。Node 最低 `>=22.18.0`，开发 `22.23.2`，pnpm `11.25.0`、SQLite `3.51.3`；CI 仍为 22.18.0 / 24.x / 26.x，不扩展版本矩阵。AI SDK 7.1.20，Anthropic 4.0.128、Google 4.0.149、MCP 2.0.122、OpenAI 4.0.144、OpenAI-compatible 3.0.112，Hono 5.0.5 与 @hono/node-server 2.1.13；React 19.3.1、Radix 1.9.1、Tailwind 4.3.5、Streamdown 2.8.4、esbuild 0.28.2，Zod 4.6.7。仅 B 将已有锁定的 `yaml@2.9.1` 声明为 Core 直接依赖，未升级依赖树。F 无依赖/SQLite schema/CI 变更。

## 7. 最终验证

| 检查 | 实际结果 |
|---|---|
| 冻结依赖安装 | 通过，Node 22.23.2 / pnpm 11.25.0 |
| `pnpm check` | 通过：格式、TypeScript、Lint、51 文件 / 268 Vitest 通过，完整前后端构建成功；Vitest 63.83 秒 |
| `pnpm eval` | 免费确定性评测 9/9 通过，2.84 秒 |
| 实际生产启动 | `pnpm start` 环回 127.0.0.1:3272、独立无密钥数据目录：HTTP `/health` 返回 ok，首页、CSS、JS 200 |
| 本地严格隔离 | `pnpm isolation:verify` 明确失败（1 passed / 1 failed）；当前容器 Bubblewrap 不满足 root 所有、非 setuid、非组/其他用户可写的固定要求，实际矩阵 startup failed、failClosed verified，禁止伪称正向成功；最终精确 SHA 的 GitHub 严格 Linux workflow 结果须单独复核。 |
| 真实 Chromium E2E | 72/72 通过（5.1 分钟），真实 Chromium 158、完整单次运行 |

实际页面截图已重新逐一查看：桌面扩展管理（1440×900）和手机暗色（390×844）、手机命令建议、Skill 包/引用、MCP Resource 确认、Plugin 独立 MCP 确认及目录失败重试。截图来自本次真实 Playwright 页面；仅目录失败截图使用指定 HTTP fixture。文件名 `extension-{b,c,d,e}-*.png`。不提交私人会话、测试日志、截图或生成数据至项目源代码。

真实模型及付费工具未经用户授权未执行。默认 `pnpm eval` 为免费、确定性模型协议评测，不等价于实际厂商模型效果评测；浏览器使用真实服务端、SQLite、MCP fixture 和 UI，目录网络故障使用专门可复现 HTTP fixture。

## 8. 发布建议

阶段 A–F 独立提交等待审核，先按依赖顺序复核，再由用户决定是否合并各 PR。不得先删除上游分支导致堆叠目标消失，也不应把版本号直接当已发布。本轮未做付费评测、公网第三方 OAuth、SkillHub 完整在线安装及任意脚本执行，稳定性结论限已验证场景。无需新增独立市场、MCP Host、Workflow、第二 Agent Loop 或通用 Hook 引擎。使用者应按 [受管安装](guides/managed-tools.md) 明确选择可信来源，先在安全网络配置下验证实际供应商兼容，再进入生产工作区。
