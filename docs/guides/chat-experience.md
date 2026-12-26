# Web 对话体验（v0.9.0）

基线：已合并的 main `72b409e`，包含文档解析、产物、基础联网和 Run 恢复，不重复建设原工具。

## 差距与实际交付

| 能力 | 基线与本阶段调整 |
| --- | --- |
| Composer / 工具菜单 | 保留统一 800px 输入区和自动增长、IME、附件入口；统一 + 菜单与明确的模式、思考、联网控制；移动端工具区可换行。 |
| 模型选择 | Provider 分组及名称、ID、Provider 搜索；显示登记的视觉、思考与上下文能力；未声明的能力不猜测。模型绑定创建时配置，既有会话仅可经确认安全分支，不能原地修改。 |
| 深度思考与 Reasoning | AI SDK 7 顶层 reasoning / 明确配置的 DeepSeek thinking API；真实流式文本、折叠与流式耗时；SQLite 历史保留真实文本与可核实时间。供应商签名、加密推理和 metadata 不下发。 |
| 普通对话 / Agent | 每轮选择；普通对话不注册本地文件、任务计划、产物写入、记忆、MCP、子 Agent 等 Agent 工具，可按原权限使用网络读取。已存在历史并不因模式切换消失；当前运行的模式与思考档位冻结，恢复时不改变。 |
| Tool Call 与异常 | 继续官方 SDK UI 流、同一折叠卡片、真实输入输出和权限状态；流断开先同步权威状态，已开始的任务不恢复成草稿；停止通过服务器 AbortController；未知副作用必须先人工核实。 |
| 消息操作和版本 | 保留复制、Markdown 下载、编辑独立分支、重新生成；最近已完成问题的同输入回答通过独立会话分支的版本按钮前后切换，不覆盖原回复、不复制审批、Run 或副作用账本。重新生成可再次请求工具并遵守审批。此处不是原地修改历史、合并分支或任意历史答案的版本 DAG。 |
| 长度截断 | 仅 SDK 实际 finishReason=length 标记；保留检查点及已有文本，明确继续时同一 Run 增加内部续写指令且不再注册工具；普通错误、取消、未处理审批与不确定副作用不是长度截断。耗尽全局 Token/运行尝试预算时不能无限续写。 |
| 附件 | 已有统一选择、拖放、粘贴及 PDF/DOCX/XLSX 解析，新增候选文件就绪、服务端待解析/发送提示。服务端解析仍先完成再请求模型，失败同步后可恢复未发送草稿；不虚构逐文件实时百分比。 |
| 性能与移动端 | Web 首次读取最近 50 条安全可视历史，稳定游标、加载更早保持锚点、切换恢复、搜索命中页、延迟大工具结果；服务端仍构建完整 JSON 安全投影，不声称 SQL 分页。 |

## 用法

在新会话 Composer 中选择模型；「设置 → 模型供应商」中明确启用模型已支持的推理档位后，新建会话。Composer 的「普通对话」/「Agent 模式」在发送时生效。普通对话的联网读取仍受联网模式及 Policy 限制。思考档位选「默认」时不附加参数；不支持关闭的模型不显示关闭选项。

如果模型返回了实际思考文字，点击折叠标题可以展开；历史时间为服务端观察首尾 reasoning 事件的流式时间，不是估算的 GPU 耗时。某些模型只报告 reasoning token、签名或加密内容，依然不会显示虚构文本。点击「在新分支重新生成」得到独立版本；已完成的同输入版本以左右按钮切换。模型长度限制触发暂停时，点击「继续生成」。

## 官方参考

- [Kimi 模型模式选择](https://www.kimi.com/help/others/model-mode-selection) 与 [Kimi 网页指南](https://www.kimi.com/help/new-user-guide/overview)：借鉴可配置推理档位、紧凑工具入口，不复制品牌样式。
- [DeepSeek thinking mode](https://api-docs.deepseek.com/guides/thinking_mode/)：明确通过 thinking.type、reasoning_effort 控制；工具调用链中的 reasoning_content 由官方兼容 SDK 转换并在服务端保留。
- 已安装 AI SDK 7.1.20 `src/prompt/language-model-call-options.ts`、`src/ui-message-stream/to-ui-message-chunk.ts`；@ai-sdk/openai-compatible 3.0.112 `src/chat/openai-compatible-chat-language-model.ts`、`src/chat/convert-to-openai-compatible-chat-messages.ts`：使用实际 SDK 选项、增量及历史转换，不另建 Agent Loop。
- 保留项目现有 Streamdown 与 shadcn/ui；推理/工具卡采用同一 UI 协议与主题，未引入重复的状态管理或组件库。

## 验证范围

核心回归覆盖真实 SDK → 本地 HTTP mock 的 thinking、effort 参数、普通对话无本地工具、实际流式推理及时间、同 Run 截断续写。浏览器 E2E 走 Hono/SQLite 与真实 Chromium 验证搜索模型、能力标识、推理折叠、刷新恢复、回答版本与移动端。Mock 是可重复的协议验证，不代表真实付费模型质量或服务 SLA。

## v0.9.0 观测与安全

点击 ListTree 查看真实执行事件、Token 和最近单次请求。环形指示器基于本地启发式估算，窗口未知不显示百分比，70%/90%分级且超限保留实际数值；真实供应商用量独立。标题下模型切换确认后仅创建独立分支，目标服务披露、冻结工作区权限、配对工具历史与图片/推理兼容性检查。见 [验收报告](../research/v09-p0-acceptance.md)。

## v1.0 补充

在模型设置已保存的模型上显式确认测试后才请求诊断；展示声明/实际协议证据/未知三类结果。上下文仅在用户确认后安全归档既有大型工具结果，原始历史不变；超预算暂停，不默认压缩。运行中可以加入当前页待发送队列，编辑与取消不触碰当前工具链；仅本页拥有的实例权威、安全完成后且服务端 CAS 校验成功才自动发送。停止、审批、恢复、未知效果及断线阻断；刷新不会重发，需核实再手动发送。参见 [v1.0 P0 验收](../research/v10-p0-acceptance.md)。
