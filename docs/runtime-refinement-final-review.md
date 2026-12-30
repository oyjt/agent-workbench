# Runtime 专项最终验收（A–H）

H 的精确起始 main：`1f6088161998f8bc8ad945c6fabd2bed6b896d73` / tree `688c3908050aff08d2e046a6aa74982f12d11165`。本阶段不增加运行时功能、不重构官方 ToolLoopAgent、不改既有协议、依赖、锁文件、数据库格式、权限或测试。只整理现行文档，归档旧说明至固定 Git 历史链接，并综合验证当前项目。没有付费模型调用或正式 Release。

## 各阶段真实结果

| 阶段 | 实际变化/取舍 | 本地主要验证 | 已合并 PR / 最终 main |
|---|---|---|---|
| A 可靠收尾 | 原 Run 权威状态、必要收尾与可选扩展区分、CLI 截止、跨会话/SSE 终态不回退 | 198/198、Eval9/9、Chromium62/62，CLI真实deadline 红绿 | [#27](https://github.com/oyjt/agent-workbench/pull/27) / `b6b42129db49c5f61c77952d0ab03c489fba3569` |
| B 有限续接 | 保留最多2次与累计预算；真实 Provider 固定原始结束码，明确 context 耗尽时不盲续；未知不存原文 | 201/201、Eval9/9、Chromium62/62 | [#28](https://github.com/oyjt/agent-workbench/pull/28) / `0d9ce72014a42831e32c5bacf08605b3ebaef4f6` |
| C 大工具结果 | 复用已完成可验证归档，真实请求投影，保留原历史/Checkpoint/Ledger；无自动摘要、权限不足不缩减 | 207/207、Eval9/9、Chromium62/62 | [#29](https://github.com/oyjt/agent-workbench/pull/29) / `bc81cff04b0ca4f60d81aa835044efaecbfec35c` |
| D 超时与恢复 | 官方 SDK 响应头/首有效/静默/工具与总deadline区分；真实拒绝原因，只有明确临时429可有限重试，硬配额与未知不复试 | 223/223、Eval9/9、最终Chromium62/62，严格Linux实测 | [#30](https://github.com/oyjt/agent-workbench/pull/30) / `ddbfad284b97c83d850dc50d0be129906c37d31d` |
| E UI与提醒 | 当前可见同真实Run普通完成不重复提醒，闲置任务入口不常驻；保留跨会话/后台/异常/审批。Composer受保护的光标提交，真实 Markdown 原生流和历史性能实测；不引入虚拟列表 | 224/224、Eval9/9、Chromium63/63；4规模×3样本前后各12；补充权限测试真正目标context再证 | [#31](https://github.com/oyjt/agent-workbench/pull/31)、[#32](https://github.com/oyjt/agent-workbench/pull/32) / `1f6088161998f8bc8ad945c6fabd2bed6b896d73` |
| F 工具发现 | 22个合成场景、40个真实SDK模拟请求及实际MCP stdio，既有SDK官方发现足够；新增网关 DEFERRED，保留现有配置与边界 | 真实schema大小/估算、审批/拒绝/未知工具；非真实计费/缓存命中 | [F报告](research/runtime-refinement-f.md)，无业务变更及功能 PR |
| G 文件回退 | 真实Diff/审批/版本检查/Ledger/Git 只读保留；缺完整前字节独立存储及跨进程原子CAS，不擅自扩大回退能力 DEFERRED | 既有 file/git/workspace 3文件15/15 | [G报告](research/runtime-refinement-g.md)，无业务变更及功能 PR |
| H 文档收敛 | README快速入口，AGENTS开发约束，DESIGN视觉规范，现行指南/架构/安全各有唯一权威出处，保留历史固定链接与高价值实测 | 本报告最终验证 | 独立文档PR |

各实际实施阶段的合并均按用户在 A 后明确授权的逐阶段验收方式执行（A 原报告中“暂停等待用户审查”为当时真实状态，未回写历史）。精确 CI 记录如下，push/PR 同 head 两组验证后，另验收合并后的 main；24.x 包含完整 E2E 与确定性 Eval。D 因 process.ts 涉及现有严格 Linux 正向工作流，另验收全部严格检查。

| 阶段 | push / PR CI | 合并 main CI |
|---|---|---|
| A | [52763399261](https://github.com/oyjt/agent-workbench/actions/runs/52763399261) / [52763435416](https://github.com/oyjt/agent-workbench/actions/runs/52763435416) | [52765678290](https://github.com/oyjt/agent-workbench/actions/runs/52765678290) success |
| B | [52767314346](https://github.com/oyjt/agent-workbench/actions/runs/52767314346) / [52767343673](https://github.com/oyjt/agent-workbench/actions/runs/52767343673) | [52768427353](https://github.com/oyjt/agent-workbench/actions/runs/52768427353) success |
| C | [52771797741](https://github.com/oyjt/agent-workbench/actions/runs/52771797741) / [52771804923](https://github.com/oyjt/agent-workbench/actions/runs/52771804923) | [52772853467](https://github.com/oyjt/agent-workbench/actions/runs/52772853467) success |
| D | [52777458052](https://github.com/oyjt/agent-workbench/actions/runs/52777458052) / [52777465641](https://github.com/oyjt/agent-workbench/actions/runs/52777465641)，严格 Linux [52777458048](https://github.com/oyjt/agent-workbench/actions/runs/52777458048) / [52777465750](https://github.com/oyjt/agent-workbench/actions/runs/52777465750) | [52778566635](https://github.com/oyjt/agent-workbench/actions/runs/52778566635) / [52778566479](https://github.com/oyjt/agent-workbench/actions/runs/52778566479) success |
| E 原改造 | [52782123186](https://github.com/oyjt/agent-workbench/actions/runs/52782123186) / [52782130712](https://github.com/oyjt/agent-workbench/actions/runs/52782130712) | [52783204666](https://github.com/oyjt/agent-workbench/actions/runs/52783204666) 24.x失败：实际Browser权限fixture错绑context，未忽略 |
| E 补充 | [52786410410](https://github.com/oyjt/agent-workbench/actions/runs/52786410410) / [52786417033](https://github.com/oyjt/agent-workbench/actions/runs/52786417033) 6/6 success | [52795987697](https://github.com/oyjt/agent-workbench/actions/runs/52795987697) 3/3 success，精确SHA/tree 一致 |

E 补充测试按真实目标 browserContextId 设置拒绝，再实际验证 Notification.permission 和 Permissions API 均 denied，原界面/移动/跨会话断言不变；最终真实完整63/63，本期合并后独立CI全绿。GitHub Actions排队时暂停，未放宽门槛或强行合并。D首次本地命令终止文案契约失败已修复，旧光标偶发断言在E进行了受保护的提交时序修复；各阶段报告和原始日志保留真实失败及复测，非只统计成功。

## 仍然不承诺的能力

- 不用付费线上模型推断真实供应商质量、计费或缓存收益；合成 fixture 模拟请求不能代表价格。F 实际有额外模型轮，8个小目录可能不省成本，现有开关和审批不变。
- 预算耗尽、上下文无法证明能安全缩减、未报告用量、未知/未完成工具效果、审批待决：安全暂停/人工核实，不能盲目续接或复试，不声称 exactly-once 外部效果。
- 合作超时不能强制终止任意宿主 JS/恶意进程；现有严格 OS Linux 验收不是所有宿主环境或公网网络隔离、CPU/内存/PID硬配额的证明。Mac/Windows 未扩大隔离能力。
- G 无自动回退、完整文件前字节快照、批量撤销或破坏性Git恢复。E 4规模结果不证明超多页并行流式更新的设备上限。
- 保留现行 Node 最低运行与安全推荐版本的差别，真实 Native SQLite/依赖平台边界见 [版本说明](runtime/node-compatibility.md)。

## 文档清理实际变更

| 范围 | H 前 | H 后（仅原有保留文件） |
|---|---:|---:|
| 全部追踪 Markdown | 67份 / 3586行 / 513360B | 40份 / 2434行 / 327364B |
| docs/ | 61份 / 3091行 / 450919B | 34份 / 2215行 / 303384B |
| README.md | 225行 / 24150B | 74行 / 4031B |
| AGENTS.md | 69行 / 10915B | 27行 / 4803B |
| DESIGN.md | 142行 / 23580B | 59行 / 11350B |

另增本次必要的 F、G、H 三份报告，所以最终 docs 文件数 37（比61减少24，约39.3%）；当前文件字节和行数另以最终审计日志为准，避免本报告统计自身导致循环。25个历史文件仅从当前树移除，早期候选 release、UI审计、阶段验收、早期方案均在 [历史固定证据](README.md#历史固定证据) 提供原文精确 Git blob 链接（不是删除 Git 历史，不重复创建 archive 目录）；2份用户实际指南合并至 [使用指南](guides/usage.md#附件与文档读取) 与 [工作区引用](guides/usage.md#工作区引用与快捷指令)。保留源文件不可替代的实际内容、限额、权限及操作；仍保留原历史版本链接。

现行 README 只写快速启动和产品能力，AGENTS 保留开发/安全不可降级约定，DESIGN 保留 Final V3 真实交互和主题。架构/安全/配置/使用分别作为权威来源。移除重复旧阶段附录和不再准确的现行描述：当前1.1.0开发版、真实 SQLite 50条范围读取及原始历史不变，手动Compact与C真实请求投影分开，D真实超时/临时429规则，E提醒/任务入口，旧 Linux 阶段未验证与后来严格正向证据的差异，不夸大缓存/隔离/安全审计结论。保留 A–E 报告逐字节不变，所有真实 SQLite 性能、Linux 隔离、Web Fetch 安全、官方 SDK 审计等高价值证据；保留实际源码 `tests/browser-mcp.smoke.ts` 依赖的 docs/guides/browser.md，skills 与第三方许可逐字节不变。

审计脚本只读比较精确基线与当前文件，逐个检查相对路径、Markdown heading、固定本项目 Git commit/path，所有27个当前删除项均有固定原文。未宣称已逐一访问所有外部参考链接；最终实际链接审计与完整测试记录随验收证据提供。没有生产源码、依赖、配置、锁文件、测试、技能或协议变化。

## H 最终本地完整验收

| 验收入口 | 真实结果 |
|---|---|
| 冻结安装 | Node22.23.2、pnpm11.25.0；离线缓存缺少供应链元数据，随后标准在线 `pnpm install --frozen-lockfile` 成功（不跳过供应链检查，不改锁） |
| pnpm check | format / TypeScript / Lint / build 全绿；Vitest 46文件224/224 |
| pnpm eval | 9/9确定性合成，无付费模型 |
| pnpm test:e2e | 真实 Chromium/Hono/SQLite 63/63（3.9m），含真正拒绝浏览器权限及跨会话/后台提醒 |
| 用户 CLI | `pnpm chat --session h-smoke --prompt ...` 实际合成 SDK 请求完成、exit0；`pnpm chat --session h-smoke --history` exit0、原用户消息与真实回答持久保留1份 |
| 生产式 Web | `pnpm build` 完成后实际 `pnpm start` 环回健康及 HTML 200，隔离数据库真实 SDK SSE finish，随后 SQLite 权威 Run completed，唯一用户消息；CLI+Web合计实际2次合成本地模型请求。验证后明确终止测试服务（不是启动失败） |
| G 核心既有验证 | 3文件15/15，真实临时文件、工作区和本地 Git 验证 |
| 链接和冻结树 | 检查当前相对文件及 Markdown 锚点、本项目固定 Git 历史目标均不缺失；A–E/skills/第三方许可逐字节不变，只有文档差异 |

启动 smoke 首次以全新 HOME 启动 pnpm 时缺少已经验证的包管理缓存，额外联网获取 registry 元数据超时；改为复用当前云主机 pnpm 缓存后，仍只传隔离的合成 Agent 环境（无真实模型凭据、临时数据目录），供应链验证已通过，实际 CLI/Web 路径全绿。没有取消冻结安装或供应链校验，不掩盖首次环境问题。

最终 H 精确 push/PR 检查和独立 main CI 另随验收交付记录提供，待远端全绿才合并，不创建 Release。

## 最终架构、依赖与实际修改范围

单一 pnpm workspace，保持 CLI/Hono API/SSE 与 Web 共用的 Agent Runtime。Core 使用官方 AI SDK 7.1.20 ToolLoopAgent，公开 SDK Provider/OpenAI/Anthropic/Google/Compatible 接口及 MCP SDK；SQLite 由 Node 原生 `node:sqlite` 提供，schema2 未升级，默认旧库不覆盖。Web 仍 React、Tailwind、Radix/new-york、Streamdown（esbuild 构建）。全部阶段未新建模型网关、事件系统、迁移层、队列引擎或本地回退服务；package.json、pnpm-lock.yaml、工作区包清单与 Node 版本要求未改，依然以现有兼容验证与最新安全补丁建议区分。详见 [架构](architecture.md)、[安全边界](security.md)。

各独立 PR 是实际全部改动文件的权威清单；主要代码（其余为对应的测试与中文文档）：

| 阶段 | PR 涉及文件数量 | 主要实际路径 |
|---|---:|---|
| A | 22 | packages/core/src/agent/{abortable,chat,tool-timing}.ts、extensions/index.ts、storage/{git,index}.ts、tools/effect-guard.ts、packages/protocol/src/run.ts、apps/web/app.tsx 与 lib/run-timeline.ts、SSE/CLI/扩展/Run/Git真实测试 |
| B | 8 | core agent/chat.ts、storage/index.ts、protocol/run.ts、Web run-timeline.ts、真实续接核心与浏览器测试 |
| C | 12 | core agent/{chat,context-snapshot}.ts、storage/index.ts、Web run-timeline.ts、active-tool-archive及history-page相关实测 |
| D | 19 | core agent/{chat,index,recovery,tool-timing}.ts、providers/{index,timeouts}.ts、workspace/process.ts、storage/index.ts、protocol/run.ts、Web app.tsx/run-inspector/run-timeline、真实 recovery 测试 |
| E | 15 + 补充2 | Web app.tsx、session-sidebar.tsx、use-task-pulse.ts、task-reminders.ts、真实通知/Composer/工作区/分片Markdown测试；#32只补测试权限上下文与报告 |
| F/G | 0生产 | 无新增实现；各自只读报告归入 H |
| H | 47 | README/AGENTS/DESIGN 与 docs，移除27个当前路径（固定历史/内容合并）、新增3个必要报告，其余为现有文档修订；不动代码、测试、配置或依赖 |

此前 E 真实前后各12次共24样本（100/1k/5k/10k 原始历史），首条可视中位336.48→316.04 / 313.92→316.28 / 326.02→317.41 / 304.15→319.49ms，50可视条目、1087消息DOM、25初始请求不变；初始API字节分别21135/22552/23983/24851全部不变，锚点≤0.37px。不存在整体加速证据，不引入虚拟列表。真实分片 Markdown、审批、后台任务、跨会话提醒及完整移动/主题交互已在 E/H 的 Chromium 实测，不改渲染器。C 的同环境大结果验证见 C 原报告：实际读取/归档后按权威引用投影，不以牺牲原始检查点换节省；预算和使用量的真实边界保持。
