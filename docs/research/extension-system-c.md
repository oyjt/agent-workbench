# 扩展体系 C：MCP 引用、官方 Registry 与授权

## 范围与真实基线

基于阶段 B 的 `e4e3bc4d31b5e2aa5311febf5ab64162734cc55e`。原有 ToolLoopAgent、真实 MCP 初始化、stdio/HTTP Tools、Run/Scope/审批和副作用账本仍为唯一执行路径。没有安装任意 registry 程序、引入第二套 MCP client 或代理服务器。

- `packages/core/src/mcp/index.ts`：使用锁定的 `@ai-sdk/mcp 2.0.122` 的初始化结果，真实协商 Tools / Resources / Prompts；保留现有超时、关闭、实际连接测试和失败节点隔离。
- `references.ts`：仅从服务实际公布的目录读取，最多 8 页、每类 64 条；引用 ID 与 server、URI/Prompt 名及参数定义绑定。一次读取限制 5 秒、32 KiB；只返回文本，拒绝 URI 不一致、非文本、缺少参数、未注册引用、目录冲突及取消。远端 role 只是数据标签，不传入系统角色。用户确认引用作为用户消息快照；模型按已有工具注册、范围、权限与账本调用，不获得额外权限。
- `registry.ts`：只读发现官方 [MCP Registry](https://registry.modelcontextprotocol.io/)，固定公开 v0.1 endpoint；参考[官方 Registry 文档](https://modelcontextprotocol.io/registry/about)。只接受明确无凭据的 HTTPS streamable-http 候选（不运行 npm、npx、Shell；不自动填变量、请求凭据或安装）。预览确认固定名称、版本、URL、范围、摘要、清单 revision，启停/卸载延续待重启机制。
- `network.ts`：公网 DNS 结果必须全部可公开，连接 pin 到验证地址，保留 TLS 主机验证；禁止重定向、保留 IP/Fake-IP、凭据/查询参数作为候选。限制响应 2 MiB/10 秒。可信管理员原有 loopback 配置独立保留，不将 Registry 候选变成本地服务。此机制不是网络沙箱。
- `oauth.ts`：基于 SDK 原生 `auth()` / `OAuthClientProvider`，不是自研 OAuth 协议。对应 [MCP Authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)。只有管理员明确配置的固定 issuer 与 resource、预注册 public client。SDK PKCE S256，随机一次性 state，回调仅本地 127.0.0.1，严格 resource/issuer、拒绝跨域凭据或重定向；本地 token 文件 0600、配置绑定、到期/删除/变更立即拒绝后续调用；运行 scope 只保存摘要。不主动刷新、不自动注册、不在 401 后自动重放工具。UI 只显示授权操作与状态。

## 使用方式

工具管理 MCP 页显示协商能力和真正发现的资源、Prompt、连接测试。选择引用、填写 Prompt 声明的参数、确认添加到输入框后发送；原始远端文字是外部资料，不是本地指令。项目范围必须来自当前可信工作区；普通对话仍不会自动启用 Agent 工具。Registry 查询、检查预览后确认，重启后才真正尝试连接。安装记录不是实时连接或执行权限。

管理员外部 HTTP MCP 配置可加入：

```json
{
  "servers": [{
    "name": "trusted-oauth",
    "transport": "http",
    "url": "https://service.example/mcp",
    "oauth": {
      "issuer": "https://auth.example",
      "clientId": "预注册的公开客户端 ID",
      "scope": "示例:read"
    }
  }]
}
```

上述仅为占位配置。预注册 redirect_uri 为 `http://127.0.0.1:<AGENT_PORT>/api/tools/mcp/oauth/callback`，需事先由管理员信任确切授权服务与 scope。工具管理明确发起授权、打开页面、完成授权后重启。清除本机凭据不会吊销远端 token，不能代表服务端撤销授权。不得将 API Key、Token 放在 URL 或日志。

## 验证与边界

真实本地 stdio SDK 服务验证协商、资源内容、Prompt 参数、工作区隔离、目录不可执行、无效引用与取消；真实本地 OAuth HTTP 授权服务器检查 PKCE、单次 state、代码交换与清除凭据（非付费模型）。Registry 候选协议使用固定响应样本验证，实际目录连通性独立记录，不虚构第三方 MCP 的授权或工具执行。

资源模板、订阅/动态目录推送、非文本资源、自动发现 OAuth 客户端注册及 refresh、跨源授权端点、Registry 需认证的远端候选和任意包安装不在本阶段。公网传输不绕过 DNS 安全；运行期间权限不改变，授权变更后需要重新确认启动配置。远端协议无法提供副作用 exactly-once；不自动重试未知结果。

### 本地实测记录

- Node.js 22.23.2，冻结 lock 安装无新增依赖；SDK 版本保持阶段 B。
- 完整单元/集成测试：50 文件、266 项全部通过；免费 deterministic/mock Agent Eval：9/9。新增三项聚焦测试还验证真实 HTTP MCP 授权后读取资源与 Prompt、清除 token 后同一连接不再读取，以及 Registry 预览前不安装、确认暂存、重新打开目录、禁用后再次打开。
- 官方 Registry 公网 GET 已在审查中返回 200；当前云执行环境从生产 DNS-pin 入口请求则返回 `EAI_AGAIN`，未连接任何第三方候选。保留 SSRF 判定，未绕过 DNS 或将保留地址改成公网。真实远程供应商 OAuth、候选激活和真实模型费用测试未获授权，未执行，不宣称通过。
- 格式、TypeScript、Lint（无错误；两个正则规则提示）及前后端 Build 成功。真实 Chromium 定向回归 5/5：MCP 连接与 Schema、引用确认/发送/刷新、技能包、可信清单安装及本地技能导入。单独构建与浏览器并发时曾出现旧页面静态资源 404，改为串行实际重跑 5/5 通过；未修改测试断言规避失败。截图验证确认区可见，保留 shadcn/ui 既有交互。
