# 对话 UI 与联网权限对齐审计

基线：`6aa31f2`（v0.8.0）；问题来自实际使用截图：Auto 联网仍反复审批、精确文章读取失败后模型猜测路径、工具痕迹与审批重复、底部状态条抢占输入空间、侧栏蓝色新对话与导入入口不协调。

## 官方产品参考与实际选择

| 参考 | 借鉴 | 本项目落地 |
| --- | --- | --- |
| [neo-chat 核心源码](https://github.com/u14app/neo-chat/tree/08a269bb61a6058925c30828735515b853223f28)（历史固定参考） | 紧凑侧栏、统一输入区、工具与消息连续布局 | 保留现有双栏阅读宽度、主题语义色和成熟 React/Streamdown 架构；新对话使用侧栏中性色，消除独立审批/运行条重复。 |
| [Kimi 新手指南](https://www.kimi.com/help/new-user-guide/overview)、[搜索指南](https://www.kimi.com/en/help/features/search)、[模型及推理选择](https://www.kimi.com/en/help/others/model-mode-selection) | 自动检索、直接读取用户粘贴 URL、输入工具入口与模型/思考配置 | Auto/On 默认只允许安全的已登记内置网络读取；保持真实来源和模型能力标识，不引入平台级集群/深度研究。 |
| [DeepSeek 构建 Chatbot](https://api-docs.deepseek.com/guides/build_a_chatbot/)、[Web Tools](https://api-docs.deepseek.com/guides/web_tools/) | URL 阅读与真实来源；失败不等于已取得原文 | 保留兼容 API + 独立服务，当前 Run 读原 URL、实际来源并拒绝重复/猜测；底层官方 SDK 协议限制参见 v0.8 审计，不假冒原生 DeepSeek。 |
| [ChatGPT 搜索](https://help.openai.com/en/articles/9237897-searching-the-web-with-chatgpt)、[版本与会话查找](https://help.openai.com/en/articles/10056348-finding-your-chats-projects-and-files-in-chatgpt)、[停止/重新生成故障指南](https://help.openai.com/en/articles/7996703-troubleshooting-chatgpt-error-messages) | 查询自动发生、来源可查看、回复可停止和重新生成 | 使用同一 Composer 主按钮处理发送/停止/恢复/放弃；保留 v0.7 的版本分支与 v0.8 来源面板。 |
| [Claude 连接器权限](https://support.claude.com/en/articles/11176164-use-connectors-to-extend-claude-s-capabilities)、[工具访问](https://support.claude.com/en/articles/13730515-manage-claude-s-tool-access) | 已授权读取与逐次确认/阻止分离，工具动态加载与简明审批 | 仅可信内置网络读取默认 allow，明确 ask/deny 和路径规则继续生效；宿主命令、写入、MCP 权限不变。 |

这些参考是公开官方文档和项目历史源码，不假称已经进入全部商业产品付费界面操作验证。

## 缺口、修复和边界

- Auto/On 原仅决定是否向模型注册工具，独立检索和 URL 读取的默认策略仍为 ask；本轮使用注册时的可信内置标记授予默认 allow，明确工具或全局 ask/deny 优先，Off 不注册网络工具；原生 Provider ask/deny 不注册。危险写操作与其他工具不降级权限。
- 用户明确链接由当前用户请求提取，工具只接受提供的原地址或本轮已验证的真实来源；每 Run 的规范化 URL 至多尝试一次，包含恢复场景，不在去重事件记录原始 URL。公网 DNS 锁定、跳转重验、大小/超时限制仍生效。失败展示真实错误，用户可新发请求重试。不会抓取页面中嵌入资源、执行网页脚本或声称绕过目标网站限制。
- 每项工具审批在消息流中紧随当前对话的紧凑审批区显示一次，首先展示实际目标及可读操作，详细参数仍可展开；历史审批反馈合并进工具条，工具输入/输出、错误和来源可查看。空流文本不生成空助手卡。
- Composer 主操作依真实状态切换发送、停止、恢复/继续生成和放弃。暂停恢复仍依照 SQLite Run 状态；放弃有确认，未知副作用不会自动重试。停止属于请求取消，已发生的外部副作用不会撤销。
- 桌面及窄屏共用设计 token，侧栏中性新建入口，JSON 导入转移到设置的备份页；保留真正有用的导出导入。历史窗口、Streamdown、文件解析、主题、版本与来源不用新重造。实时任务、产物及 MCP 入口保留，避免删除实际功能。
- 暂不增加联网付费服务、云同步、批量并发代理、RAG 或无效的 UI 按钮。URL 无访问能力时不能保证摘要；本项目支持受保护公网 HTTP(S) 文本读取，不等同完整浏览器。

实际验证使用本地 HTTP fixture、官方 SDK、SQLite、Chromium；不会消耗线上模型费用或伪造引用。
