# 扩展开发指南

扩展用于组合已存在的 Agent Runtime，不提供第二套 Agent Loop、插件市场或远程安装器。官方 AI SDK Tool 定义直接复用。

## 启用本地扩展

```dotenv
AGENT_TRUST_LOCAL_EXTENSIONS=1
AGENT_EXTENSIONS='["./extensions/example.ts"]'
AGENT_PRESET=coding
```

路径为当前启动目录下的显式本地文件（.ts/.js/.mjs）。查看 [完整示例](../extensions/example.ts)。Node 运行该代码时拥有宿主进程权限，**仅加载自己审计并信任的代码**；并非沙箱。默认不扫描工作区、不安装包、不下载远程 URL；配置、模块版本及静态指令进入会话 scope，变化后用新会话。不要借扩展绕开权限机制。

## 注册接口

| API | 用途 |
| --- | --- |
| registerTool | 官方 `tool()`，Zod 输入校验、本地 execute；可设置 deferLoading |
| registerCommand | CLI 斜杠命令，参数和当前会话 ID |
| on | run:start / run:step / run:end / close 生命周期 |
| addPromptSection | 固定可信指令，按 order 与命名空间 ID 排序 |
| addContext | 动态事实，变化才追加到下一用户轮，不可用作权限 |
| registerSkillDirectory | 注册本地技能目录，按需加载 SKILL.md |
| registerTheme | 安全主题 JSON |
| registerUI | 提供 Web 展示的纯文本信息，不注入 HTML/JS |

扩展由 defineExtension 定义唯一 id 和可异步 setup，启动注册结束后封闭注册窗口；内置命令、工具以及 MCP 命名空间不可覆盖。外部工具默认需审批，未知结果不得自动重放。工具说明和参数 Schema 需稳定，避免按请求改变描述或创建随机名称。工具应设计幂等键，但应用无法保证第三方 exactly-once。命令和 hooks 是受信任宿主代码，不是模型工具审批的替代品；扩展应限于必要操作并主动避免密钥输出。

## 预设

general（默认）、coding、research、planning 使用同一 Runtime。research 禁止 Bash，planning 不开放外部工具；预设与用户策略组合只能收紧权限。配置选定后创建新会话，不改变运行中的上下文。Provider 继续通过已有官方适配器配置；没有额外 Provider 注册层，因为当前不需要。
