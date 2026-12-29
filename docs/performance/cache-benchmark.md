# Harness Cache Benchmark（本地可重复实验）

运行方式：`pnpm benchmark`（Node 24、AI SDK 7.1.20，完全本地 MockLanguageModelV4，无网络、无计费）。基线代码版本：`4c15c5c5cf1ff80971a139d20ad8068acbfc3ffc`。详见 [实验源码](../../benchmarks/cache-benchmark.ts) 与 [该次逐场景历史原始结果](https://github.com/oyjt/agent-workbench/blob/0ef6a41876eec1580260c09b0be6dd9e89eaac9d/benchmarks/results.json)。

## 方法

固定同一确定性模型、相同输入、工具集合与目标。八个场景：普通多轮对话、长 Coding Agent、多次工具调用、32 个模拟 MCP 工具、动态工具顺序、延迟发现及后续激活、动态事实、长上下文与 Session JSON 重载。模型走 SDK 真实 stream 和 ToolLoopAgent；求和必须实际执行并返回 61，延迟发现后必须实际看到目标工具、保留旧用户约束。各单项变体只切换对应配置，combined 使用实际工厂。基线使用原始固定指令、全量工具；动态事实在基线以直观方式拼入 prompt，因为原实现没有 context 扩展接口。

每次记录 SDK 实际模型请求序列化后的 UTF-8 字节，以 4 字节/模拟 token 统计输入、与上一请求共同前缀作为模拟 cacheRead；mock 每次输出 4，cacheWrite/reasoning 为明确的 0。TTFT/耗时为本地 SDK/mock 运行开销，并非供应商延迟。价格未知不估算。Session JSON 重载不替代另行通过的真实 SQLite/子进程恢复测试。

## 一次实测

| 配置 | 请求 | 模拟输入 | 模拟前缀读 | 模拟命中率 | 平均可见工具 | 耗时 ms | 任务通过 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| baseline | 42 | 336,189 | 269,974 | 80.30% | 22.00 | 963 | 8/8 |
| stable-prefix | 42 | 336,550 | 270,251 | 80.30% | 22.00 | 708 | 8/8 |
| prompt-delta | 42 | 336,403 | 270,166 | 80.31% | 22.00 | 644 | 8/8 |
| tool-delta | 42 | 336,189 | 277,375 | 82.51% | 22.00 | 682 | 8/8 |
| deferred-tools | 43 | 250,616 | 207,085 | 82.63% | 3.09 | 520 | 8/8 |
| compaction | 42 | 109,721 | 81,248 | 74.05% | 22.00 | 754 | 8/8 |
| combined | 43 | 24,714 | 18,832 | 76.20% | 3.09 | 586 | 8/8 |

组合优化相比基线，模拟输入减少 92.6%（336,189 → 24,714），可见工具均值 22.00 → 3.09；56/56 场景通过。组合命中率反而下降，原因是压缩移除大量重复历史、减少可匹配的基数，且 discovery 多一次请求；命中率不是成本的唯一指标。工具排序对动态目录场景有效；静态 prompt 原本稳定，单项收益很小。稳定 prefix 和 prompt delta 不保证省 token，追加事实也可能增大消息。

## 限制与实际验证

- 模拟 token 并非真正 tokenizer；缓存前缀不是供应商计费，真实命中受 provider、cache retention、minimum tokens 和 wire format 影响。实际 HTTP loopback 已验证 Anthropic/OpenAI 缓存参数及 normalized usage；未消耗真实模型费用。
- 本地 Mock timing 受 CPU 与任务顺序影响，不能用于模型速度排序；模型结果仅验证编排正确性，不能代替真实回答质量评估。
- 旧长历史合成文本有意放大压缩收益，不可把 92% 以上减少直接推广到真实 Coding Agent；生产环境应基于真实匿名样本和授权预算复测。
- 继续保留外部工具 effect guard 与人工审批，任何缓存优化不得将未知结果作为可自动重放。

## 浏览器与回归

Playwright 使用 158 系列 Chromium、本地模型 HTTP 服务、临时 SQLite 和实际 Hono。三条真实 E2E 覆盖：工具审批过程中热切换 Dracula、审批后实际任务结果和两次模型用量（Mock 返回 60% cache read）、刷新恢复；自定义主题 JSON 导入导出、拒绝非法 CSS、刷新后颜色持久化；移动端持久任务入口无横向溢出。截图见 [设计规范](../../DESIGN.md)。UI 的 60% 来自测试服务明确报告的 token，并非真实商业模型。


## 生产改造回归（Phase 3）

求和演示工具已从产品删除。本次将 Benchmark 的纯模拟工具替换为固定时间 fixture，保持 8×7 个场景与真实 SDK loop。此次数据不可与上一版跨实验直接比较：本次基线模拟输入 333,517，组合 21,964；平均暴露工具 21.00 → 2.09；56/56 通过。模拟缓存命中率 80.32% → 75.69%。该轮[历史原始结果](https://github.com/oyjt/agent-workbench/blob/656b292853255008e6c9ced1dd0a745fc3f4f0c4/benchmarks/results.json)与此表对应；[最后纳入版本控制的后续实验结果](https://github.com/oyjt/agent-workbench/blob/38581f26321220788675b8162a901752e15a8a97/benchmarks/results.json)亦保留在固定 Git 提交中，二者不是同一采样；运行 benchmark 会生成本地 `benchmarks/results.json`，不纳入版本控制。仍不代表真实 Provider 缓存/成本。

> v1.0 注：历史 benchmark 的 compaction/combined 变体保留旧实验算法（含截断旧助手文字），用于同一 fixture 的前后对比，并不代表当前生产手动压缩；产品仅归档大型已完成工具输出，不会截断决定文本。
