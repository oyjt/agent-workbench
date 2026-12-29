# Node.js 运行时兼容性与 SQLite 安全

> 此文包含 v0.5.0 历史决策与审计结果；生产级 Monorepo 及统一 Runtime 以 [当前架构](../architecture.md) 为准。

## 兼容性与安全部署分开

- 项目的功能最低版本为 Node.js **22.18.0**，`.nvmrc` 固定 **22.23.2** 用于本地开发兼容验证。
- 候选 22.13.0 虽能直接加载 `node:sqlite`，但现有 CLI/server/任务脚本和真实子进程测试均直接执行 TypeScript 文件。该版本默认未开启类型擦除，直接执行 `.ts` 会报 `ERR_UNKNOWN_FILE_EXTENSION`。从 22.18.0 起原生类型擦除默认开启；本项目不引入额外转译器、兼容层或 Polyfill。
- `pnpm@11.25.0`、Vercel AI SDK v7 和实际锁定的依赖 Node engines 已覆盖 22.18.0；`@types/node` 的声明范围统一为 `^22.0.0`。不再额外引入 SQLite 驱动。
- **22.13.0、22.18.0 与 22.23.2 的兼容性验证并不意味着安全部署推荐。** 按 2026-12-25 官方安全发布，生产或运行不可信输入应至少采用对应已修复安全问题的 Node.js 22.24.0、24.24.0 或 26.15.1，并及时更新后续安全补丁。不建议开发环境版本直接用于不可信任务或生产。

## 依赖审计

逐项以 semver 检查锁文件中的直接、间接、可选包 engines：main 原有 530 个包条目（373 声明 Node 版本），Harness 分支原有 613 个包条目（384 声明 Node 版本），对 22.13.0、22.18.0、22.23.2、22.24.0、24.24.0、26.15.1 均无声明冲突；未声明 engines 的包以实际安装和运行矩阵验证。仅变更开发类型依赖：@types/node 24.19.5 → 22.20.8（范围 ^22.0.0），其间接依赖 undici-types 7.24.6 → 6.21.0；Vitest/Vite 的 peer snapshot 随类型版本更新，实际运行依赖版本不变，Vercel AI SDK 仍为 7.1.20。

### 内置工具和文档读取增量审计

本轮冻结锁文件共 707 个 package entries，其中 360 个声明 Node engines。通过 semver 对 22.18.0、22.23.2、22.24.0、24.24.0、26.15.1 逐项检查，均无声明冲突。Readability、linkedom、Turndown、Undici、ipaddr.js、PDF.js、yauzl、saxes 与类型依赖保持现有最低兼容要求；Node 22.23.2 实际安装、63 项核心测试、构建及 SQLite FTS5 trigram 验证成功。SQLite 仍为原生 node:sqlite，不新增驱动。PDF.js 可选 canvas 平台二进制仅在服务端依赖图中。

## SQLite Engine

以 Node 自带 SQLite 为准，不依赖系统 SQLite。各精确版本如下：

| Node.js | SQLite Engine | 用途 |
| --- | --- | --- |
| 22.13.0 | 3.47.2 | 不支持默认原生 TS 的候选探针 |
| 22.18.0 | 3.50.2 | 最低功能兼容测试 |
| 22.23.2 | 3.51.3 | 本地开发兼容测试 |
| 22.24.0 | 3.54.1 | 22.x 安全补丁版本 |
| 24.24.0 | 3.54.1 | 24.x 验证版本 |
| 26.15.1 | 3.54.1 | 26.x 验证版本 |

SQLite 官方 CVE 表记录了 3.49.1、3.50.2、3.50.3、3.53.2 和 3.54.0 等版本中的安全修复。旧版 SQLite 包含未修复项，不能因功能兼容而视为安全。实际嵌入版本可查询：

```bash
node --input-type=module -e "import { DatabaseSync } from 'node:sqlite'; const db = new DatabaseSync(':memory:'); console.log(process.version, db.prepare('SELECT sqlite_version() AS sqlite').get()); db.close()"
```

## CI 验收

当前常规 CI 仅保留 Node 22.18.0（最低支持）、24.x、26.x。已确认不支持的 22.13.0 历史负向探针和 22.x 重复补丁检查不再每次运行。24.x/26.x 选取最新补丁版，CI 打印 Node 和 SQLite 版本。开发版本与安全部署建议保持独立。

每个受支持版本均执行 `pnpm install --frozen-lockfile` 与 `pnpm check`：类型检查、lint、测试、构建；测试包含真实 CLI/HTTP、SQLite 初始化/持久化、独立子进程、模型工具审批和 Run 恢复。24.x 单独执行一次真实 Chromium E2E 和确定性 Agent Eval（与常规 pnpm test 分离，无付费模型）；性能基准按需手工 pnpm benchmark。Linux 严格正向隔离保留独立工作流，在最低 Node22.18.0 真实验证，普通候选环境不可用仍 fail-closed。

## 官方参考

- [Node.js 22.13.0 发布](https://nodejs.org/en/blog/release/v22.13.0)
- [Node.js 原生 TypeScript 支持](https://nodejs.org/api/typescript.html)
- [Node.js 22.18.0 SQLite 版本](https://github.com/nodejs/node/blob/v22.18.0/deps/sqlite/sqlite3.h#L144)
- [Node.js 22.23.2 SQLite 版本](https://github.com/nodejs/node/blob/v22.23.2/deps/sqlite/sqlite3.h#L144)
- [Node.js 22.23.5 发布](https://nodejs.org/en/blog/release/v22.23.5)
- [Node.js 2026 年 12 月安全发布](https://nodejs.org/en/blog/vulnerability/december-2026-security-releases)
- [Node.js 26.x JSON.parse 安全公告](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability)
- [SQLite CVE 修复版本表](https://sqlite.org/cves.html)
