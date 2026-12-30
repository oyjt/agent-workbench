# Runtime Refinement 阶段 A：统一真实运行结束与事件一致性

基于最新 main `e604eeb2c819bba1240d7e57746ee6279ab36fff`（阶段0同版本，已合并 #26，无其他开放 PR）。用户已单独确认阶段 A；本阶段不启动 B–H，不修改 Agent Loop、SDK 私有 API、模型配置/Provider、审批策略、效应账本语义、SQLite schema2 或数据格式，不引入依赖、不使用真实模型 API。参考 Pisper release `fb970e31b97ee463802e5ef9e7dc5bfc47fcfadc` 的 [结束 barrier](https://github.com/ling-kong-ran/pisper/blob/fb970e31b97ee463802e5ef9e7dc5bfc47fcfadc/runtime/runtime/settle-barrier.mjs)、[事件归一化](https://github.com/ling-kong-ran/pisper/blob/fb970e31b97ee463802e5ef9e7dc5bfc47fcfadc/runtime/runtime/agent-event-bridge.mjs) 与 [流式投影](https://github.com/ling-kong-ran/pisper/blob/fb970e31b97ee463802e5ef9e7dc5bfc47fcfadc/runtime/runtime/stream-projection.mjs) 的设计思路；不移植 Pi、额外事件总线、吞错的无界 promise barrier 或伪造运行中的工具完成。

## 1. 确认的根因和实证

- `streamChat` 原在消息 finish 后持久 `completed`/session idle，却在 `finally` 无限等待可信扩展 `run:end`，并在之后才进行 Git 最新审查。阶段0实际本地 HTTP SSE、真实 SQLite、单个正常模型调用、1000ms Run 截止时间的 gated hook 实验显示进入 hook 后及再等1200ms 时均 `idle/completed` 但 `settled=false`。无法将真实运行所有权、消息终态和传输关闭统一理解。
- 本轮使用同一个 fixture（非付费）复测：进入 gated end 后和超出原截止时间时均 `settled=true`、`idle/completed`、一次 finish、一次模型调用；故意不释放 gate 的异步通知不会阻塞 Run，超时日志如实提示通知失败，晚释放不改变运行结果。扩展信任边界仍是任意宿主 JS。
- 真实一次性 CLI 额外探针：在 `run:start` 可信扩展只返回未解决的异步 Promise、1000ms Run 截止、无其他活动句柄的情况下，Node 原 `AbortSignal.timeout` 使用 unref 定时器，CLI 实际 657ms 直接退出码0，SQLite 仍 running，模型请求0次。改成原累计截止的可清理引用计时器后，同探针 1497ms 退出码1，SQLite persisted paused，模型请求0次，核心回归核对 budget-time；这不是提高 timeout 或增加预算。
- 真实 Chromium + Hono 本地测试增加了三项实证。① 观察标签页先获得真正 completed，随后早先捕获的 running HTTP 响应到达，原 UI 再变成停止按钮；② 切换 B 会话的响应迟到至 A 开始实际流式 Run 后，原选择可能窜到 B；③ 已被真实 Hono 接受并完成的 SSE 响应仅在传输处丢弃 finish/DONE（正常 EOF，无伪造帧），原 UI 仍自动发送待发补充。三个定向回归修复后通过；第三项仅暂停自动发送，不能把缺失传输帧的已完成服务端 Run 虚报为失败。

## 2. 最小实现与既有能力复用

| 位置 | 实际改变及约束 |
|---|---|
| `packages/core/src/agent/chat.ts` | 既有 SDK responseMessages 与正常 stop 后保留任务计划、交付证据、一次安全补救、输出续接及预算流程。完整消息链及本地执行确认，新增既有 Run activity `settling`；有权限时先保存 Git 审查，通过原累计截止的可清理真实计时器保证一次性 CLI 不提前退出，完成前复核累计时钟，再完成 SQLite 事务，之后一次通知 SDK finish。等待审批时审批记录和其消息仍同一事务；取消不能保存孤立的审批消息。非正常结束仍实际暂停/需核实。没有额外模型请求或工具执行。 |
| `packages/core/src/agent/abortable.ts`、`extensions/index.ts` | 仅有界等待/协作取消小函数。start/step 等待受原累计运行期限，end 变为实际终态后的可选通知，协作截止1s，不等待、不构成验收证据，异常仅固定安全日志，不记录原始错误或凭据。无法中断任意不合作的同步 JS 或保证宿主副作用停止；只有明确受信任本地扩展才可注册，禁止将 end 当必要交付。 |
| `packages/core/src/storage/git.ts` | 真正的只读 capture 受原 active signal 与独立最多12s等待约束。异常/超时 `unavailable`，不会假装审查成功；当前 attempt/owner/status CAS 确保迟到捕获不回写新尝试/已终态。首次基线不覆盖；保留真实归因及后台 Job 观测。对普通对话及无授权 Git 不新增调用。 |
| `packages/core/src/storage/index.ts` | 原 complete/waiting/pause 事务核实当前 attempt 与所有者；成功禁止未决审批、在途当前工具/模型调用、执行中/不明 effect 或缺失结果。旧已中断只读工具并不阻塞新尝试；迟到的旧工具时间线、SDK checkpoint、活动、模型/交付回调不得覆写本次 attempt。保留 raw history、检查点、索引、批准与效应账本。Git 状态随原终态事务，未引入新 schema/迁移；读取审查快照若过程崩溃，Run 仍未完成并按原规则恢复。 |
| `packages/core/src/agent/tool-timing.ts`、`tools/effect-guard.ts` | 在尝试执行前明确检查原 abort 与时间线所有权，保护取消/迟到回调；不改变原工具审批、效果及权限分类。 |
| `packages/protocol/src/run.ts`、`apps/web/lib/run-timeline.ts` | 只扩已有实际活动阶段枚举 `settling`，中文「正在核实并保存运行结果」，不是新 Run 状态或事件体系。 |
| `apps/web/app.tsx` | 原会话选择代次及单调接受快照序号，屏蔽旧响应及不属于当前会话的审批/控制回调；已被服务端批准的事实不撤销，切换后不自动恢复错误会话。继续用官方 `readUIMessageStream`/`UIMessageChunk`，仅观察实际 finish；正常 EOF 但没有 finish 的传输也要同步权威 GET，并拒绝自动领取队列。无重发 POST、不新增重连协议；刷新恢复既有持久化历史，不虚构未落库增量。保留服务端同 Run CAS 与显式用户停止。 |

## 3. 验收与限制

- 新增必要核心回归而不是重写既有测试：`tests/extensions.test.ts` gated end、start/step 取消及真实 CLI 无活跃句柄的超时回归；`tests/git-integration.test.ts` 真实 Git 最终捕获先于终态、停止时 unavailable，恢复后实际快照不被旧捕获覆盖；`tests/run.test.ts` 在途工具与旧 attempt 迟到事件；`tests/e2e/sse-session-races.spec.ts` 三项实际 HTTP/Chromium 竞态。此前单独精准测试18/18，续接/资源/恢复相关原测试45/45，新旧 Web 队列和竞态7/7。
- SDK finish 是传输消息，不是任务验收；权威 Run 完成仍应由 SQLite 确认。对于原有已明确授权、独立 detached Job，Run 可以结束，但不能将未完成 Job 说成完成；安全待发队列仍拒绝未结束或不确定任务。普通 chat 不强制任务交付、不调用额外模型。
- 未实测付费供应商、生产网络重连或所有网络中间层；本轮是本地合成 HTTP/真实浏览器、SQLite、Git、真实 CLI 子进程及官方 SDK Mock；正常入口烟测也实际使用 `pnpm chat --prompt`、持久 `--history` 和生产 Hono `/health`/HTML/SSE。`run:end` 超时不能强制终止非协作扩展，JS 同步阻塞仍可阻塞进程；Git 捕获不等于工作区的原子冻结或证明外部作者。已提交的外部副作用不会自动重放或撤销。对晚到快照采取客户端请求/选择所有权保护，不承诺任意物理网络的无损实时帧 replay。真实恢复以持久状态为准，缺失传输终帧不自动发出下一输入。
- 不新增原始 Provider 结束原因诊断、自动续接次数/计费策略、大结果存档、Provider 分类/静默超时、任务中心重设计、工具网关或文件回退。阶段 A 合并须用户明确确认；下一阶段 B 先再次审查现状，只考虑尚缺的安全结束原因诊断，不重复 cap2 续接。

最终环境、完整检查和实际远端 CI 见下方；只有完成的证据可作为验收。

### 最终本地验收（冻结源码）

| 项目 | 实际结果 |
|---|---|
| Node / pnpm / SQLite | 22.23.2 / 11.25.0 / 3.51.3；`pnpm install --frozen-lockfile` 成功，依赖、锁文件不变 |
| `pnpm check` | 格式、TypeScript（含 Web）、oxlint、Vitest **45 个文件 / 198 项通过**、前后端构建均成功（阶段0为191项，仅新增7项独特核心回归） |
| `pnpm eval` | **9/9** 官方 SDK Mock/合成本地 HTTP Eval，通过；未调用付费模型 |
| `pnpm test:e2e` | 真实 Chromium 158 / Hono / SQLite，**62/62**（3.5 分钟）；阶段0为59项，仅增加三个实际竞态回归；已有审批、取消、恢复、队列 CAS、自动续接、移动、明暗、Git、安全交付保持通过 |
| `pnpm chat` / 生产入口 | 本地 fixture 两次实际模型请求，CLI exit0、持久 `--history` exit0、生产 `/health` 成功、HTML/SSE 200、唯一用户条目及 Run completed；不接触公网供应商 |
| 真 CLI 截止时间 | 红：657ms exit0/DB running/0请求；绿：1497ms exit1/DB paused/0请求；真实子进程回归追加并通过 |
| 真实 gated `run:end` | gate 仍打开、原 Run deadline 后保持 settled=true，DB completed，1次 SDK finish，1次模型调用；不会反转终态 |
| 严格 OS 隔离 | 常规测试保留 fail-closed；严格正向 Linux 工作流与 workspace 执行器未改动，本期未重新声明正向能力 |

阶段明确判定：运行事件（复用）、完整工具/审批/交付守卫（复用并补最终栅栏）、有界收尾与 CLI 截止（已修复）、跨会话与缺结束帧的安全同步（已修复）；付费真实模型、任意不协作扩展的强制终止、跨页重新订阅完整原始 token 流（未承诺/未验证），不建立第二事件系统。最终远端 CI 以本独立 PR 对应精确 head 的实际检查为准，结果及截图随交付证据提供。不合并、不发布，在阶段 A 停止等待用户审查。
