# 扩展体系 D：声明式插件、命令与本地审计

## 基线和实际变更

以阶段 C 提交 `32ee5e235c7bf317c309ad024f9c8cc703e1072c` 为基线（C CI 全部通过）。无新增运行时依赖、无数据库迁移、无新 Agent Loop。

- `packages/core/src/extensions/declarative.ts`：严格 manifest、兼容版本、权限意图、相对技能目录、可信 MCP 名称、预览摘要、命令和唯一数据型 Hook；重复名称及未声明入口拒绝。
- `packages/core/src/skills/{sources,package}.ts`：同一包安全验证用于文件上传与固定 GitHub commit，仍核验 Git blob 及路径，不执行脚本。技能快照与现有按需加载复用。
- `packages/core/src/config/managed-tools.ts`：同一受管清单的原子 revision/digest 更新、MCP 独立绑定确认、active/desired、启停、更新、卸载、失败不覆盖；项目隔离按已信任 workspace ID。
- `packages/core/src/extensions/index.ts` / `agent/environment.ts`：注册声明贡献，按冻结范围和实际 Policy 投影 Skill/Command；保持 MCP 工具的既有权限检查路径。
- `packages/protocol/src/search.ts` / CLI / Hono / Web：共享命令解析，精确引用 Skill digest；用户参数只是文本；UI 优先复用现有受管工具入口、输入框快捷指令、确认对话框。
- `storage/index.ts` / `agent/chat.ts`：限量、脱敏、幂等的 `plugin.audit` 真实 SQLite 事件，审计写入异常不污染已经完成或暂停的尝试。
- 阶段 C 两条 lint 规则等义修复：控制字符拒绝改为 charCodeAt 检查，OAuth Bearer 字符类去除冗余转义。安全判定保持不变。

使用方法、安装示例与边界见 [开发指南](../development/extensions.md#声明式插件扩展体系-d)。

## 可验证的组合行为

`tests/declarative-plugins.test.ts` 实际使用 Node 子进程 stdio MCP 握手及工具请求、真实本地模型协议 fixture、CLI、Hono HTTP API 和 SQLite；验证清单非法路径/重复/代码入口拒绝，插件待重启前不启动 MCP、需要单独确认、真实命令选中精确 Skill 快照、真实审计事件、SQLite INSERT 异常不影响完成结果、MCP 绑定变化的更新不覆盖、禁用/卸载后不暴露贡献及过去 Run 事件保留。

`tests/e2e/declarative-plugins.spec.ts` 使用真实浏览器确认安装流程，独立 MCP 确认、未重启命令不可用、卸载和键盘 Skill 命令选择。

真实模型 API / 付费工具调用未执行。测试模型只在本地提供协议响应；不把它视为真实模型能力验证。受管 MCP 启动及 Tool Call 均为真实本地 MCP 协议。

## 安全取舍及未实施项

- 未支持通用 Hook 脚本、外发网络 Hook、第三方 UI、插件 SDK/商店或允许 Hook 提升权限；只提供可真实审计的内置有限动作，无任意代码执行。无需额外 JS 隔离承诺：可信宿主代码扩展仍与数据型插件严格分开。
- MCP 仅引用管理员已有可信候选，不自动安装程序、不自动启用外部服务。禁用经过重启后生效；旧 Run 不重写，原未确认副作用仍由既有恢复机制管理。
- 受管包安装失败、发现名称冲突、MCP 指纹失效时不部分提交；激活失败仍保留 desired 记录供用户处理。GitHub 固定 commit 校验复用 B，公网网络波动不能推断第三方兼容性。
- 审计为追加的本地尝试收尾记录，不承担交付判断；SQLite 或进程故障时允许缺失，绝不将记录写入作为任务成功前提。无外部发送行为。
- 统一扩展管理信息架构与 UI 细化归 E，完整跨端安全验证归 F。

## 本地验证记录

| 检查 | 实际结果 |
|---|---|
| Node.js / pnpm | 22.23.2 / 11.25.0 |
| `pnpm install --frozen-lockfile` | 通过 |
| `pnpm check` | 通过；51 个测试文件、267 项测试 |
| `pnpm eval` | 通过；9/9 确定性评测，无付费模型 |
| 最终组合用例、追加项目范围与 GitHub 协议 fixture | 通过；禁用与取消不重复执行、否决策略生效、不同项目未连接 MCP |
| `pnpm build` 与独立类型和 Lint 检查 | 通过 |
| Chromium 专项回归 | 真实 Chromium 6/6；全量浏览器及 CI 结果以本提交运行的实际报告为准 |

浏览器截图包含插件版本/贡献/独立 MCP 确认和键盘选择技能命令。保留现有视觉规范，最终 Checkbox 使用现成 shadcn/Radix。审计事件在现有运行时间线显示，不新增独立面板。
