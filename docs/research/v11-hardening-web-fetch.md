# v1.1 Hardening 阶段 3：公网 HTML 解析安全

## 现状与真实可达性

基线 main `018d6da5e9d1a3206ad4d74340b857f000a5bac9` 与阶段 2 后依赖一致。Node 22.23.2 / pnpm 11.25.0 实际执行 `pnpm audit --prod --json` 退出 1，报告 2 high、4 moderate、0 critical，全部仅 `linkedom@0.18.15 → htmlparser2@10.1.0 → domutils@3.2.2`。官方 2026-12-22 更新记录中的受影响范围止于 4.0.2，修复版本均 >=4.1.0：

| 告警 | 级别 | 具体受影响 API |
|---|---|---|
| [GHSA-42h4-gpjh-8xhf](https://github.com/advisories/GHSA-42h4-gpjh-8xhf) | high | removeSubsets 大集合计算 |
| [GHSA-67qx-9g9r-35qr](https://github.com/advisories/GHSA-67qx-9g9r-35qr) | high | getFeed 嵌套数据内存扩张 |
| [GHSA-qx47-vpjg-465w](https://github.com/advisories/GHSA-qx47-vpjg-465w) | moderate | find/findAll 深层遍历 |
| [GHSA-f3vc-4w2g-4762](https://github.com/advisories/GHSA-f3vc-4w2g-4762) | moderate | 深层文本提取栈溢出 |
| [GHSA-5pwf-qwq7-cwxj](https://github.com/advisories/GHSA-5pwf-qwq7-cwxj) | moderate | findOne/existsOne/getElementById 深层遍历 |
| [GHSA-pvqx-4ghw-x6gp](https://github.com/advisories/GHSA-pvqx-4ghw-x6gp) | moderate | 深层节点位置比较 |

实际读取 `packages/core/src/tools/web-fetch.ts`：旧路径在主线程调用两次 `linkedom.parseHTML`，并调用 Readability、Turndown。安装源码 `linkedom/esm/shared/parse-from-string.js` 直接使用 `htmlparser2.Parser`，未直接调用其 `parseFeed`/`getFeed`；`linkedom/esm/shared/matches.js` 使用自有 selector adapter，css-select 7 已使用修复版 domutils 4.1.2。未发现六条具体受影响 API 在该业务路径直接调用。这不是不存在风险：其自有 DOM adapter 与正文抽取仍可能有复杂度问题，旧 1 MiB 限额、Readability 的 10000 元素限额（在首次解析和 selector 之后）及 AbortSignal 无法中断同步 CPU 操作。真实本地独立子进程、不联网，解析约 10 KiB 内逐渐变深的普通 HTML 正文，20/300/900 深度分别约 18/316/4631ms，表明主线程阻塞实际可达（不是六条公告的漏洞复现）。

浏览器 HTML/SVG 预览 `apps/web/lib/static-artifact.ts` 使用原生 inert template/CSSOM、安全重建/CSP/sandbox；文档生成及 PDF/ZIP/XML 解析使用既有有界 Worker；均不经过 linkedom，本轮不改这些路径。

## 最小依赖修复

注册表实际稳定版本：linkedom 0.18.15、htmlparser2 12.0.0、domutils 4.1.2。linkedom 上游仍声明 htmlparser2 `^10.1.0`，后者固定旧 domhandler 主版本、旧 domutils；不能只将 domutils 3 强升 4，避免跨 DOM 类型不兼容。使用 `pnpm-workspace.yaml` 定向覆盖 `linkedom@0.18.15>htmlparser2: 12.0.0`，依照 [htmlparser2 官方发行记录](https://github.com/fb55/htmlparser2/releases) 的 DOM 依赖组合。12.0.0 和 4.1.2 均要求 Node >=20.19.0，维持项目 >=22.18.0。没有升级直接依赖或其他包；锁文件剔除旧 domutils、domhandler、dom-serializer、domelementtype 与旧 entities，新增 htmlparser2 12.0.0/entities 8.1.0，其余现代 DOM 包复用。

此覆盖显式超出 linkedom 声明的主版本范围，不等于上游官方兼容承诺。当前实际 linkedom 只使用 Parser 事件接口；正常 HTML、实体、未闭合段落、相对链接、脚本/帧/SVG 过滤、错误与大小限制的真实解析回归是验收条件。后续 linkedom 升级时重新审查依赖范围、删除不再需要的 override。生产审计实际退出 0，0 advisory（467 production、18 optional、总 485）。审计只反映当时已知公告，不证明全部漏洞已消除。

## 执行边界

- `fetchWeb` 仍是唯一公网请求入口：真实公网 DNS 判断、固定 Undici dispatcher 地址、逐跳再次核验、无凭据的 HTTP(S) 与端口限制、最多四次重定向、类型与 1 MiB 实际正文上限，保持原安全与工具权限协议。
- HTML/xhtml+xml 同步解析迁入 `web-extract-worker.ts`，只传已受限正文和 URL，清空 Worker 环境且不继承启动参数，不发起任何额外网络请求、不运行网页脚本。纯文本/Markdown 保留原直接截取路径。
- 固定 15 秒全程信号（含 DNS、连接、重定向、正文与解析），Worker 单独 5 秒上限（含启动），同进程最多两个活动 Worker，繁忙直接拒绝，没有无界队列。正常、取消、超时及异常都会终止 Worker；实际退出后才释放槽位。初次 DOM 及正文二次 DOM 在进一步处理前迭代核验最大深度 96、最大节点 20000，保留 Readability 自身元素限制。
- Worker V8 老生代 96 MiB、新生代 16 MiB；不是 OS sandbox，不保证总 RSS、堆外内存或所有内部资源绝对上限。线程启动、调度或退出可能使墙钟时间超过标称预算。主进程仍处理有限响应字节及其它合法业务，不能声称通用抗 DoS。输出标题最多 500 UTF-16 码元，正文最多 16000，严格校验形状，错误固定安全文案。调用者收到结构超限/繁忙/解析超时/无法安全解析等实际状态，不生成伪造网页结果。

## 验证

本地测试只使用注入的合成 HTTP 响应及独立 worker，无真实公网攻击、无模型调用。现有 SSRF、DNS、重定向、正文大小和授权测试保留。新增实际 Worker：正常 HTML/实体/相对链接/未闭合段落；深/宽结构超限后恢复；并发 cap2、忙时拒绝、纯文本在忙时仍可处理；主线程计时响应、真实取消与退出、缩短测试截止时间触发真实 Worker timeout（生产固定 5 秒），随后两个正常 Worker 可同时成功。未伪造 Worker 或 timer。

- Node 22.23.2：冻结安装通过；`pnpm check` 通过格式、两套 TypeScript、Lint、48 个测试文件/180 项测试及完整构建。专项 `tests/web-tools.test.ts` 17/17。
- Node 22.18.0：官方压缩包与 SHASUMS256 校验一致；同一专项测试 17/17，包括真实 native TypeScript Worker 的启动、取消及超时。其他运行时矩阵由 CI 验证。
- `pnpm audit --prod --json` 和包含开发依赖的 `pnpm audit --json` 均实际退出 0、0 条告警；全图 752 个条目（包括 267 个 dev、133 个 optional，统计口径存在重叠）。
- 编译输出 `dist/packages/core/src/tools/web-{fetch,extract-worker}.js` 存在。直接从 dist 导入时既有 workspace 依赖解析缺少 core 私有包（undici），并非项目实际启动方式；在忽略的 dist 内临时链接现有 core/node_modules 后真实编译版 Worker 成功抽取测试正文，随即移除临时链接。生产启动命令 `pnpm start` 仍使用原生 TypeScript；不增加或承诺 standalone dist 部署方式。
