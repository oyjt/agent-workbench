# 参考项目与设计选择

研究与对照不复制大型框架的实现。源码对比重点是产品能力、状态所有权、可恢复执行以及安全边界。

- [Pi](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sessions.md)：会话分支、上下文及扩展；不复制其 Agent Loop。
- [OpenCode](https://opencode.ai/docs/permissions/)：权限规则及执行范围。
- [Claude Code](https://code.claude.com/docs/en/how-claude-code-works)：检查点、按需工具、上下文与人工确认。
- [Kimi Code](https://moonshotai.github.io/kimi-code/en/guides/sessions)：会话分支、重命名及恢复。
- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/index.md)：独立工作区与项目任务体验；不复制复杂插件容器。
- [ZCode](https://github.com/zai-org/ZCode)：共享 CLI/Web 的开发工作台。
- neo-chat（调研提交 `08a269bb61a6058925c30828735515b853223f28`）：[Markdown 增强渲染](https://github.com/u14app/neo-chat/blob/08a269bb61a6058925c30828735515b853223f28/src/components/content/README.md)、[分支模型](https://github.com/u14app/neo-chat/blob/08a269bb61a6058925c30828735515b853223f28/src/lib/chat/messageTree.ts)、[虚拟消息时间线](https://github.com/u14app/neo-chat/blob/08a269bb61a6058925c30828735515b853223f28/src/components/chat/VirtualizedMessageTimeline.tsx)。
- [AI Elements](https://elements.ai-sdk.dev/)、[Streamdown](https://streamdown.ai/docs/usage)：复用成熟消息组件及流式 Markdown，不自行实现 Markdown parser。

当前优先统一状态所有权、轻量可恢复会话分支、安全执行、动态设置、按需渲染。真正分布式 Workflow、任意 HTML 产物、完整知识库、跨设备同步、IDE ACP 和复杂代理协作并非当前必需。真实模型准确率需另行进行经过授权的业务评估。
