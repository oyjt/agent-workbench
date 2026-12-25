# 开发与验收指南

## 快速复现

```bash
nvm use                 # 22.23.2，仅用于开发兼容验证
node --version          # >=22.18.0
pnpm --version          # 11.25.0
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm eval
pnpm exec playwright install chromium
pnpm test:e2e
pnpm benchmark
# 一键：pnpm check（包含 Eval）
```

不需要连接真实模型；基础 pnpm check 不需要浏览器，完整 CI 另安装 Chromium 执行 Playwright；Provider、MCP、CLI、HTTP 与 Workflow 恢复测试使用环回服务、临时数据与独立子进程。Eval 是确定性 SDK 回归测试，覆盖工具结果、步数限制、人工审批和 deny 优先级，不等价于真实模型准确率评测。Playwright 浏览器验收：桌面 1440×900 和移动 390×844，覆盖流式消息、工具审批、刷新、切换会话、任务进度、无横向溢出。

## 模块职责

- `src/config/`、`src/providers/`：Zod 配置与官方模型工厂。
- `src/agent/`：ToolLoopAgent、环境组合、官方 context helper、聊天检查点。
- `src/tools/`、`src/skills/`、`src/mcp/`、`src/sandbox/`、`src/policy/`：必要的工具信任边界与官方适配。
- `src/storage/`：应用 SQLite；可信会话/审批/工具防重账本。
- `workflows/task.ts`、`src/workflow/`：官方 WorkflowAgent 和 Local World，应用仅存任务可见状态与安全副作用记录。
- `src/cli/`、`src/server/`、`web/`：CLI、Hono、React 工作台，共用核心；前端仅通过官方消息流读取服务端权威状态。
- `src/extensions/`、`src/presets/`、`src/preferences/`：显式本地扩展、预设、浏览器兼容主题 Schema。
- `tests/`：PoC、产品集成、故障恢复、Eval 与 Playwright。
- `benchmarks/`：本地 Mock 前缀与上下文容量对比，不代表真实 Provider 命中。

## 配置与安全

只在信任的本机使用。应用监听 127.0.0.1，校验 Host/Origin 和 JSON 类型，不支持远程多用户授权；不要通过反向代理直接公开端口。任何可连接本机端口的本地进程都在信任边界内。模型和 MCP 凭据通过服务端环境配置；不要将真实密钥写入源码、测试、日志、任务目标或技能。SQLite 文件包含对话和工具输出，默认不进 Git，权限由本机账户和目录保护；数据库不是加密存储。

明确选择已经筛选的非敏感工作区，仅使用经过信任的 MCP stdio 命令/HTTP 地址。MCP 不是 OS 沙箱；虚拟 Bash 不提供宿主真实执行或跨进程文件恢复。工具输入、技能正文、远端工具结果都是数据，不可用它们替代用户审批。权限 deny > ask > allow，敏感工具不能取消审批。已知完成结果可以复用；执行结果未知时进入 reconcile，人工核实后才放弃，不重放。

## 运行与故障排查

- `pnpm chat` / `pnpm dev`：普通会话；`--session ID` 或 `/history` 选择及查询历史；`/resume` 恢复已记录检查点。
- `pnpm web` 或 `pnpm serve`：构建轻量 Web 与正式 Workflow 定义，启动唯一 Local World worker。
- `pnpm task start "目标"`、`list`、`status ID`、`approve ID KEY yes/no`、`pause/resume/cancel/retry ID`：同一 worker 的本地 API，不另建 World。
- Provider 报错：确认模型 ID、Base URL、凭据、模型对工具/结构化输出的支持。不同兼容服务能力并不相同。
- 进程意外退出：普通会话通过 `/resume` 或 Web 恢复；持久任务使用相同数据目录、配置和版本重启服务。若检测到未决外部效果或丢失虚拟沙箱，停止自动恢复。
- `AGENT_DATA_DIR` 默认 `.workbench/v7`，应用 SQLite 与官方 world.db 各自负责不同职责。只允许一个 World owner，不共享目录启动多个 worker，不支持旧代码数据迁移。

发布原则：先通过 pnpm check、pnpm test:e2e、pnpm benchmark 并确认 CI，发布时以明确 Git commit 对应版本和 Release notes 为准，不自动发布一般开发提交。
