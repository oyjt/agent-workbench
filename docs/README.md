# 文档索引

## 现行指南

- [配置](guides/configuration.md) · [使用：CLI、附件、工作区引用和快捷指令](guides/usage.md) · [Web 对话](guides/chat-experience.md)
- [产物与版本](guides/artifacts.md) · [联网工具](guides/web-tools.md) · [浏览器 MCP](guides/browser.md) · [受管 MCP/Skills](guides/managed-tools.md)
- [跨会话记忆、会话状态与观测](agent-memory-observability.md)
- [架构](architecture.md) · [安全](security.md) · [设计规范](../DESIGN.md) · [开发约定](../AGENTS.md)
- [开发测试](development/README.md) · [扩展](development/extensions.md) · [Node/SQLite 兼容性](runtime/node-compatibility.md)
- [缓存与上下文](performance/cache-optimization.md) · [可复现缓存实验](performance/cache-benchmark.md)

## 研究与验收

- [扩展体系最终审查与验收（A–F）](extension-system-final-review.md)

- [扩展体系 A：来源、注册与执行安全](research/extension-system-a.md) · [B：Agent Skills 与受控包安装](research/extension-system-b.md) · [C：MCP 引用、Registry 与 OAuth](research/extension-system-c.md) · [D：声明式插件、命令与本地审计](research/extension-system-d.md) · [E：统一扩展管理与 Composer](research/extension-system-e.md)

- [已完成 Run 快照共享提案与独立 PoC](performance/run-snapshot-proposal.md)（仅设计，未变更生产存储）

### Runtime Refinement

- [阶段 A：可靠收尾](research/runtime-refinement-a.md)
- [阶段 B：结束原因与自动续接](research/runtime-refinement-b.md)
- [阶段 C：工具结果归档](research/runtime-refinement-c.md)
- [阶段 D：供应商超时与安全恢复](research/runtime-refinement-d.md)
- [阶段 E：任务提醒及真实渲染](research/runtime-refinement-e.md)
- [阶段 F：已有能力与实证复核](research/runtime-refinement-f.md)
- [阶段 G：范围与取舍](research/runtime-refinement-g.md)
- [阶段 H：文档精简及最终验收](runtime-refinement-final-review.md)

### 高价值技术与验收证据

- [SDK 能力审计](research/sdk-capability-audit.md) · [Harness 参考源码](research/harness-research.md) · [Web 产品对标](research/web-product-comparison.md)（历史调研，不是现行规范）
- [Agent Eval](research/agent-evaluation-v10.md) · [自动续接验收](research/auto-continuation-report.md) · [执行可靠性验收](research/execution-reliability-report.md)
- [v1.1 验收](research/v11-acceptance.md) · [SQLite 读侧实测](research/v11-e-history.md) · [平台隔离初始矩阵](research/v11-f-isolation.md)
- [v1.1 加固验收](research/v11-hardening-acceptance.md) · [SQLite 写侧实测](research/v11-hardening-history.md) · [严格 Linux 正向证据](research/v11-hardening-isolation.md) · [公网 HTML 安全](research/v11-hardening-web-fetch.md)

## 历史固定证据

以下旧阶段原文均保存在精确 Git 提交，适用于当时的测试及架构，不作为现行说明。未重写历史。

- [releases/v0.5.0.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/releases/v0.5.0.md)
- [releases/v0.6.0.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/releases/v0.6.0.md)
- [releases/v0.7.0.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/releases/v0.7.0.md)
- [releases/v0.8.0.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/releases/v0.8.0.md)
- [research/reference-designs.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/reference-designs.md)
- [research/builtin-capability-audit.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/builtin-capability-audit.md)
- [research/v08-web-search-review.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v08-web-search-review.md)
- [research/final-ui-p0-audit.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/final-ui-p0-audit.md)
- [research/ui-consistency-audit.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/ui-consistency-audit.md)
- [research/ui-refinement-audit.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/ui-refinement-audit.md)
- [research/v09-p0-acceptance.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v09-p0-acceptance.md)
- [research/v09-p1-acceptance.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v09-p1-acceptance.md)
- [research/history-performance-v09.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/history-performance-v09.md)
- [research/session-search-p1.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/session-search-p1.md)
- [research/v10-p0-acceptance.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v10-p0-acceptance.md)
- [research/v10-p1-acceptance.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v10-p1-acceptance.md)
- [research/auto-continuation-preflight.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/auto-continuation-preflight.md)
- [research/execution-reliability-preflight.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/execution-reliability-preflight.md)
- [research/maintenance-cleanup.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/maintenance-cleanup.md)
- [research/v11-preflight-review.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v11-preflight-review.md)
- [research/v11-hardening-plan.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v11-hardening-plan.md)
- [research/v11-a-verification.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v11-a-verification.md)
- [research/v11-b-recovery.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v11-b-recovery.md)
- [research/v11-c-git.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v11-c-git.md)
- [research/v11-d-tests.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v11-d-tests.md)
- [guides/document-reader.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/guides/document-reader.md)
- [guides/workspace-browser.md](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/guides/workspace-browser.md)
