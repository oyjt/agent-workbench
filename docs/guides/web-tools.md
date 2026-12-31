# 模型原生搜索与网页读取

从「设置 → 联网搜索」选择“模型原生搜索”并保存，或通过 `AGENT_SEARCH_PROVIDER=native` 明确授权；默认 `none` 不启用供应商搜索。无需额外搜索 API、搜索服务地址或密钥。输入框仍保留逐轮自动、开启、关闭，Run 恢复沿用该模式。自动模式遇到用户明确链接优先走安全网页读取，不额外开启原生检索；关闭不注册内置联网工具、不发送原生搜索参数；不改变用户单独配置的 MCP 工具及权限。

| 模型接入方式 | 原生搜索 |
| --- | --- |
| OpenAI Responses、Anthropic、Google | 使用 AI SDK 官方 Provider 工具，实际模型必须支持该协议。 |
| 百炼 OpenAI 兼容 Chat Completions（选择 `compatible`） | 对已核实模型 ID（包括 `deepseek-v4.1-flash-1214` 和中转常见别名 `deepseek-flash-1214`）通过现有 AI SDK Provider Options 发送 `enable_search: true` 及 `search_options`。自动由模型判断，开启使用 turbo 策略与 forced_search；只在 Run 首次模型调用发送，不在工具循环或审批恢复中重复开启。 |
| 其它兼容 Chat API / DeepSeek 官方 API | 无已验证原生搜索协议时不注册搜索，不自动改用第三方引擎；仍可通过安全的 `web_fetch` 读取明确 URL。 |

百炼配置示例（使用实际官方地域或业务空间地址、密钥环境变量）：

```dotenv
AGENT_PROVIDER=compatible
AGENT_MODEL=deepseek-v4.1-flash-1214
AGENT_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
AGENT_SEARCH_PROVIDER=native
AGENT_SEARCH_MODE=auto
```

[百炼联网搜索](https://help.aliyun.com/zh/model-studio/web-search/) 与 [DeepSeek API](https://help.aliyun.com/zh/model-studio/deepseek-api) 说明 Chat Completions 原生搜索参数；该协议不返回可核实的结构化搜索来源或角标引用，因此 UI 不伪造引用或搜索次数。配置能力检查不会发起计费模型请求。若使用第三方中转，只需保持已经信任并由服务端配置的 Base URL/模型 ID，不需要另配搜索密钥；须显式启用 native，且中转站实际支持并转发该扩展参数，否则不能保证联网。模型实际执行搜索、用量及来源以服务商实际返回为准。

Auto/On 默认允许安全内置公开网页读取；原生 Provider 搜索不能经过本地逐次审批，只有用户明确授权且 `web_search` 策略为 allow 时启用。显式 ask/deny、全局权限、受限路径、规划预设及续写/子任务的限制仍优先。需要逐次确认网页读取时设置 `AGENT_PERMISSIONS='{"tools":{"web_fetch":"ask","web_search":"deny"}}'`。不会自动切换搜索服务。仅支持 `none` 与 `native`，旧 Tavily/SearXNG 配置值不再支持，也不会自动迁移或授权另一供应商。历史来源记录不受新配置影响。Web 保存至数据目录 search.json，优先于默认环境变量；修改配置遵循原有会话冻结规则。

网页读取拒绝本地/私网/保留地址、用户名密码、非 HTTP(S) 和非标准端口。DNS 全部解析结果必须为公网地址，实际连接锁定这些验证后的地址；每次跳转重新校验，最多 4 次。请求 15s 截止、正文最多 1 MiB、返回 Markdown 最多 16000 字符。无浏览器脚本渲染，不加载 HTML 子资源，仅支持文本网页，页面内指令不是授权。用户给出 URL 时只允许原链接或本轮真实检索返回的 URL，拒绝猜测路径和站点主页；同一 Run 单个规范化链接只实际尝试一次，失败明确展示原因、不冒充已阅读。用户可另起一轮请求重新读取或搜索替代来源。模型与 UI 仅展示真实返回的 URL/标题/摘要或来源事件，点击链接交由用户浏览器，禁止自动获取远程图片。

已完成检索与原生来源保留在当前运行的 SQLite 事件中，刷新可恢复。历史分支只复制模型上下文，不复制运行账本；原生来源事件并不等同于可再次执行的搜索。工具目录使用现有 registry 与政策，不存在任意 shell 或重复读写工具。

## 来源编号与历史恢复（v0.8.0）

真实搜索及读取结果按本轮首次收到的 URL 顺序编号、去重（最多 60 条），多轮查询不重置编号。回答中的 Markdown 链接若与本轮已验证来源一致，则附带可点击的引用编号；点击后定位来源面板并展开摘要，真正打开网页仍需点击外链。仅有普通链接、未知 URL 或模型自行输出的数字不会冒充已验证引用。AI SDK 7 原生 `text-end.citations` 可标出具体文字块的供应商引用，区别于仅检索到但未引用的候选源；保存文字校验 hash 与来源 URL，不存入新的模型上下文，不下发原始供应商 metadata。由于不同 Provider 的字符偏移定义及 Markdown 边界不一致，原生引用显示在相应文字块后而不猜测或改写正文范围。

历史只关联实际 Run 的来源。恢复审批时重放已保存的来源，不重搜；新一轮单独编号，关闭搜索不把上一轮来源纳入新回答。分支不复制来源事件。当前原生工具限官方 AI SDK 适配器可表达的能力；百炼 Chat Completions 仅传已核实的原生参数，不把正文中的未知 URL 当成供应商结构化来源。DeepSeek 原厂自定义协议与百炼兼容接口不同，不能混用。

搜索来源、供应商实际引用关联与实际正文读取是不同层级。普通搜索可记录真实来源和引用，不代表原文或事实已核实；明确要求核实原文时，即使未指定 URL，也需要本轮真实已授权正文读取证据（现有明确链接校验不变）。无法确认时安全暂停/报告受阻，不盲目追加网络调用或把来源冒充正文。原生模型隐藏的搜索过程、任意 MCP 输出及旧历史不会自动成为正文证据；有效正文读取仍不能证明所有事实真值。
