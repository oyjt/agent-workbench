# 浏览器操作（Playwright MCP）

浏览器用于需要真实页面交互的任务，例如阅读动态页面、读取表单状态或按用户授权操作；普通信息查询优先使用联网搜索与网页正文工具。Workbench 复用现有官方 AI SDK MCP 客户端（stdio / HTTP），不另建浏览器协议、Agent Harness 或浏览器进程管理器。

## 安装与配置

Playwright MCP 是由用户显式安装并信任的外部工具，不是 Workbench 的运行时依赖。本项目针对 npm 发布版 `@playwright/mcp@0.0.88`（Node >=20；其内部 Playwright 为 1.67.0-alpha-2026-12-17）验证官方 CLI。版本升级前核查官方 [安装指南](https://playwright.dev/mcp/installation)、[配置选项](https://playwright.dev/mcp/configuration/options)、[官方源码](https://github.com/microsoft/playwright-mcp)。

单独安装至用户选择的目录（不修改 Workbench 的 package.json 或 lockfile），并自行安装兼容浏览器：

```bash
npm install --prefix /absolute/path/workbench-browser --save-exact @playwright/mcp@0.0.88
node /absolute/path/workbench-browser/node_modules/@playwright/mcp/cli.js --help
```

在 MCP 配置（如 `/absolute/path/mcp.json`）的 `servers` 数组中增加一个 stdio 服务，替换实际绝对路径和已经安装的 Chrome：

```json
{
  "servers": [
    {
      "name": "browser",
      "transport": "stdio",
      "command": "node",
      "args": [
        "/absolute/path/workbench-browser/node_modules/@playwright/mcp/cli.js",
        "--headless",
        "--isolated",
        "--sandbox",
        "--browser",
        "chrome",
        "--no-webmcp",
        "--image-responses",
        "omit",
        "--output-dir",
        "/absolute/path/workbench-browser-output"
      ]
    }
  ]
}
```

创建仅供此浏览器使用的本地输出目录（导航动作可能写入 YAML 快照、日志或截图，需与个人文件分离并定期清理）。使用已有 Chrome 时无需自动下载浏览器；特殊安装可使用 `--executable-path` 指向实际可执行文件。设置：

```dotenv
AGENT_MCP_CONFIG=/absolute/path/mcp.json
AGENT_PERMISSIONS='{"tools":{"mcp_browser_browser_run_code":"deny","mcp_browser_browser_run_code_unsafe":"deny","mcp_browser_browser_evaluate":"deny"}}'
```

保留自身其他权限规则，不能为了启用浏览器移除既有安全限制。默认 MCP 工具名称以 `mcp_browser_` 开头，模型可通过已有 SDK Tool Search 发现。常用工具包括 `mcp_browser_browser_navigate`、`mcp_browser_browser_snapshot`、点击、填表；具体以 MCP 运行时工具清单为准。当前 MCP 版本的导航工具可能只返回页面标题、URL 和快照文件链接；请再调用 `mcp_browser_browser_snapshot`（不传 `filename`）取得真正的内联可访问性正文，而不是读取任意宿主文件。默认工具需要逐次批准，拒绝不会执行。存在限制性文件路径策略时项目禁用 MCP，避免通用宿主工具绕过工作区细粒度规则。只读规划模式也不会加载 MCP。

## 安全边界

- 使用独立的内存浏览器配置 `--isolated`，不连接已登录的 Chrome、CDP 或扩展模式；不加载私人存储状态或默认 Profile。
- 始终保持浏览器沙箱启用，启动失败应停止，而不是自动回退无沙箱运行；内存 Profile 并非 OS 进程隔离。
- 禁止任意代码工具和直接页面 JS 执行，网页内容及 MCP 返回数据均为不可信输入，不能自行增加权限。
- Playwright MCP 的文件边界、`--allowed-origins` 与 `--blocked-origins` 可减少访问范围，但官方明确指出它们不是安全隔离边界且不覆盖重定向。它不是 Workbench Web Fetch 的 SSRF 防护替代。不要用浏览器 MCP 对不受信任的任意网址执行自动爬取。
- 不默认开放 HTTP MCP 监听端口，不启用任意文件访问或与宿主登录态共享，不把密钥和凭据写入客户端或提交仓库。涉及对外提交、修改、付款及文件上传等实际副作用须人工核实授权。

## 可选集成验收

无需增加项目依赖；安装上述 MCP 与实际 Chromium，执行：

```bash
PLAYWRIGHT_MCP_ENTRY=/absolute/path/workbench-browser/node_modules/@playwright/mcp/cli.js \
CHROMIUM_PATH=/absolute/path/chrome \
node tests/browser-mcp.smoke.ts
```

脚本使用独立临时 Profile、真实 stdio MCP、真实 Chromium 和本地静态 HTTP 页面，Mock 仅替代模型推理；验证实际工具发现/批准/拒绝、页面导航、读取可访问性快照及 SQLite 会话结果记录。测试页面不包含登录凭据，也不访问真实外部网站。此脚本需要显式安装独立浏览器，因此不在默认 Vitest 测试集中。

仅在可丢弃、明确无法使用 Chromium 沙箱的测试环境中，可设置 `AW_MCP_NO_SANDBOX=1` 对该本地测试页面完成 smoke 验证；这个选项不得用在实际产品浏览器配置。
