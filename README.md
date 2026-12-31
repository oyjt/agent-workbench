# Agent Workbench

本地优先的多模型通用 Agent 工作台。基于 Vercel AI SDK 7、TypeScript、Node.js、SQLite，CLI 与 Web 共用真实工具、审批、持久化及恢复机制。当前开发版本 **1.1.0**，不代表已发布正式 Release。

## 快速开始

功能最低 Node.js 22.18.0，开发版本见 `.nvmrc`，部署应采用已修复漏洞的最新 LTS 补丁版。使用 pnpm 11.25.0。

```bash
pnpm install --frozen-lockfile
pnpm web
# 浏览器访问 http://127.0.0.1:3210
```

左侧「扩展管理」查看、筛选和受控安装 Skills、MCP 与声明式 Plugins，安装待重启与当前使用权限明确分离。左下角设置配置模型与工作区，或复制 `.env.example` 为 `.env` 后填写真实配置。支持 OpenAI Chat、OpenAI Responses、Anthropic、Google、OpenAI Compatible；API Key 仅由服务端读取环境变量。模型能力由实际供应商决定。

```bash
cp .env.example .env
pnpm chat
pnpm chat --profile local --workspace project
pnpm chat --session <会话ID> --resume
pnpm chat --help
```

生产式本地启动：`pnpm build` 后 `pnpm start`。

## 主要能力

- **统一对话**：普通聊天与 Agent，模型、推理及联网选择，流式 Markdown、实际运行进度、消息分支、搜索、主题以及移动端。支持文本、PDF/DOCX/XLSX 和已声明视觉能力的模型图片输入。
- **Agent 工具**：官方 ToolLoopAgent、Skills（受控包安装、固定 GitHub 版本与双公开目录）、MCP、工作区文件、真实 Git 审查、固定项目命令、计划及结构化人工提问；敏感操作因审批或权限受阻时如实显示。
- **持久化与恢复**：SQLite 原始消息、Run、审批和效果账本；有界自动续接、可核实结束及安全恢复。未知副作用不自动重放，未验收交付不冒充完成。
- **文件与产物**：版本绑定的拟议/已验证 Diff、精确文本引用、消息卡直达右侧 HTML/SVG 安全静态预览（最新已保存版本跟随），及真实 PDF/DOCX/XLSX 下载。
- **上下文与历史**：展示索引范围读取、消息定位和工具结果按需查看；当前允许时使用已验证大型工具结果的引用投影，完整原始历史不变；可按需启用早期已完成长助手回答的确定性省略（默认关闭，无模型摘要调用），保留用户原文与最近完整轮。
- **状态与观测**：历史会话行显示真实 Run/Job/待审批/需核实状态，可直接进入原会话处理；跨会话必要提醒与记忆独立，Token 和耗时在运行详情展示，无额外调度器。
- **模型原生联网**：按所选模型与权限使用原生搜索和安全公开网页读取，区分候选来源、供应商引用及真实正文证据；引用不等同已核实原文。

## 工程结构

```text
apps/cli      终端交互
apps/server   Hono API / SSE
apps/web      React / Tailwind CSS / shadcn/ui / Streamdown
packages/core       Agent / Provider / 工具 / Policy / SQLite
packages/protocol   公共 DTO / Schema
tests/             核心、集成及真实浏览器测试
benchmarks/        可复现实验
docs/              现行指南与研究证据
```

## 安全与数据

仅定位受信任的本地工作环境，默认环回监听，不应直接开放公网。工作区须显式选定；可信宿主命令与扩展不等于 OS 沙箱，Linux 隔离自检失败不得回退宿主执行。外部副作用不保证 exactly-once；真实模型诊断及付费 Eval 必须主动确认。默认数据目录 `.workbench/v8`，当前 SQLite 格式 2；旧库不被自动迁移、覆盖或删除，格式不兼容时请显式选择新的 `AGENT_DATA_DIR`。详见[安全边界](docs/security.md)。

## 开发与测试

```bash
pnpm check
pnpm exec playwright install chromium
pnpm test:e2e
pnpm eval
pnpm benchmark  # 可选，缓存策略实验
```

默认测试使用本地合成 HTTP、SDK Mock、临时工作区和真实 SQLite，无付费模型请求。详见[开发指南](docs/development/README.md)。

## 文档

- [完整文档索引](docs/README.md)
- [配置](docs/guides/configuration.md) · [使用](docs/guides/usage.md) · [Web 对话](docs/guides/chat-experience.md)
- [架构](docs/architecture.md) · [设计规范](DESIGN.md) · [开发约定](AGENTS.md)
- [版本兼容性](docs/runtime/node-compatibility.md) · [安全边界](docs/security.md)
- [扩展安装指南](docs/guides/managed-tools.md) · [扩展最终验收](docs/extension-system-final-review.md) · [Runtime 专项最终验收](docs/runtime-refinement-final-review.md) · [其他真实验收证据](docs/README.md#研究与验收)

MIT License。
