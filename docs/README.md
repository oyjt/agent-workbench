# 文档索引

## 产品与使用
- [配置：模型、工作区、权限及环境变量](guides/configuration.md)
- [CLI 与 Web 使用指南](guides/usage.md)
- [Web 对话、推理、版本和续写](guides/chat-experience.md)
- [会话产物](guides/artifacts.md)
- [工作区文件浏览、@ 引用与 / 快捷指令](guides/workspace-browser.md)
- [记忆建议与明确确认](agent-memory-task-center.md#记忆建议与确认保存)
- [受管 MCP 与 Skills 安装](guides/managed-tools.md)
- [产物版本历史与精确引用](guides/artifacts.md#产物版本历史与基于指定版本修改)
- [浏览器操作（Playwright MCP）](guides/browser.md)
- [联网搜索与网页正文读取](guides/web-tools.md)
- [文档读取](guides/document-reader.md)
- [记忆、任务中心和工具耗时](agent-memory-task-center.md)
- [UI 设计规范](../DESIGN.md)

## 架构与安全
- [架构与运行生命周期](architecture.md)
- [安全边界与隔离要求](security.md)
- [Node.js / SQLite 兼容性](runtime/node-compatibility.md)

## 开发
- [开发与测试](development/README.md)
- [扩展接口](development/extensions.md)

## 性能与研究
- [v1.0.0 P0 完整验收](research/v10-p0-acceptance.md)
- [v1.0.0 P1 完整验收](research/v10-p1-acceptance.md)
- [Agent Eval 基线与真实评测](research/agent-evaluation-v10.md)
- [缓存策略](performance/cache-optimization.md)
- [确定性缓存实验](performance/cache-benchmark.md)
- [Runtime Refinement 阶段 A：可靠收尾与事件一致性](research/runtime-refinement-a.md)
- [Runtime Refinement 阶段 B：结束原因与自动续接复核](research/runtime-refinement-b.md)
- [Runtime Refinement 阶段 C：工具结果归档](research/runtime-refinement-c.md)
- [Runtime Refinement 阶段 D：供应商超时与安全恢复](research/runtime-refinement-d.md)
- [Runtime Refinement 阶段 E：任务提醒、交互与实际渲染](research/runtime-refinement-e.md)
- [参考项目与设计选择](research/reference-designs.md)
- [Web Agent 产品对标与界面收敛](research/web-product-comparison.md)
- [对话 UI 与联网权限对齐审计](research/ui-refinement-audit.md)
- [内置工具与联网能力审计](research/builtin-capability-audit.md)
- [v0.8.0 联网搜索与 DeepSeek 原生协议核查](research/v08-web-search-review.md)
- [早期 SDK 审计证据（历史调研，非当前架构规范）](research/sdk-capability-audit.md)
- [早期 Harness 调研（历史研究）](research/harness-research.md)

当前实现以 [README](../README.md)、[架构](architecture.md) 与实际源码为准。

## 版本说明
- [v0.8.0 联网搜索与引用](releases/v0.8.0.md)
- [v0.7.0 Web 对话体验](releases/v0.7.0.md)
- [v0.6.0](releases/v0.6.0.md)
