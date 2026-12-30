# v1.1 P0-C · Git 集成与可核实的变更审查

## 实施基线与最小改造

本阶段在 v1.1 P0-A/B 上增量实现。已有 `Workspace.gitStatus/gitDiff`、原生文件审批 Diff、SQLite effect 账本和 Web 文件面板继续保留，不新建 Agent Loop、第二套审批或 Git 写入工具。新增 `packages/core/src/workspace/git.ts`、`packages/core/src/storage/git.ts`、浏览器协议 `packages/protocol/src/git.ts`。

- **真实只读 Git**：固定 Git 命令读取 porcelain v2、HEAD、index、分支及最近 20 个本地提交哈希和时间。支持文件新增、删除、修改、重命名、暂存区与未跟踪状态；Git 日志不暴露任意提交元数据正文。 `git_diff` 默认 HEAD→工作文件，`cached: true` 为 HEAD→index；面板另区分 index→工作文件。 `git_show` 仅接受最近本地日志的完整哈希和可选许可文本路径。对已经存在的历史 Git blob 和实际工作文件进行受限逐行 Unified Diff，而非执行外部 diff、textconv 或 clean 驱动。真实文件字节与 Git 规范化格式（如 CRLF）可能存在差异。
- **固定边界**：不接收任意 Git argv、任意 revision 表达式、Shell 或 Git 写入命令。仅普通仓库根目录和真实 .git 目录；明确指定 git-dir/work-tree，不发现父仓库。禁用 pager、optional locks、fsmonitor、hooks、替换对象、submodule 递归和 lazy fetch（子模块内部状态不纳入本轮审查）；正向允许常见惰性 Git 配置，未知配置、外部 include、filter/driver、外部 Git 元数据、partial clone、worktree/gitfile 等拒绝。Git 对象/引用/信息元数据目录扫描受 12,000 项及时间限制，拒绝符号链接、硬链接及非普通文件。Git 范围仍是受信任本地项目，不是针对恶意宿主进程的 OS Sandbox；启动前及读取后核对限定配置，无法证明无宿主并发更改。
- **路径权限**：有任意 ask/deny 路径规则时，禁止整体扫描（避免 Git 内部扫描受限工作文件）；显式单路径按同一 Workspace 策略、字面路径和普通文本限制。归档、只读会话仅读取已经记录的快照，不允许 live 工作目录审查。隐藏/敏感路径、链接、非普通/二进制、超限及疑似敏感正文不展示内容；Git 本身可能为状态内部检查已跟踪的隐藏文件，但其原始输出不返回浏览器/模型。敏感检测仅为启发式，不承诺识别所有机密。
- **有界数据**：最多采集 40 项状态，单个读取与原工具同样 ≤64 KiB、Diff ≤32 KiB，整个快照 Diff 预算 192 KiB。同一调用对 Git 子进程输出实行既有有限输出。超限、冲突、隐藏路径省略、读取期间变化会标为部分或不可用，不声明空工作区。真实未跟踪文件（不折叠目录）、暂存和工作树各自状态、原路径均保留。二进制及冲突仅显示可核实元数据，不生成假 Diff。

## Run 基线、证据与归因

在真实 Agent Run 第一次尝试开始、扩展 run:start 前，记录 Git 基线；在当前 Runtime Refinement A 中，尝试结束事务前仍持有同一次所有权时有界捕获审查结果，run:end 仅终态后的可选通知。初始基线只写一次，批准/恢复不覆盖；如果旧 Run 或崩溃未写入首次基线，则明确不可用，不根据后来工作区反推。当前 Run 状态、快照时刻、后台命令仍未完成或待核实单独展示。只有既有原生 `create_file/replace_text` 的真实 `file_changes.applied` 且 effect 完成、输入和文件指纹匹配，并由 tool.completed 事件排序的证据才用于证明 Agent 原生修改。Git 不推测未登记的工具作者：

- **任务前已有**：基线脏文件且安全正文、暂存及工作树状态一致，无已记录原生变更。
- **原生 Agent 证据**：基线无该脏文件，原生链 beforeSha→afterSha 连通且最终真实正文一致、HEAD 不变，暂存状态无覆盖，证明可观察的原生贡献；不证明其排他作者。
- **混合或结果不完整**：基线已有变化与原生操作叠加、原生链不连续、实际文件再次被其他进程修改、基线/终态不完整或暂存状态改变。
- **任务期间变化 · 来源未核实**：实际工作区发生变化但没有可靠原生证据，可能来自用户、已授权命令、MCP 或其他进程，不能推断绝对作者。

中途其他进程修改后又还原、非文件副作用及历史命令执行并非 Git 能证明的范围。已有原生文件 Diff 继续展示拟议、批准、实际应用及待核实状态，不与 Git 变化混为一谈。SQLite `run_git_reviews` 按 Run 保存不可覆盖基线和最近观测结果，级联删除；无历史重建、迁移、备份、工作树写入或自动清理。

## API 与 UI

已有 Files 面板增量展示 Changed Files、暂存/工作区差异、原路径与归因；当前工作目录实时刷新与持久化 Run 审查明确分开。HTTP GET 按当前会话及冻结配置验证，历史查询按 Session/Run 隔离：

- `GET /api/sessions/:id/git/review?run=<optional>`：真实持久化审查，最近 20 个 Run 供切换。
- `GET /api/sessions/:id/workspace/git`：显式读取当前 Git 快照，需当前 Git 与正文直接读取权限、工作区配置未变。不启动 MCP/Agent 或命令测试。

## 真实专项测试

`tests/git-integration.test.ts` 使用独立临时真实 Git 仓库、真实 SDK fixture 与 SQLite：暂存/工作区差异、删除/重命名/未跟踪、准确字面路径、日志/分支/历史、空仓库、拒绝隐藏或敏感正文、恶意 helper/包含配置/链接、路径限制，以及索引/HEAD/工作文件读取前后不变。实际人工审批原生修改，恢复前后基线相同，用户并发修改归因为混合、无证据的新文件不归因，数据库重开后审查一致；旧尝试缺少基线拒绝补造。现有工作区、文件审批及 C 新增专项测试实际通过（C 新增 6/6，原有工作区及原生文件变更 7/7）。真实 Chromium C 端到端 1/1 通过：实际临时 Git 工作区、原生写入审批、真实 Git 暂存/未跟踪状态、已证实原生贡献、Unified Diff、重载历史与显式实时刷新；截图 v11-c-git-review.png。

参考官方 Git 文档：[git-status](https://git-scm.com/docs/git-status)、[gitattributes](https://git-scm.com/docs/gitattributes)、[git](https://git-scm.com/docs/git)、[git-cat-file](https://git-scm.com/docs/git-cat-file)。本阶段未执行付费模型调用。Node.js 22.23.2 全量 pnpm check（格式、TypeScript、Lint、Vitest 44 文件 159/159、前后端生产构建）均通过。

最终 Node22.23.2 `pnpm check` 通过：格式、类型、Lint（零警告/错误）、44 文件 / 159 测试、生产构建；C 新增真实 Git 专项 6/6，另 7 个既有相关回归通过。临时工作区测试在验收后恢复原配置并切回默认有效新会话；实际 Chromium Git+历史分页连续 2/2（8.5 秒）。
