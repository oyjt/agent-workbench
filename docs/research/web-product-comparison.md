# Web Agent 产品对标与界面收敛

核查日期：2026-12-25。范围：浏览器端对话体验，不把桌面/CLI 功能混同为网页已具备能力；商业产品以官方帮助或开源文档为依据，不声称对所有付费功能完成实机验收。

## 1. 参考对象与定位

| 产品 | 值得参考的 Web 体验 | 官方证据 |
| --- | --- | --- |
| neo-chat | 紧凑的双栏工作台、可折叠会话侧栏、统一的模型/工具入口、按角色组织的消息、自动增长输入区、全局查找、流式和复杂 Markdown、长历史窗口 | [固定源码 08a269b](https://github.com/u14app/neo-chat/tree/08a269bb61a6058925c30828735515b853223f28) |
| ChatGPT | 对话和历史搜索、消息分支、项目上下文、文件输入、网页搜索、Canvas 交付 | [历史搜索](https://help.openai.com/en/articles/10056348-finding-your-chats-projects-and-files-in-chatgpt) · [Projects](https://help.openai.com/en/articles/10169521-projects-in-chatgpt) · [文件输入](https://help.openai.com/en/articles/8555545-uploading-files-audio-and-videos-to-chatgpt) |
| Claude | 清晰消息与审批、网页搜索/阅读、项目、独立持久产物、历史查找 | [Web Search](https://support.claude.com/en/articles/10684626-enable-and-use-web-search) · [Artifacts](https://support.claude.com/en/articles/17153992-what-are-artifacts-and-how-do-i-use-them) · [新版布局](https://support.claude.com/en/articles/18694317-get-started-with-the-new-look-in-claude) |
| DeepSeek | 清晰的网页搜索、URL 阅读、文件解析、推理模式与引用 | [官方 App/API 能力说明](https://api-docs.deepseek.com/news/news261113/) · [Web Tools](https://api-docs.deepseek.com/guides/web_tools/) |
| Kimi | 模型选择、文件和图片入口、URL 阅读、Agent 搜索与文档交付 | [网页端对话指南](https://www.kimi.com/en/help/new-user-guide/agentic-chat) · [Search](https://www.kimi.com/en/help/features/search) |
| ZCode | 多任务/会话组织、工作区与模型/权限配置、文件与 Review、运行事件。其完整 ADE 同时包含桌面功能，不应把所有能力当成普通网页会话的最低标准 | [官方 Agent](https://zcode.z.ai/en/docs/agents) · [ADE Tools](https://zcode.z.ai/en/docs/ADE-tools) · [源码仓库](https://github.com/zai-org/ZCode) · [协议](https://github.com/zai-org/ZCode/blob/main/docs/zcode-protocol.md) |

neo-chat 源码核查：

- [文本/颜色/布局变量](https://github.com/u14app/neo-chat/blob/08a269bb61a6058925c30828735515b853223f28/src/app/globals.css)：语义表面色、字体、蓝色品牌强调及 Markdown 样式变量。
- [Sidebar.tsx](https://github.com/u14app/neo-chat/blob/08a269bb61a6058925c30828735515b853223f28/src/components/layout/Sidebar.tsx)：折叠导航、会话分组与上下文菜单。
- [MessageInput.tsx](https://github.com/u14app/neo-chat/blob/08a269bb61a6058925c30828735515b853223f28/src/components/chat/MessageInput.tsx)：紧凑的同一个输入区，文件/工具动作集中在底部，拖放状态，输入自动增长。
- [MessageItem.tsx](https://github.com/u14app/neo-chat/blob/08a269bb61a6058925c30828735515b853223f28/src/components/chat/MessageItem.tsx)：统一角色头像、身份、内容及消息操作。
- [VirtualizedMessageTimeline.tsx](https://github.com/u14app/neo-chat/blob/08a269bb61a6058925c30828735515b853223f28/src/components/chat/VirtualizedMessageTimeline.tsx)：长历史窗口与消息时间线。

本项目借鉴结构和交互，而不复制 Logo、品牌样式或引入 neo-chat 的 Next.js、Prisma 等技术栈。统一一套 Workbench 布局，ChatGPT、Claude、DeepSeek、Kimi、ZCode 等只是配色，不是五套不同的前端。

## 2. 实际差距与优先级

| 能力 | 当前 Workbench / 本轮 | 对标差距 | 建议 |
| --- | --- | --- | --- |
| 清晰会话入口 | 本轮统一窄侧栏、日历分组、置顶、折叠、键盘搜索、会话标题、居中欢迎页 | 新建时模型由侧栏预选；缺工作区树与文件夹组织 | P0 本轮完善；P1 工作区分组/过滤，不重复造独立项目系统 |
| 会话查找与管理 | SQLite 标题及正文搜索、重命名、置顶、归档、删除、独立分支、JSON/Markdown 导出；本轮增加 Cmd/Ctrl+K | 未做匹配片段、全文定位、跨项目知识记忆；列表最多200条 | P1 高亮与分页、消息定位；暂不引入 RAG |
| 消息输入 | 本轮自动增长、拖放/粘贴/选择文件走同一验证、快捷提示、四个起步建议 | 仍限三附件及图像/UTF-8 文本，无 PDF/Office 多媒体解析 | P1 扩充 PDF/Office 解析和可访问的输入拖放体验；不先做音视频 |
| 消息阅读 | Streamdown、真实流式、代码复制/下载、数学、Mermaid、表格、CJK；本轮统一角色、间距、卡片和操作，增加单条 Markdown 下载 | 缺完整文档预览、独立阅读模式、对更大历史的端到端分页/虚拟化 | P1 按需产物面板，服务端分页；不执行不可信 HTML |
| 模型与运行方式 | OpenAI/Anthropic/Compatible 等模型配置、新会话选择、权限/工作区冻结、SDK 官方执行 | 缺同会话快速切换模型、供应商能力同步、细粒度且可审计的推理档位 | P1 新会话/安全分支选择兼容模型；不直接修改已有边界 |
| 网络搜索与网页阅读 | 可配置可信 MCP 扩展，但核心默认没有原生联网检索/抓取 | DeepSeek、Kimi、Claude、ChatGPT 有真实检索/网页阅读和引用 | P1 明确选择来源、SSRF 防护、内容隔离、真实引用；不默认开启 |
| Artifacts / Canvas | 代码、Mermaid、Markdown 和实际工具结果，暂无独立产物库和编辑/预览 | Claude、ChatGPT、Kimi 可交付结构化文档或交互产物 | P1 安全文本/代码产物，记录文件路径和内容；P2 真实隔离后再考虑网页预览 |
| Agent 执行 | 审批、人工问题、动态计划、子 Agent、后台命令、真实执行事件与 Token，持久恢复 | 缺稳定的项目文件浏览器、工作树 Review、按任务撤销和自动测试联动 | P1 只读文件树、真实 Git diff Review；撤销必须明确范围，不能假装外部操作可撤销 |
| 持续任务 | 本地后台命令及有限会话恢复 | 缺跨端、计划触发、远程执行队列及公网多租户 | P2 按实际使用需求；保留本地优先和 API 边界 |
| 增强研究、知识库、语音、同步 | 当前不支持或仅可信扩展接入 | 商业产品覆盖面更大 | 非本期；Deep Research、RAG、语音、云同步不因“对标”强制实现 |
| 安全与隐私 | 真实权限与审批、路径规则、资源限制、隔离失败关闭、无远程自动图片、CSP | 当前本地服务不等于公网多用户安全，真实隔离依赖平台 | 必须继续验证 OS 隔离，不以 UI 样式弱化审批和执行边界 |

P0 针对用户直接可见的交互：保持统一的整体结构和阅读密度，优先真实功能，勿用无效展示按钮。P1 下一阶段以网页阅读/可信搜索、附件与安全产物、项目 Review 为主，而不是复制商业产品所有服务。P2 留给真实需求。

## 3. 本轮设计验收

使用同一套 CSS 变量和公共组件；所有主题仅修改语义颜色。对于 1440×900 与窄屏，导航可折叠、面板不覆盖输入操作；长会话与 Markdown 使用相同阅读宽度。所有操作有键盘可访问名称，选择/粘贴/拖放不会越过既有附件约束。正式的会话/工具/审批状态仍通过原服务端协议。
