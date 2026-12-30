# Runtime Refinement D：供应商超时、错误分类及安全恢复

基线 main `bc81cff04b0ca4f60d81aa835044efaecbfec35c`，阶段 C 已合并且独立 main CI 3/3。阶段0本地真实 HTTP/SSE 证明无响应头、只有 heartbeat、非空正文后长静默均由唯一 Run 总期限兜底，原先统一被误标为 tool_timeout；明确硬配额429与临时限流429均可能进入原有限重试。本阶段不增加依赖、运行引擎、队列、收费调用或数据库格式。

## 官方 SDK 与最小改造

锁定 AI SDK 7.1.20，使用官方 [ToolLoopAgent](https://ai-sdk.dev/docs/reference/ai-sdk-core/tool-loop-agent)、[settings](https://ai-sdk.dev/docs/ai-sdk-core/settings) 的公开 firstChunkMs/chunkMs/toolMs、onAbort 以及各 Provider 的公开 fetch 接口，保留唯一的原 Run 持久累计时钟、预算和安全收尾；原 CLI/子任务外围的原生 deadline 保持，实际原生 TimeoutError 识别为期限而非手动取消。真实锁定 SDK 的首个有效输出计时在 doStream 返回后开始，故不能单凭首 chunk 超时声称连接已受限；其固定 TimeoutError 与用户取消、原累计 deadline 分开观察。无需 SDK 私有 hook 或自建 SSE 解析。

| 默认边界 | 实际语义 |
|---|---|
| 响应头 30s | fetch 尚未返回响应头；DNS/TCP/TLS/等待服务端无法可靠再拆分，不声称精确网络层 |
| 首个有效输出 60s | SDK 真实非空正文、推理、工具等有效输出；heartbeat/空 metadata 不延期 |
| 流式有效进展 60s | 已收到有效输出后长静默；有实质进展重置；非完整响应不冒充成功 |
| 本地工具 60s | SDK 对执行工具的单独 AbortSignal；不误判为 Provider 静默 |
| 原累计 Run | 保持原配置、用户取消与累计预算优先；不因重试、续接或工具重置 |

响应头包装仅等待/清理计时器，不读取/缓存正文、不改请求参数、权限与配置 Base URL；保留原请求的取消信号。已收到 HTTP 错误响应头但错误体挂起，由原累计 Run deadline 兜底，不能冒充已验证 DNS/连接超时。工具超时/停止只约束合作执行和调用方的等待；不声称可强制终止任意不合作宿主 JS。原 effect ledger 和 Run owner 仍权威，不确定即人工核实，不能重放。

错误仅根据实际 SDK 固定类型、可核实 HTTP 状态/结构化已知码与本地计时器分类。未知不得推测；不在 Run 事件、错误提示或 UI 暴露供应商原始响应正文、URL、请求头、凭据或任意错误文本。硬配额429、402、身份认证/授权、上下文超限、无效请求、服务异常、连接/流中断、工具超时分别展示；只有旧安全条件且明确临时429拒绝可有限重试一次（尚未返回流，无既有副作用/审批/子任务/原生外部工具与预算许可）；硬配额不自动重试；含未知配额码且无实际短 Retry-After 或已知临时限流码的裸429亦不自动重试。拒绝请求保留真实调用与未知用量，不虚构0Token，不自动切模型。

使用既有运行暂停状态、RecoveryRecord 和 RunInspector、底部通知，无新增状态机。刷新再读权威 SQLite 原因；通过固定枚举呈现，真正的 reconcile 与预算仍优先，终态守卫、续接 cap2、审批、归档不变。


## 真实验证（聚焦）

- 实际官方 Compatible Provider 的 loopback HTTP：没有响应头、仅 heartbeat、正文后长静默、EOF 缺少结束事件、已开流的真实 socket drop，均恰1次供应商请求并正确暂停；真实连接拒绝与 socket drop 分开。断流缺少可识别类型时仍保守暂停，未承诺可区分所有供应商的内部网络原因。
- 实际临时429可恰一次有限重试，重复429不再重试；长/无效 Retry-After、毫秒头冲突、裸429、明确 quota429/402、401/403、400、明确上下文码、503均只走许可范围；已报告的请求数和未知用量保留。不保存 fixture 供应商原错误文本。
- 实际有持续有效输出的正常长流能完成；真实整体 deadline 与用户取消独立；现有 CLI 一次性挂起 start hook 仍按累计期限暂停。已批准工具实际250ms而模型 idle100ms，正常完成；真实不合作合成工具在70ms超时后返回/产生迟到效果，原账本保持 unknown/reconcile，不能自动重放或伪造成功。原真正子进程退出、审批、项目命令超时和工具参数安全继续受测。
- 当前核心4文件75/75实际通过（其中 recovery.test.ts 28项）；无新独立测试框架。实际 Chromium 既有恢复用例扩展：真实本地 HTTP 普通限流与硬配额429、Retry-After=0、1次 model.started、0次 retry claim、model.rejected quota，刷新后服务端权威原因及固定中文提示保留，原始供应商 marker不出事件或UI。1440×900真实截图（合成数据）。

未验证所有真实供应商的错误码、真实计费、DNS/TCP分别耗时与所有网络中间件；不把合成 HTTP 行为宣称为线上成功。不支持强制中止任意不合作 JS 或已发生外部操作。既有原始历史、权限和人工核实边界没有降级。

全量回归的第一轮发现2个真实既有中文错误契约退化（取消后的本地命令错误不再含“需核实”）。修正为固定中文提示和独立的 ProjectCommandTimeout/ProjectCommandCancelled 类型，既不泄露上游 raw signal reason，也不放松真实效果不明的核实要求。修正后受影响4文件43/43（含真实 CLI、项目命令、工作区和恢复）通过，再重新进行完整验收。

修正后的首次完整浏览器回归61/62；既有未修改的 @ 文件引用光标断言偶发期望3实际6，D 新版 recovery 实测通过。保留原断言与业务源码：D 同文件完整5轮25/25（光标5/5），独立 C 精确已验收基线同浏览器、同实际 fixture、同断言15/15，未能复现基线失败，不能凭此宣称确定根因或已修复。再次全量浏览器回归，真实结果见最终表。未放宽测试或关闭安全验证。

## 最终实际验收

| 本地完整验收 | 结果 |
|---|---|
| Node / pnpm / 冻结安装 | 22.23.2 / 11.25.0，冻结安装通过；依赖、锁文件、schema2不变 |
| pnpm check | format/typecheck/lint/test/build 全绿；46文件223项 |
| pnpm eval | 9/9 本地确定性合成 |
| pnpm test:e2e | 最终完整重新执行62/62，真实 Chromium/Hono/SQLite，含新增硬配额路径，光标断言不变 |
| 截图 | 1440×900 实际临时限流与硬配额安全恢复、刷新/UI状态与事件一致 |

远端精确 push/PR CI 与独立 main CI 验证链接随最终交付证据提供。
