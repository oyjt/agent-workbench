# Web 主题开发

Web 使用 React 19、Tailwind CSS v4、shadcn/ui 源码组件与少量 AI Elements。Hono 仍直接提供 esbuild 构建的静态资源，Node 核心不依赖 React。官方 registry 组件来源及许可见 [THIRD_PARTY.md](../web/THIRD_PARTY.md)。

主题定义见 [src/preferences/theme.ts](../src/preferences/theme.ts)。内置 Light、Dark、System（跟随浏览器）、Tokyo Night、Dracula、Catppuccin Mocha、GitHub Light。主题面板支持即时预览、应用、取消、纯 JSON 导入与导出、持久化选择和自定义颜色。切换不触发模型调用，也不重置对话、审批或运行状态。

## 语义 Token

背景、前景、卡片、主色、边框、弱色、成功/警告/错误、侧栏、消息、工具、代码、diff 添加/删除和 syntax 颜色由 CSS Variables 表达；组件优先使用 Tailwind 语义 class（如 bg-background、text-foreground、bg-code），不要硬编码某个主题的色值。主题 JSON 需包含所有 token，仅允许六位十六进制颜色、有限名称及严格字段；不得导入 CSS、外链、JS 或 HTML。自定义主题禁止覆盖内置 ID。

从面板导出任意内置主题作为模板，再修改名称和 token 即可导入；示例：

```json
{
  "id": "custom-example",
  "name": "我的主题",
  "mode": "dark",
  "tokens": { "...": "请从导出的完整模板复制全部 token" }
}
```

主题可由可信扩展 registerTheme 提供，仍经过同一 Zod 校验。浏览器本地保存的仅为主题偏好，不包含模型密钥。UI 只对实际输出做 JSON syntax 与 unified diff 着色；没有完整语言解析器，不伪造文件变更或模型推理。

## 真实浏览器截图

以下均由 Playwright 以真实 Hono、本地 Mock 模型和 SQLite 会话截取，不是设计稿。对话、审批、Token 用量与主题持久化均经过自动化断言。

![Dracula 主题的等待审批](images/harness/01-approval-dark.png)

![实际返回的模型用量与缓存面板](images/harness/02-usage-metrics.png)

![自定义主题导入与编辑](images/harness/03-theme-manager.png)

![移动端持久任务页面](images/harness/04-mobile-tasks.png)

构建取舍：沿用 esbuild/Tailwind CLI；React 与官方 UI registry 使 minified JS 从旧版约 82 KiB 增至约 837 KiB（gzip 约 213 KiB），避免再引入路由框架、状态库或全套 AI Elements。单机应用不依赖 CDN。严格 CSP 仍保留；Chromium 在 Radix 弹窗滚动锁时记录内联样式 CSP 警告，当前弹窗与主题功能实测可用，未放宽 style-src。
