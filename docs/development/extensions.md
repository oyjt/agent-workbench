# 本地扩展

宿主代码扩展是用户明确授予的受信任本地代码。官方 AI SDK Tool 和实际 Runtime 复用，不创建第二套插件执行引擎。配置：

```dotenv
AGENT_TRUST_LOCAL_EXTENSIONS=1
AGENT_EXTENSIONS='["/path/to/your-extension.ts"]'
```

使用 `defineExtension({ id, setup(api) { ... } })` 注册功能。扩展文件必须位于用户明确选择的本地路径，不扫描任意项目、不安装或执行远端宿主代码扩展。以下声明式插件属于另一类只读数据包，经用户确认可从固定 GitHub 版本导入。

| API | 职责 |
|---|---|
| registerTool | 注册官方 AI SDK Tool，使用输入 Schema |
| registerCommand | 注册 CLI 斜杠命令 |
| on | run:start / run:step / run:end / close 生命周期 |
| addPromptSection | 可信静态指令，按命名空间排序 |
| addContext | 动态事实数据，不能授予权限 |
| registerSkillDirectory | 发现本地 Skills |
| registerTheme | 校验后的主题配置 |
| registerUI | Web 纯文本信息 |

扩展工具遵循当前审批策略，内置工具及 MCP 命名空间不可覆盖。扩展 Hook 与命令拥有宿主进程权限，不是 Sandbox；仅加载审计且明确授权的代码。外部执行不自动重试。


### 生命周期语义（Runtime Refinement A）

- `run:start` 与 `run:step` 是尝试内的等待点：收到可选 `event.signal`，应在取消/累计截止时间到达时尽快停止；超时不再启动下一 hook 或反馈其迟到结果。执行期间的原累计截止使用实际引用计时器，即使一次性 CLI 无其他活动句柄也会正确落库暂停而不是提前以成功码退出。失败/取消不允许跳过原审批或续跑。
- `run:end` 是已经落库的本次尝试结果（完成时沿用 `idle`，其他为实际 awaiting/paused/reconcile）的可选通知。允许异步，但调用方不等待它完成；协作截止 1 秒，超时/异常仅安全日志提示、不会改写已提交运行结果。扩展必须自行遵守协作取消，不能将它用于必需文件写入、验收、后续模型/工具或权限执行。不得依赖 end 完成后才开始下一个 Run/close。
- 本地扩展仍是显式受信任任意宿主代码；限制等待时间和停止后续 hook **不等于强制杀死不合作 JS、同步阻塞或外部副作用**。禁止依赖该机制隔离不可信扩展。

### 注册、目录与安全边界（扩展体系 A）

- `setup(api)` 的贡献先暂存，全部校验通过才同步提交；名称冲突、回调无效、setup 抛错（即使自身捕获注册校验异常）或等待超时，都不暴露部分工具/命令/上下文/主题。注册窗口关闭后拒绝迟到调用。未提交阶段已登记的 close 回调同样会执行，已成功加载的其他扩展在启动失败时关闭。工具名与命令名不能重用现有内建名或彼此冲突。
- `api.signal` 与上下文、命令回调的 `ctx.signal` 用于协作取消。单次本地模块导入/setup 及整次上下文收集、单条显式 CLI 扩展命令默认等待至多 5 秒；上下文失败不保存部分数据、不创建新 Run；命令只在当前冻结配置有效且会话 idle 时受显式用户触发。已登记 close 回调各有 1 秒等待上限，独立收尾、幂等关闭，某一项失败不会阻止其他清理。同步阻塞、失控工作线程、模块顶层副作用或传递依赖仍属于受信任宿主代码责任，不是安全隔离或 exactly-once 保证。
- 工具目录由实际 SDK 定义投影，包含来源、结构化 Schema 和可用状态。普通注册、探测后关闭的 MCP、Run 才绑定的工具、原生 Provider 工具、Provider 请求参数及未启用项分别显示；目录出现不表示已执行或已授权。Schema 不输出默认值、示例、任意 URL/扩展属性，动态定义不伪造 Schema。权限由既有 Policy/SDK/Run guard 检查，普通对话、子任务、续接、搜索模式仍限制真实可用工具。
- MCP 全名称发生歧义（例如 `a_b` / `inspect` 与 `a` / `b_inspect`）时双方不注册，独立健康节点仍可用；受管集合按原规则拒绝整批激活。真实 MCP 归属、受信任扩展入口路径及内容摘要、Skills 实际目录来源加入冻结 scope，重启/运行连接发现变化时不复用旧审批。可能造成旧有相关会话仅可读取；不会删除或迁移数据，也不跳过未确定副作用。受管 desired 和 active 仍分别管理，经确认暂存后重启才激活。

### 声明式插件（扩展体系 D）

面向非宿主代码的插件使用独立的 `plugin.json` v1。通过扩展管理 → Plugins → 发现 选择完整本地目录，或输入公开 GitHub 仓库、固定的 40 位 commit SHA 和相对目录。示例（`skills/review/SKILL.md` 的 name 必须为 review）：

```json
{
  "id": "quality",
  "version": "1.0.0",
  "description": "质量审查",
  "compatibility": "1",
  "permissions": ["skills:read", "mcp:request", "run:audit"],
  "skills": ["skills/review"],
  "mcp": ["trusted-review"],
  "commands": [
    { "name": "review", "description": "审查改动", "skill": "review" }
  ],
  "hooks": [{ "event": "run:end", "action": "audit" }]
}
```

- 权限是**意图**，不能修改 Policy。声明中 MCP 只能引用管理员明确配置在 `AGENT_MCP_INSTALL_FILE` 的实际可信实例名称（例如已安装绝对路径 stdio 程序或可信 HTTPS 服务，不允许插件提供命令、OAuth、环境变量或 URL）。安装/更新/重新启用时需单独确认固定 MCP 配置摘要；仅重启后尝试真实连接，工具调用仍按原审批机制执行。
- 支持全局及显式已信任的当前项目范围；仅在匹配的冻结会话中生效。启用、禁用、更新或卸载使用既有受管清单事务，操作前展示来源、版本、摘要、文件和技能原文。重启前仍以 active 快照为准；无效更新不覆盖原版本，失败激活不部分注册。
- CLI 用 `/commands` 查看当前可用命令，`/plugin-quality-review 请审查改动` 或 `/skill-review 请审查改动` 调用；Web 输入斜杠后开始键入名称以搜索，可键盘选择技能引用后输入任务，也可发送完整指令和参数。参数仅为普通文本，走已有技能快照与模型请求；不执行脚本，不提升权限。UI 原有本地指令仍保留。
- 唯一声明式 Hook 为 `run:end` → 本地 SQLite 审计事件 `plugin.audit`。实际已提交的尝试状态、插件 ID、版本摘要、尝试次数各一次，不读取正文/机密，不写外部地址，不改变运行完成、审批、预算、ledger。写入失败只安全记录告警；不调用不可信回调。若进程在运行提交后、审计附加前退出，审计可能缺失，不提供 exactly-once 通知承诺。暂停/等待审批也视为该次尝试结束。
- 包采用 Skills 已有 UTF-8、路径、凭据、大小和 Git blob 校验，禁止根目录未声明文件及代码入口。不解压、不自动导入 JavaScript/TypeScript、不执行第三方包内脚本、不运行 npm/npx。技能内其他文件仍按 B 的惰性快照规则保存。
- 可信宿主代码扩展仍用前节方式显式配置。不支持任意第三方 Hook、外发通知、权限授予、任意指令执行、插件 SDK 或插件商店；不存在手动注册第二套 Runtime。
