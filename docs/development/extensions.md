# 本地扩展

扩展是用户明确授予的受信任本地代码。官方 AI SDK Tool 和实际 Runtime 复用，不创建第二套插件执行引擎。配置：

```dotenv
AGENT_TRUST_LOCAL_EXTENSIONS=1
AGENT_EXTENSIONS='["/path/to/your-extension.ts"]'
```

使用 `defineExtension({ id, setup(api) { ... } })` 注册功能。扩展文件必须位于用户明确选择的本地路径，不扫描任意项目、不安装第三方远程插件。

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
