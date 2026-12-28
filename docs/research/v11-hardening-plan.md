# v1.1 后续可靠性与安全加固计划

## 0. 本次范围与基线

本轮不是新版本功能扩张。基于已经合并的 PR #16，`main` 为 `018d6da5e9d1a3206ad4d74340b857f000a5bac9`，文件树 `8a7260121d62aa87acac9a4cca669af92cac32cd`；检查时无开放 PR。独立分支 `feature/v11-hardening`，不直接修改 main、不发 Release。先按真实基线、Linux 隔离、SQLite 写侧、依赖及公网 HTML 安全、最终回归顺序实施，每阶段独立记录、测试、提交。既有 v1.1 P0 [验收报告](v11-acceptance.md)及 A–F 约束继续有效。

环境：Node.js 22.23.2、pnpm 11.25.0、SQLite 3.51.3，Chromium 158；不引入付费模型、不读取用户真实历史或凭据、不迁移已有 SQLite 格式 2。原 Agent Runtime、ToolLoopAgent、Protocol、审批、Effect Guard、工作区权限与 Final UI 不变。

实际重新验证：冻结安装、`pnpm check`（格式、类型、Lint、47 文件172/172及构建）通过。完整真实 Chromium 首次 59/60，原 Composer @ 选择后即时 DOM 光标断言偶发在 requestAnimationFrame 恢复光标之前读取（期待3、实际6）；same tree 独立连续三次该文件共15/15（含光标3/3）。保留首次失败记录，在最终验收精确等待真实光标校验（不放松目标值）。

## 1. Linux 生产隔离验证

- 源码：`packages/core/src/workspace/isolation.ts`、`isolation-probe.ts`、`process.ts`、`tests/os-isolation.test.ts`、`.github/workflows/ci.yml`。
- 现有实际环境失败：云宿主 Bubblewrap 0.12.0 非 root 所有，且 NETLINK_ROUTE 权限限制；前次 CI runner 低于最小 0.12.0，启动失败、fail-closed 通过。
- 重新验证现有正常 Linux host/runner 的实际版本、所有权及 namespace，优先可信预装具备条件的平台。不可降低 0.12+、非 setuid、root 所有、实际自检要求，不改变宿主权限/AppArmor，不用 privileged 容器，不安装未经审查的二进制，不回退宿主。
- 在官方一次性 GitHub-hosted runner 评估由官方签名发布资料与固定 SHA256 校验的上游 0.12.0 源码正常构建、固定安装 root 同所有权，仅该临时 runner；不得修改内核、AppArmor 或 userns 安全策略。另提供必须获得真正正向证据才通过的验收入口，避免负向通过冒充正向。
- 仅安全可用时执行真实内部文件、外部拒绝、合成网络/env、子进程清理、资源边界。实际未能启动时保留清晰 failed/not_tested/unsupported 矩阵与证据，不把拒绝执行等同正向隔离。Mac/Windows 不扩展生产架构。

## 2. SQLite 写侧

- 源码：`packages/core/src/storage/index.ts`、`history-index.ts`、`history-projection.ts`、`history-event-refresh.ts`；现有真实基准 `benchmarks/history-*-benchmark.ts`。
- 10k 既有实测 start742.28ms、checkpoint434.02ms、complete533.07ms，数据库70.18MB；事件型局部更新已优化，不能重复改动。精确核实权威消息前缀和来源/推理/附件/工具配对后才允许尾部更新；以现有 committed 视图为基础，核对权威消息前缀并使用 SQL 拷贝旧索引，只有原始前缀严格相等、活动投影前缀哈希未变、来源/审批关联边界可证明时才写尾部；完成时事务内安全提升尾部记录。任何不确定边界仍在写事务严格完整投影，禁止 GET 隐式全量回退或删除历史。
- 保持 schema2 及现有已完成数据库可直接打开。保留原 ModelMessage、运行检查点、分支、审批、副作用账本、用户问题身份、稳定游标、搜索、来源及附件关联，失败事务完整回滚；对恢复后、竞争写入、非追加/前缀变化、重复文本和工具结果跨边界执行负向测试。
- 使用 exact main 基线与最终树相同 Node/SQLite/Chromium，100/1k/5k/10k 各3次真实 SQLite/Hono/浏览器读链及写侧测量，报告耗时、实际 JS 行与原始 JSON 读取、CPU/RSS、磁盘和真实 UI锚点。读取、写入和空间风险分别报告，不能安全改善则保持原实现。

## 3. 依赖与公网 HTML

- 实际 `pnpm audit --prod --json` exit1，472 prod/18 optional；6 个既有告警集中于 `linkedom@0.18.15 > htmlparser2@10.1.0 > domutils@3.2.2`，2 high、4 moderate，官方公告修复版本 domutils 4.1.0+。直接可达的公网 HTML 同步解析另有实际阻塞风险：真无害合成 HTML 嵌套层级20/300/900的独立子进程实测18/316/4631ms。不能将未调用具体漏洞 API 等同于没有可达复杂度风险。
- 先核实兼容的最小定向升级与完整依赖审计；不盲目跨 major 强行 override 不兼容的 domhandler/domutils，不改 AI SDK 7。验证 linkedom 的正常正文/链接语义及安全过滤；不影响前端原生 HTML/SVG 安全预览、文档 Worker、SSRF/DNS/跳转/体积约束等既有机制。
- 若实际验证适合，将已可达同步 HTML 解析放入 Node 原生可终止资源受限 Worker，限内存/时间，AbortSignal 真正停止 Worker，不能用 Promise.race 假装中断同步解析。纯文本不受影响，测试正常和复杂输入、取消/超时、后续可用性及并发响应；不攻击真实外部服务。

## 4. 最终验收

逐阶段真实 lint/typecheck/Vitest/build 与相关真实 Chromium；最终 `pnpm install --frozen-lockfile`、`pnpm check`、`pnpm test:e2e`、`pnpm eval`（确定性 fixture）、真实 CLI/生产启动与重启、最终兼容 GitHub Actions。汇总中文 README/DESIGN、安全/性能报告和真实截图日志，明确无付费模型、无新功能、所有未测试项与取舍；独立 PR，仅待用户验收。
