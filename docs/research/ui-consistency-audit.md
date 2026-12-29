# Web UI 一致性审查与修复

审查基线：main `aa3bdd4ed6a92e9b5ccccde539cfe40944e874c1`。本轮仅修改 Web 展示/交互及对应测试与文档，不增加业务功能、依赖、后端 API 或数据格式。

## 发现与处理

| 原有问题 | 改造 |
| --- | --- |
| `components.json` 配置了 shadcn/ui，但实际通用层只有 Button、Dialog、Collapsible。业务 TSX 中存在 19 个原生 select | 从官方 new-york-v4 registry 引入 Select，统一通过薄适配 SelectField，保留原 value、空值继承、分组、禁用选项、模型及工作区切换和所有既有权限守卫 |
| 27 个原生 input、8 个 textarea 混合使用 `aw-field` 及多种临时 class；checkbox/radio 依赖浏览器默认外观 | 使用 Input、Textarea、Label、Checkbox、RadioGroup；清理旧 aw-field，统一 36px 表单、8px 圆角、边框、焦点和禁用；保留 4 个隐藏文件输入、原生色彩选择及需要 IME/光标行为的专用 Composer |
| 模型诊断和 CSV 有两套原生 table 样式，表头、行距、边框、状态色不同；窄屏可能截断 | 使用 Table 语义组件和局部横向滚动；诊断 Badge 使用主题状态色，CSV 保留普通数据行与边界；Streamdown Markdown 表格只对齐视觉样式，不替换它原有复制/下载、流式和安全能力 |
| 三处菜单、两处 Popover 直接操作 Radix 并重复浮层 class | 统一为 registry DropdownMenu、Popover；菜单内删除使用 destructive 变体，明暗切换有选中标识 |
| 工具管理自绘标签，其他按钮分类缺少当前状态反馈 | 工具管理使用 Tabs；设置/右栏分类保留原业务导航和未保存守卫，使用 Button 及 aria-pressed；移动端 3 列设置导航 |
| 自定义色彩输入、主题命名字段及详情折叠控件的边框/焦点不统一 | 调整直接可见字段，原生文件与颜色选择、details、主题预览和专用 Composer 保留，因为与共享 UI 组件功能不重复或具有专用交互约束 |

## 验收口径

- 保持现有 256px 左栏、64px 顶栏、800px 阅读与 Composer 轴、18px Composer 圆角，以及按需右侧详情。Neutral + system 及用户已保存配色不变。
- 确认真实选择、空值/默认、键盘、焦点返回、禁用/审批状态、模型切换独立分支、预设保存与产物历史编辑守卫。
- Chrome/Chromium 实际运行 1440、1280、390、375 及既有平板尺寸测试；表格只在自己的容器内滚动，界面不增加全页横向溢出。
- 使用既有 fixture，不向真实模型发送计费诊断，不修改 Agent 权限。
- UI 测试适配真实可见 Radix listbox/option；不操作隐藏 select，测试仍验证原业务结果。

## 本地验证结果

- `pnpm install --frozen-lockfile` 成功，未修改 package.json/pnpm-lock.yaml。
- 实施期间 `pnpm check` 通过（48 个测试文件、180 个 Vitest 测试）；最后的 UI 微调后再次通过 format:check、lint、typecheck 及 build:web。
- 全量 Chromium E2E 62 项首轮为 61 通过、1 项新用例超时（切换外观后未显式切回模型供应商标签）；60 项原有用例全部通过。修正新用例导航与焦点等待后，2 项专项通过；最终构建后再次运行 7 项产物/设计/诊断/新 UI 专项，7 项全部通过。
- 测试浏览器为本地临时 Chromium 158（执行环境未提供 Chromium 实际二进制、Playwright CDN 下载被拒，使用独立临时测试浏览器，不引入项目依赖）。桌面/手机截图仅用于本地检查；未提交测试截图、日志或数据。
