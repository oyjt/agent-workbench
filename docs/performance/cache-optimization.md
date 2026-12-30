# Prompt Cache 与上下文优化

## 工作原理

原始消息、工具结果与审批记录始终保留在 SQLite。静态指令按固定顺序装配，动态上下文仅在事实变化时追加一条快照；避免每轮重写系统 prompt。工具稳定排序，SDK 原生 toolOrder；工具变化的 added/removed/changed 从实际模型请求采集，不发送伪造的增量协议。大量 MCP 或带 deferLoading 的工具由官方 toolSearch 延迟发现，发现后下一步才激活对应定义。

Anthropic 使用稳定系统 checkpoint 以及已完成历史的 cacheControl。OpenAI Chat 可配置 promptCacheKey；自定义兼容端点不猜测缓存参数。缓存是否命中、最低 token 门槛、有效时间及计费由供应商决定，不承诺任意 Provider 支持相同机制，不能为了缓存保留已经被禁止的工具。

## 配置

- AGENT_CACHE_MODE=auto/off：off 不主动注入缓存设置，不能关闭供应商自动缓存。
- AGENT_CACHE_KEY：稳定 OpenAI Chat promptCacheKey，可按使用场景隔离。
- AGENT_DEFER_THRESHOLD：默认 8，AGENT_DEFER_TOOLS=off 可对比关闭延迟发现。
- AGENT_CONTEXT_CHARS：默认 64000，近似 JSON 字符硬限额。
- AGENT_CONTEXT_WINDOW：显式真实窗口；未设置就不计算占用率。
- 不自动摘要用户或助手正文；手动 Compact 显式确认。活跃 Agent 仅实际允许 read_context 时使用已验证大工具结果的有界请求投影。
- AGENT_TOKEN_PRICES：用户自主核实的美元/百万 token 输入、输出、cacheRead、cacheWrite；不会自动查询价格。

## 压缩与恢复

CLI /compact 或 Web 压缩操作在安全边界生成快照，保留当前轮及工具审批链；用户与助手文本保持原文，仅已完成大工具输出归档，用 read_context 查阅。归档绑定会话，不覆盖完整历史。仅按字符与 UTF-8 字节估算 token，不消耗付费摘要模型；若无法满足预算，停止并提示缩短任务。恢复验证前缀哈希，工具执行记录和审批依旧由原有 effect guard 控制。历史压缩可能使部分原始缓存失效，属于上下文容量与缓存收益间的取舍。

## 指标解释

SDK 原生调用事件记录每次模型调用返回的 input/output/cache read/cache write/non-cached/reasoning/total tokens、首个输出时间、总响应时间以及调用次数。CLI /usage 和 Web Token 用量页按调用、轮次与会话展示。缺失值显示未知；完整覆盖才算总量和命中率，已知部分仅作为带覆盖率的小计。估算费用只有定价和实际 token 分解都完备时才生成；不以代理商计费账单为准，不把估算上下文当成真实用量。SDK 7.1.20 的 tokenUsage() 对缺失值做零填充，本项目保留原生 normalized usage 的未知语义。

真实 HTTP loopback 验证实际 Anthropic cache_control、OpenAI prompt_cache_key 参数及 normalized usage；没有付费模型请求。Benchmark 为 SDK Mock 的序列化前缀实验，而非云服务 token 缓存实测。运行指标来自现有 SDK 及持久 Run 事件，未知覆盖不推测；详见 [实际工具结果投影](../research/runtime-refinement-c.md)。
