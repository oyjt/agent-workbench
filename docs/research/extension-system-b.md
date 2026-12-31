# 扩展体系 B：Agent Skills 标准、受控包与外部目录

2026-12-31。基于 A 的准确提交 `37549adaefe1ddf6af71486d9d18af82b7a3fb33`（PR #39），main 基线仍为 `91775b84e9ac436d7fd4d00b8df0333dd9b1e0fe`。只实施 [路线图 B1–B4](https://github.com/oyjt/agent-workbench/blob/1410e6cdf52e4674f733122abd4360dc54b272b6/docs/extension-system-roadmap.md)。使用独立分支，不合并 main、不发布 Release。操作详见 [受管安装指南](../guides/managed-tools.md)。

## 完成范围

| 能力 | 实现 |
| --- | --- |
| B1 标准与发现 | 标准 SKILL.md YAML + Zod，支持多行/可选字段；拒绝重复键、锚点/别名、tag、超限、路径与资源违规。服务端仅发现名称、描述供模型选择；可信目录、显式已注册项目目录、受管、扩展贡献统一检查同名冲突。 |
| B2 包生命周期 | 本地目录、固定 GitHub commit/path、SkillHub 固定版本；逐文件 SHA、全包摘要、预览确认令牌绑定版本、启停、更新及失败保留、卸载；所有变更待重启。旧安全单文本记录仍可读取，不删除用户数据。 |
| B3 手动/自动使用 | Composer、/skill 和 CLI 可选 name+digest，服务器在发送前再核验权限、冻结正文，移除引用只影响本次草稿。模型真实 load_skill 和 read_skill_resource 使用既有 ToolLoopAgent/Policy/Run/SSE；没有新分类器或第二执行引擎。 |
| B4 外部发现 | skills.sh 公开搜索（过滤非法仓库坐标）、腾讯 SkillHub.cn 公开发现和签名包（固定 namespace/slug/version）；点击预览后核验版本与真实 bytes，再确认安装。此功能不自建市场，不执行远端 CLI。 |

资源只按需读取明确的 references/assets UTF-8。包内脚本、二进制及其它文档仅保存为惰性快照；没有可安全登记运行该包脚本的隔离通道，明确不执行。现有受控工作区命令不自动绑定第三方包，仍独立经过配置、权限及审批。所有外部文本为不可信资料，allowed-tools、目录热度、签名均不能提升权限。安装内容/工具指纹纳入现有 scope 与冻结机制，旧 Run 权限、审批及 ledger 不被修改，不以新包恢复旧授权。

## 源码与依赖

- `packages/core/src/skills/package.ts`、`index.ts`：严格包校验、完整摘要、按需资源；`sources.ts`：固定 HTTPS 来源、请求边界、Git blob 与签名校验。DNS 校验绑定实际公网 HTTPS 连接；只有 SkillHub 官方文件接口到限定 COS 域允许一次跳转。
- `config/managed-tools.ts`：扩展已有受管清单 union，无新数据库或第二安装器；`agent/environment.ts`、`policy/index.ts`、`extensions/index.ts`、`tools/effect-guard.ts`：来源衔接、保留名、已登记权限和安全只读资源。上下文归档排除必要的技能原文/资源。
- `agent/attachments.ts`、Protocol、Hono、CLI：复用附件快照路径，仅接受 id+digest，不接受任意宿主路径。Web 复用 shadcn/Radix 的 ToolManager/安装确认、Composer chip、历史消息附件、slash。
- 唯一新直接依赖为锁文件已有的 `yaml@2.9.1`，明确声明 core 依赖，无依赖树版本升级。继续使用原 zod、Node crypto/fs、undici 及 AI SDK。无需 ORM、安装 CLI、Git/npm 子进程或新的 UI 框架。

## 真实来源证据（与测试 fixture 分开）

参考官方 [Agent Skills 规范](https://agentskills.io/specification)、[skills.sh](https://skills.sh/)、[SkillHub 官方签名说明](https://skillhub.cn/docs/verify-signature?slug=tccli&version=1.0.0)；公开 API 未携带用户数据或 API Key。以下系 2026-12-31 实际前置探针及对保存的公开响应回放：

1. `skills.sh/api/search?q=react` 实际 GET 200，而正式 v1 未认证 GET 401；公开结果包含非 GitHub 坐标，因此逐项筛选而非丢弃整页。实际保存结果由新发现代码解析，返回 20 条；不冒称官方 OAuth 已接入。
2. 腾讯 `api.skillhub.cn/api/skills`、固定 detail/versions/files 接口、`/api/v1/open/platform/keys` 和固定版本 signature GET 200。真实 tccli（namespace `clawhub_sxhoio`，1.0.0）签名由 Node Ed25519 验证原始 payload 成功，官方 key id `skillhub-platform-v1`；实际下载 SKILL.md 4,812 bytes，SHA256 `26d4bc1d620a1601e133fc1e121426039bd574d57994ecb5fa43096f47acbd6d` 与文件清单匹配；签名 content_hash `6bc229460bdff0863910fd8c906c5fa54d341b7d2fd3db826a6abbcf5fdbf8de` 匹配。应用代码过滤 _meta.json，不将未签文件加入快照。真实 payload 未签入 namespace 字段，因此 namespace 仍依赖固定官方 HTTPS 文件接口明确回传，不能声称签名独自证明命名空间。保存的实际公开搜索记录由应用解析返回 2 条，整包协议/篡改拒绝另用签名 fixture 验证。
3. [vercel-labs/skills 的 find-skills](https://github.com/vercel-labs/skills/tree/d39719a60cc463f507bec94c362b15b2bdd08a4e/skills/find-skills) 原始公开 Git 树 (`cca1f73e17fb51565ef47b9c4f633e41dd0081c3`) 与固定 commit 文件字节实际取得；应用 Git blob 校验后生成包摘要 `6c447a6003a7fc14aa406d144cf516bb221744c8daab0444c8c5ec7292fa17f9`，真实 SKILL.md SHA256 `f519e586c7ddcb05ef62f226f09467e2a4beeb948f120ba55b97f6c8bc2c1325`。将实际公开 Git 文件（非虚构内容）接入来源读取测试，独立临时受管清单预览确认后重新打开，实际激活 1 个技能。未执行该技能内容、指令、Shell 或安装器，之后删除临时清单。

**限制**：前置实际公共 GET/加密签名探针成功，应用实时 HTTPS 传输在当前云环境的直接公网 DNS 校验返回 EAI_AGAIN。以上应用来源解析/包安装分别使用已保存公开响应和真实固定 Git 文件回放；SkillHub 完整在线包安装、DNS 直连成功和更多签名版本尚未端到端实测。保持 fail-closed，不通过信任保留地址、取消 DNS pin 或绕过 SSRF 让测试变绿。真实付费模型自动选择未经授权不调用；此阶段只验证真实 SDK 的确定性选择及运行协议，而非模型质量。

## 验证与实页

Node.js 22.23.2、pnpm 11.25.0、SQLite 3.51.3，原 CI/最低运行时保持不变。冻结锁文件安装通过；无用户数据、真实付费模型或第三方代码执行。

| 检查 | 结果 |
| --- | --- |
| `pnpm check` | 49 个 Vitest 文件，263 条，格式/类型/Lint/测试/构建全部通过。 |
| `pnpm eval` | 9/9，确定性模型/真实本地 HTTP/进程安全，不是线上模型评测。 |
| Skill 包专项 | 7/7：YAML、链接/大小、资源、摘要/版本、手动快照、作用域、生命周期、Git blob、官方 Ed25519 协议、异常目录条目；实际 SDK ToolLoopAgent 从 load_skill→read_skill_resource 连续调用并收到真正资源结果。 |
| Chromium 158 E2E | 10/10（20.7 秒），真实 Hono + SDK fixture：安装预览、启停、失败更新保留、卸载、/skill 无模型请求、实际发送 HTTP 200 后历史显示 digest、文档技能审批/生成真实 PDF/DOCX/XLSX、现有 MCP 管理、快捷指令和移动端交互。 |
| 页面 | 浏览器实际截图：安装确认（真实文件名、摘要、不可执行标识、纯文本），Composer 引用 chip（可移除）。1440×900 桌面；原移动端快捷指令与管理回归。截图来自测试真实页面，不使用设计占位或模拟进度。 |

远端 CI 以本阶段精确 GitHub commit 对应的 Actions 为准；完整浏览器矩阵及严格隔离仍由 F 阶段综合验收。
