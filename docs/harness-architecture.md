# Harness 优化架构设计

> 此文包含 v0.5.0 历史决策与审计结果；生产级 Monorepo 及统一 Runtime 以 [最新架构](production-architecture.md) 为准。

## 模块边界

```text
React Studio (theme, usage, chat/task views)
CLI (/usage /compact, extension commands)
          │ trusted server session & official UI stream / REST
          ▼
Application Chat Runtime (streamChat, AppStore, scope)
  ├─ immutable preset & trusted Extension Registry
  ├─ stable ordered prompt sections / context projection / snapshots
  ├─ official ToolLoopAgent prepareStep + toolOrder + toolSearch
  ├─ existing mandatory Policy + effect guard
  ├─ provider cache options (direct provider, opt-in settings)
  └─ provider normalized usage / call-level performance -> SQLite
      │
      ├─ MCP & virtual Sandbox & Skills SDK (retain)
      └─ existing WorkflowAgent / Local World (retain, independent tasks)
```

单包 TS，Core 不依赖 React；UI 迁移明确获用户确认。当前官方 Harness adapter 尚不能直接承接全部自定义 provider，继续用官方 ToolLoopAgent + 最小业务层，不重新实现循环、网络协议、Workflow 或 MCP。

## 数据与执行

- 固定核心指令 + preset/可信 extension sections 按 `order,id` 稳定组装；权限规则不可由普通 context 替换。静态 prompt 或扩展配置变更进入新 scope（默认旧会话保持兼容），不在每个模型步拼动态时间。
- 动态事实 context 优先在新用户轮追加，明确新值替代旧快照，未变不再发送；仅在可信历史完成后认可最新版本，失败/放弃不提前推进。上下文不冒充系统指令。工具 schema 稳定排序，官方 fingerprint 校验；Tool Delta 通过 SDK deferLoading / toolSearch 原生发现记录与下一步 active tools，非模型专有协议伪造的 system delta。工具增量由模型调用边界记录 added/removed/changed；Direct discovery 可能改变 provider-visible tools；不引入 PTC/codeMode。
- Provider-specific cache：Anthropic 稳定 system checkpoint，OpenAI Chat 可配置稳定 promptCacheKey（默认自动缓存，不硬编码模型 retention）；Compatible 默认不发送猜测参数。不会为维持 cache 忽略权限检查。
- SQLite 原始 messages / approvals / effects 不变；新 context snapshot 以完整历史 prefix 长度与 hash 绑定（绝不以压缩投影覆盖原始 session）。旧消息与工具输出仍可从会话内 archive 安全定位，压缩记录 before/after chars + token estimate，区别实际 provider token。使用 SDK splitMessages & mapToolResults、createSummaryMessage、validateModelMessages。只在预算阈值或用户手动 /compact 执行，保留当前活跃轮与待审批对。旧用户约束原文优先，无法安全满足硬限额则暂停。避免付费隐式摘要模型调用；可按需要另行添加明确 opt-in summary model。
- SDK onLanguageModelCallStart/End 在模型调用边界记录实际 usage 与 timing，工具还未执行时即提交统计。开始但无返回的行标记用量未知；不记录 request body/credentials/供应商 raw。SDK tokenUsage() 7.1.20 会将缺失 input/output 变成 0；应用必须保持 undefined/null，因此仅复用其原生 normalized LanguageModelUsage，严格聚合不伪造指标，提供完整统计样本数、估算费用（仅用户显式定价和数据完整时）、上下文占用（明确 window 才计算）。
- 访问策略：内置 safe tool 默认允许，其他默认 ask；用户策略只能收紧；deny 工具不能执行（包括 SDK resume 旧 approval）。所有新扩展执行工具经过同一个 effect guard，未知结果禁止重放；工具搜索和 archive 只读且有 scope，不泄漏跨会话内容。扩展不覆盖内置名称。
- Extension API：显式本地路径注册（不扫描 repo 自动加载；仅用户明确信任的代码），静态贡献、工具、命令、hooks、context、skills、themes/UI（纯文本）等按需；Provider 继续沿用官方适配器，不额外注册。扩展是进程级可信代码，不是隔离沙箱。执行生命周期 register -> environment open -> run start/step/end -> close。禁止动态安装与远程插件 URL；冲突拒绝；hook 抛错 fail closed/脱敏。
- Preset：general/coding/research/planning 组合 instructions/可用工具/skills/extensions/policy/context strategy；一个 runtime，配置确定 scope；交互表面显示当前 preset 和 model，切换配置开启独立会话，不修改正在执行的 session。
- Theme：CSS variables semantic tokens，React + Tailwind v4 + shadcn registry 基础组件，built-ins/custom JSON validate（颜色仅允许六位 #hex），localStorage 与 system media query，preview/import/export，无主题专用组件、不会触发模型调用。AI Elements 只按实际数据契约使用可用 registry。
- CLI/server UI 指标共用 API 与数据模型。SSE 仍用官方 UI stream，浏览器不提交历史/权限/密钥。运行详情始终由 SQLite 权威状态。

## 目录（按实际职责）

```text
src/agent/{index,chat,context,environment}.ts
src/agent/{prompt,metrics,cache,context-snapshot}.ts
src/extensions/   显式注册、生命周期
src/presets/       静态组合
src/storage/       原库增量迁移
src/server/        REST 与官方 UI stream
src/cli/           原命令 + /compact /usage
web/              React、theme、UI components
tests/            原始回归 + cache/usage/context/extension/theme/E2E
docs/             调研、架构、扩展、主题、缓存、benchmark
```

## 验证与迁移

旧数据不删除、不重置。先实现核心 P0，再扩展 P1，再迁移 React/Theme，最后真实 Mock provider benchmark 与 Chromium、现有 Workflow 真断点测试、CI。API 变更向后兼容 add-only；不改变默认权限边界。Benchmark 同一模拟模型与任务，报告输入投影规模、工具 schema 数、稳定前缀、SDK 实际模拟 usage、TTFT/耗时，区分真实供应商未测试。每个阶段 `pnpm check`（typecheck/lint/test/build）并独立 commit；最后仅创建 PR，未经确认不合并。
