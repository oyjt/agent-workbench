# 生产级 Agent Workbench 改造

基线：main `74beb1811033471880f8a0da0ba8219cae18ce84`，Node 24.24.0 下 frozen install、42 项回归、lint、typecheck 和构建通过。单独分支 feature/monorepo，不合并 main。

## 架构

三个应用、两个共享包，单一 pnpm 锁文件：

- apps/cli：终端入口，继续调用 Core。
- apps/server：Hono、可信 Session/Run API、官方 UI stream；服务端拥有权限与配置。
- apps/web：React + Tailwind v4 + shadcn/ui，浏览器只依赖 Protocol，不直接引入 Node 或 SQLite。
- packages/core：官方 ToolLoopAgent 组合、Provider/Skills/MCP、上下文压缩、审批及持久化、执行环境。
- packages/protocol：可跨客户端使用的 DTO、语义主题、纯用量类型和汇总。

当前工作区均为 private package，采用显式 exports 和 workspace:*。根命令保持 cwd，因此 .env、AGENT_DATA_DIR、AGENT_WORKSPACE 原有相对路径语义不变。现有 TypeScript 原生入口保留，最低 Node 22.18.0，推荐安全补丁版本。Web 构建产物单独生成，由 Hono 读取，不启动独立服务器。不引入 Nx/Turbo/ORM 或额外消息队列。

## 分阶段执行

1. 仅搬迁模块边界，保持旧任务入口及 Workflow ID。这是短期迁移桥，不是目标架构。
2. 统一 Session/Run、可修改的 Plan、持久化 ToolInvocation 和检查点，隔离旧 Workflow 只读记录并移除演示型生产入口；保留真实故障测试。
3. 真实项目读取与精确更改，权限由路径和动作校验，可靠隔离尚未完成时不启用任意宿主 Shell。
4. 多 Provider 配置和项目规则、会话管理。
5. 独立子 Agent/后台任务、预算和取消、安全恢复。
6. 回归、真实浏览器验收、中文文档及独立 PR。

## 迁移安全

不清空历史、不重置 SQLite、不把 Workflow 的测试入口当产品能力。已批准工具以实际冻结 ID 和输入绑定；结果不确定时不自动重放。原有数据库留存，未完成旧 Workflow 在旧版本可处理，完成迁移后只读查看（不伪造完成）。实际生产部署不默认使用 Local World。产品不开放公网，远程授权需独立设计。


## Phase 2：统一运行语义

`ToolLoopAgent` 为唯一模型工具循环。SDK 模型调用 callback 记账与记录工具指纹；step-end 回调保存官方累计 response messages，完整历史只在完成时提交。模型调用或工具执行中断时，优先从已有检查点继续；若已提交副作用却没有可信的对应工具结果或已审批调用，停止并进入 reconcile（拒绝以新 toolCallId 重演）。外部操作的 exactly-once 不作保证。

SQLite 使用增量表 run_events / run_plans 与旧 chat_runs/approvals/effects。Plan 由当前 run 的 update_plan 工具维护，不创建第二个调度器。事件只记录执行 ID、指纹、状态和计划，不额外记录 Provider 原始请求或密钥。原有 tasks / task_approvals / task_artifacts 不删除；只读查询不启动旧 World。旧未完成任务须在旧代码与备份目录安全核实，禁止自动迁移或执行。

移除直接 Workflow/World 依赖与独立运行入口（旧 just-bash 官方适配器暂仍间接带入 Harness/Workflow，不启动后者）和专用演示工具 record_result、旧任务 UI/CLI；测试中已淘汰的 Workflow/Harness PoC 由新的实际子进程中断、计划持久化及真实工具链验证替代。历史审计仍保留在 Git 历史中。


## Phase 3：真实工作区

虚拟快照、just-bash 和求和演示工具移除。默认 off；用户显式设置真实根目录和 read-only/edit，安全文件工具不跟随链接，不读取硬链接、二进制、超限及已识别敏感文本；真实修改要求预期 SHA256、原文唯一匹配及人工审批。Git 仅状态和指定文件 diff，无 commit/push 自动化。固定 argv 命令不接收模型参数，且必须用户显式信任和批准，终止受限进程组；不宣称 OS 级隔离。旧作用域不兼容时 session 只读，原始历史和未完成记录保留，不隐式重放。真实临时 Git 项目测试覆盖读取、修改、运行 node:test 和 diff，并以真实网络 mock 和 Chromium 验证前后端审批。


## Phase 4：配置、模型与项目规则

多 Provider 使用明确的 models.json 目录、服务端环境变量凭据引用、会话固定 profile 与 scope；不将凭据写入前端、数据库或会话。Web/CLI 选择新会话模型，已有会话可读但不会改模型/权限；配置缺失的 Profile 显示不可用。官方 Google 4.0.149 与当前 AI SDK 7.1.20 的 provider-utils 5.0.99 一致，直接使用官方 Google 和 OpenAI Responses 适配器，以本地 HTTP 验证真实协议，不消耗额度。

用户显式全局准则与工作区 AGENTS.md 作为低信任项目上下文动态增量，根规则每轮重新读取，局部规则由 read_project_rules 按真实文件目录发现。规则文本不能授予权限，Plan/Research 仍不暴露写入或命令。当前不自动请求模型候选、付费测试或跨 provider 重试未知效果。

## Phase 5：独立子 Agent 与后台任务

delegate 调用沿用 ToolLoopAgent、相同模型和持久化 Run；人工批准前不调用模型，每轮最多累计两个并行只读子任务，各自最多四步与 60 秒。只继承明确任务及允许自动执行的只读工具，子会话与父历史分离、禁止递归和外部写操作。父运行持久化子会话关联；子任务失败或中断返回实际状态，不尝试自动继续未知操作。可通过 AGENT_SUBAGENTS=off 禁用。

后台命令复用真实用户配置的固定 argv，start_job 默认强制审批；命令进程独立于父模型请求，任务状态与有限输出写入 SQLite，Web/CLI 可查看和取消。每会话最多两个，整个数据库最多四个运行任务。CLI 退出、服务关闭会终止所属进程；异常崩溃后 PID 不存在则标记 interrupted，绝不自动重启，也不声称宿主外部副作用已撤销或已确认停止。进程存活期间支持实时查询，不是分布式队列。

## Phase 6：工程质量与本地生产边界

默认每次运行尝试八步、180 秒，每次模型输出 4096 Token，每个 Run 累计已知 Token 预算 200000，均可通过本地配置收紧或在明确范围内调整。子 Agent 上限进一步限制四步和 60 秒，继承模型输出与用量预算；子 Run 用量独立统计。用量只能按供应商实际报告执行，不能保证严格费用上限。服务器限制四个并发父 Run，同 Session 单一所有者；缓存环境最多 32 个，空闲且无后台命令的环境可释放。正常关闭先停止新任务，等待启动准备，取消运行与后台命令，再关闭数据库。

HTTP 默认仅监听 127.0.0.1，拒绝不符 Host/Origin 和跨站浏览器请求，API JSON 请求体限制 128 KiB，响应 no-store，错误返回短错误码与 request ID。日志只含请求 ID、方法与状态，不写入请求体、凭据、模型原始错误及 URL；真实工作区与模型 Profile 指纹隔离可执行历史。真实崩溃测试启动一个独立命令，命令在父进程退出后继续完成；数据库仍标记不确定且不重放，证明不能把恢复当作 exactly-once。没有经过验证的远程认证、租户隔离、OS 级 Sandbox 或后台进程跨主机调度，不对公网开放。

Phase 7 暂不新增通用 Workflow DAG、定时执行或多租户调度。当前目标是生产化本地通用 Agent，而非重新实现 AI SDK 或 mini-workflow；只有出现具体跨进程、长期编排场景并实测收益后，才另行评估 Workflow。
