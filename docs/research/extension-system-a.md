# 扩展体系阶段 A：来源、注册与执行安全

基线：`91775b84e9ac436d7fd4d00b8df0333dd9b1e0fe`（PR #37 合并）；范围来自 [阶段 0 路线图](https://github.com/oyjt/agent-workbench/blob/1410e6cdf52e4674f733122abd4360dc54b272b6/docs/extension-system-roadmap.md)。只完成 A：不建设 Skills 市场、MCP 资源/认证、声明式插件、独立管理页面或新执行引擎。实际操作与约束详见 [本地扩展指南](../development/extensions.md)。

## A1：同一工具来源与执行路径

- `tools/catalog.ts` 仅负责 SDK ToolSet 的碰撞检查及真实元数据投影，`openEnvironment` 集中注册来源，`ExecutionCatalog` 使用同一套 Schema 结构投影及运行工具条件；不增加第二个工具执行器。禁用项仅作为诊断信息，不参与真实 ToolSet。原生 SDK Provider tool 与百炼请求参数复用统一判定；ask/deny 不发送原生工具/参数，参数能力不注册伪造本地 executor。Run 才有的工具不虚构 Schema。
- `mcp/index.ts` 原本已检查组合名称碰撞，但按顺序留下首个；现先检查全部实际发现的合成名称，任何双方碰撞都不留下胜者，关闭失效连接。MCP 启动探测工具严禁进入 Run（仍仅供目录、冻结指纹使用），实际运行连接必须核对归属/Schema。受管集合继续拒绝整批错误，外部节点独立故障隔离。
- 内建、工作区、技能、MCP、可信本地扩展、供应商与运行时来源可区分；预设过滤后显示未启用但不注册。真实执行仍为 `ToolLoopAgent`、官方 SDK `toolSearch`、Policy/审批/ledger；普通对话、子任务、续接和已有累计预算不扩大工具范围。

## A2：可信扩展原子注册及有界等待

- `ExtensionRegistry.add` 暂存收集、同步提交，任何失败（包括 setup 吞掉注册异常）整批不注册；校验 tool/command/保留名与 ID，迟到注册失效。setup/导入、上下文和用户显式命令有引用计时器；上下文失败未创建 Run；close 各有上限，所有已登记清理独立尝试，异常或超时不虚构强杀。运行前后的现有 hook 保留原时间语义及终态权威。
- 部分启动失败关闭已登记的可信扩展资源、已建立的 MCP 和 Job 管理器。只提供给用户显式信任的本地 JS/TS；无第三方远程 import、Shell 安装器或任意插件脚本。本地宿主模块顶层副作用、传递依赖、同步阻塞和不合作执行仍不可由 Promise 强制隔离。
- `sessionScope` 原配置/SDK 指纹和独立模型服务绑定保持；已有 extension/skill/managed/MCP 指纹进一步绑定受信任入口及内容、实际技能根目录与 MCP 工具所属服务。旧冻结配置改变时按原规则只读/拒绝恢复，不通过 reset 放弃审批或不确定副作用。现有受管安装原子清单、确认、待重启/active 与 desired 分离，不新增 schema/表或兼容层。

## A3：回归及验收

- 本地真实 HTTP MCP + stdio：不同拼接前缀同名双方拒绝、健康工具仍可用、顺序无关、关闭实际子进程；同名同 Schema 换源冻结 scope 改变，不执行远端工具。原 MCP 失败/审批/未知 effect/旧 scope 回归保持。
- 真实 CLI 子进程：context 挂起明确未创建 Run、非零退出、零模型请求；setup 失败及已捕获冲突整批不注册、close 释放及迟到调用拒绝；真实本地 module 加载后失败资源收尾。已结束尝试 `run:end` 仍旁路，用户取消/累计预算/SQLite/SDK 正常链路继续使用已有测试。
- 实际工具目录检查来源、禁用、SDK schema 去敏结构；Hono 请求证明预设禁止工具未发给模型；Provider-native 与请求参数不混作本地 Tool，已有真实 HTTP fixture 检查百炼参数、审批、原生来源等。Skills 同名同正文换目录改 scope。

## 文件与依赖

- Core：`tools/catalog.ts`（来源/目录投影，复用 SDK；MCP schema 结构逻辑从原模块收敛）、`agent/environment.ts`、`agent/chat.ts`、`agent/deferred.ts`、`extensions/index.ts`、`mcp/index.ts`、`providers/index.ts`、`storage/scope.ts`、`skills/index.ts`；Core package 仅新增本仓库内部模块 export。
- 协议及入口：`packages/protocol/src/search.ts`、`apps/server/src/execution-catalog.ts`、`apps/server/src/chat.ts`、`apps/cli/src/index.ts`、已有 `tool-manager.tsx` 仅增加来源/状态展示。
- 回归：在既有 `extensions.test.ts`、`mcp-resilience.test.ts`、`management.test.ts`、`presets.test.ts` 增加必要安全断言，不重复现有测试。
- 无新外部依赖，锁文件、SQLite schema、Node engines、CI 不变。

## 验证环境

Node 22.23.2 / pnpm 11.25.0 / SQLite 3.51.3；真实本地 fixture，无付费模型调用。

| 检查 | 结果 |
| --- | --- |
| 冻结安装 | 6 个 workspace，锁文件与供应链策略校验通过 |
| `pnpm check` | 格式（247 文件）、类型检查、Lint、Vitest（48 文件 / 256 项）、构建全部通过；Vitest 58.39s |
| `pnpm eval` | 9/9（确定性/local HTTP/process safety），未调用付费模型 |
| Playwright Chromium 158 关键回归 | chat-experience / context-observation / presets / recovery / tool-installations / web-search 六文件 16/16，50.9s；真实 Hono 与 SDK fixture |
| 实页视觉核对 | 桌面 1440 与移动 390：工具管理对话框宽 576 / 358，页面无横向溢出，实际内置/Run/MCP 来源标签和“探测”语义可见 |
| 受管/外部碰撞独立进程验证 | 真实两条 stdio 合成同名，受管激活拒绝，两进程关闭、零 tools/call |

阶段 A 未增加任何第三方远程安装或 OAuth，未声称整个互联网服务兼容或任意宿主代码隔离。CI 对应精确提交结果由 GitHub Actions 记录；完整全量浏览器及严格隔离以 CI 和最终 F 阶段为准。
