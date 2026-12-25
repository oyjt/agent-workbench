# 使用指南

## 普通聊天

启动 `pnpm web`，在设置中配置一个有效模型，选择普通聊天或本地工作区，新建会话。发送文本、UTF-8/CSV 文本、PDF/DOCX/XLSX 文档或模型明确支持的 PNG/JPEG/WebP 图片。文件限制：最多三个、单个 2 MiB、总共 3 MiB，文本单个 32 KiB、总共 40 KiB。可通过文件选择器、拖放文件或从剪贴板粘贴文件添加附件；输入框随行数增长。Enter 发送，Shift+Enter 换行。不会执行附件内容。

左侧历史按置顶、今天、昨天、最近七天和更早分组；点击左上角图标可折叠或展开导航，Cmd/Ctrl+K 聚焦标题和正文搜索。会话菜单支持重命名、置顶、归档、删除、分支、JSON/Markdown 导出。导入只接受应用导出的纯文本 JSON 对话，不导入历史审批、附件二进制或外部操作账本。编辑较早的用户消息或重试最后一次回复会创建独立分支，原会话不变。助手消息下方的下载图标可保存单条 Markdown 回复。

## 执行项目任务

选择明确的 read-only 或 edit 工作区。使用 coding、research、planning 等预设控制基础能力，Agent 读取真实文件并提出计划或修改建议。写入、固定命令、MCP 工具及委派需要明确批准；当目标存在歧义时，Agent 可以使用结构化问题等待用户输入。

「运行」面板展示真实 Run 状态、计划、子 Agent、后台任务及持久化事件。「用量」展示供应商实际返回的 token/cache 数据。停止执行不会撤销已经提交的外部副作用。恢复只继续已保存的检查点与人工决定；遇到待核实状态须人工核实，不自动重试。

## 联网、文档与交付

输入框联网选择器控制本轮搜索模式；在设置页选择服务并测试连接。搜索/网页读取仍须通过对应权限，来源随 Session 恢复。工具管理列出当前配置及运行时工具、权限和按需加载状态。

PDF/DOCX/XLSX 上传后在服务端提取文字，刷新历史可查看文本预览，分支重送提取文字而非假称原始文档。Agent 的文本产物可通过「产物」对话框预览、编辑和下载。侧栏记忆与任务中心用于显式保存/删除跨会话记忆、定位待审批/暂停的实际 Run；用量面板同时展示实际本地工具耗时。详见 [联网](web-tools.md)、[文档](document-reader.md)、[产物](artifacts.md)、[记忆与任务中心](../agent-memory-task-center.md)。

## CLI

```bash
pnpm chat --profile local --workspace project
pnpm chat --session <ID> --resume
pnpm chat --session <ID> --history
pnpm chat --prompt "分析项目需求"
```

交互命令通过 `pnpm chat --help` 查看。非 TTY 默认拒绝需人工审批的工具，不会自动放行敏感操作。

## 外观

在主题设置选择 Workbench、ChatGPT/Claude/DeepSeek/Kimi/ZCode 风格或经典主题；内置风格支持独立浅色、深色、系统模式，JSON 自定义仅保存颜色 token。主题仅更改配色，不改变布局、模型、工作区或运行配置。
