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


### 生命周期语义（Runtime Refinement A）

- `run:start` 与 `run:step` 是尝试内的等待点：收到可选 `event.signal`，应在取消/累计截止时间到达时尽快停止；超时不再启动下一 hook 或反馈其迟到结果。执行期间的原累计截止使用实际引用计时器，即使一次性 CLI 无其他活动句柄也会正确落库暂停而不是提前以成功码退出。失败/取消不允许跳过原审批或续跑。
- `run:end` 是已经落库的本次尝试结果（完成时沿用 `idle`，其他为实际 awaiting/paused/reconcile）的可选通知。允许异步，但调用方不等待它完成；协作截止 1 秒，超时/异常仅安全日志提示、不会改写已提交运行结果。扩展必须自行遵守协作取消，不能将它用于必需文件写入、验收、后续模型/工具或权限执行。不得依赖 end 完成后才开始下一个 Run/close。
- 本地扩展仍是显式受信任任意宿主代码；限制等待时间和停止后续 hook **不等于强制杀死不合作 JS、同步阻塞或外部副作用**。禁止依赖该机制隔离不可信扩展。
