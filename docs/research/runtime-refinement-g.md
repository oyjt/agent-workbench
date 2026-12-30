# G：文件回退能力的安全评估（DEFERRED）

精确审查基线 main `1f6088161998f8bc8ad945c6fabd2bed6b896d73`（tree `688c3908050aff08d2e046a6aa74982f12d11165`）。本阶段只核验已有行为和限制，不引入文件回退、写入历史或任何破坏性 Git 操作。G 的功能扩展须另行确认具体设计，不能把“继续各阶段”解释为执行回退授权。

## 已有真实保障，而非回退

- [workspace/index.ts](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/packages/core/src/workspace/index.ts#L345-L420) 原文件读取要求 expectedSha、原文本精确唯一匹配、编辑模式；创建禁止覆盖，检查目标路径；拟议记录拒绝可识别凭据。替换写临时普通文件、同步、再次核对路径和哈希后 rename。安全范围是受信任本地目录，外部不合作写进程可在检查与 rename 之间竞争，不是跨进程原子内容 CAS。
- [workspace/file-changes.ts](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/packages/core/src/workspace/file-changes.ts) 私有原生文件写入标识，不从远端工具名称伪造本机文件变更；有界文本 diff 可能因差异大小/算法预算省略，不能作为完整不可变字节快照。
- [storage/index.ts](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/packages/core/src/storage/index.ts#L2566-L2750) 完整审批、当前输入和拟议版本匹配才允许；失效标记持久化，被判 stale 的旧批准不能因磁盘恢复到原哈希而重新执行。执行前 Claim/未知效果阻断、效果确认后真实 file.applied 与结果才展示。已有确定相同调用只复用原结果。
- [tools/safe-files.ts](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/packages/core/src/tools/safe-files.ts) 受限普通文本大小、链接/硬链接拒绝、读取期间真实 inode/时序复查；[workspace/git.ts](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/packages/core/src/workspace/git.ts) 与 [storage/git.ts](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/packages/core/src/storage/git.ts) 提供 Git 只读审查、基线/最新快照及有限归因，不默认修改 index、提交或工作树。

现有 file_changes 记录路径、操作、before/after SHA、diff 或无 diff、审批与执行结果；不存在用于普适回退的完整不可变原字节存档。不能从摘要逆算文件，更不能用 Git HEAD 覆盖用户未提交变更，亦不能凭 SDK 回答/远程工具自述声称已回退。

## 实际复核

Node22.23.2 / pnpm11.25.0，冻结安装，现有 `pnpm exec vitest run tests/file-changes.test.ts tests/git-integration.test.ts tests/workspace.test.ts` 实际 **3 文件15项全通过**；临时合成文件和本地 Git 仓库验证真实拟议、批准前无写入、批准后确切内容与 applied 状态、会话隔离、旧版本审批拒绝、外部改动、旧批准失效后恢复原内容亦不能重放、拒绝/无变化不冒充实际变更；Git 真实审查、工作区范围和安全文件/命令约束继续由既有实现保障。该结果仅证明现有功能，不是不存在的新回退功能的验收；未使用用户真实仓库或付费模型。

## 以后需要时的最小独立方案（尚未获批准）

仅考虑原生单文件 create/replace 的显式恢复：在写入前取得可信、完整、大小受限的原始字节；每文件候选≤64KiB，总配额候选16MiB/1024条，有明确用户可见存档期限与隐私边界，不回填旧历史。新建不可变前版本记录、工作区/Run/Call/批准及前后 SHA 匹配、真实恢复预览与另一次用户明确批准；仅当前目标 SHA 与已核实后版本一致且路径完整、没有不明副作用时允许一次恢复。外部不合作并发写若无法排除，必须拒绝或说明不能保证强 CAS；新建文件删除风险更高，不能安全证明时不做删除回退。拒绝 stale/符号或硬链接/路径冲突/已执行未知操作；失败进入人工核实，不自动重试或重放旧批准。禁止自动 rollback、批量撤销、git reset/checkout/clean、恢复未知 MCP/命令/网络副作用或覆盖用户修改。Node 跨 OS 不能仅用路径检查+rename 证明防止第三方写入竞态；安全自治的实际实现需另外设计/评估。

**G 评估完成，功能 DEFERRED。** 不新建回退存储、工具、事件、权限或依赖，不改变现有 Runtime；保留当前真实 diff、写入前版本核对、明确审批、Ledger 和 Git 只读证据。H 文档与阶段验收如实写明这一未实现边界。
