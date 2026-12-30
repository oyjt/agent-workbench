# Agent Workbench v1.1 后续安全与可靠性加固验收

> 本轮是已合并 v1.1 的独立加固，不是新增功能版本。阶段 0–3 已实施并独立验收、提交；阶段 4 完整本地回归与证据在本报告记录；远端最终兼容 CI 与严格正向诊断以实际 PR checks 为准。目标分支：`feature/v11-hardening`；不自行合并或发布 Release。

## 1. 范围与实施前基线

以已合并 PR #16 的 main `018d6da5e9d1a3206ad4d74340b857f000a5bac9`（tree `8a7260121d62aa87acac9a4cca669af92cac32cd`）为基线。阶段实施前检查最新 main 及开放 PR，无其他用户工作被覆盖；阶段 0–3 本地及 GitHub 完整提交树均逐一核实一致。

保持原 Vercel AI SDK ToolLoopAgent、Agent Runtime、Core/Protocol/SQLite、审批、Effect Guard、原始 ModelMessage、Final v1.0 Web 视觉与现有 CLI 共用核心。未添加通用 Agent 调度器、第二审批链、OS 沙箱框架或无关业务功能；现有 schema2 不迁移、不备份、不更改用户数据目录。测试使用合成临时目录、独立 SQLite、受控 HTTP fixture 与真实浏览器，不请求付费模型、不使用真实用户凭据或历史。

阶段 0（[基线及方案](https://github.com/oyjt/agent-workbench/blob/1f6088161998f8bc8ad945c6fabd2bed6b896d73/docs/research/v11-hardening-plan.md)）实际 Node22.23.2/pnpm11.25.0/SQLite3.51.3/Chromium158：冻结安装及 pnpm check（47 文件/172 测试、格式、TypeScript、Lint、构建）通过。真实 Chromium 首次 59/60：Composer @ 文件选择后的即时 DOM 断言在 requestAnimationFrame 恢复光标前偶发读取到6，实际要求3；同一代码树独立连续三轮相关文件15/15（光标3/3），保留初次失败日志，不隐瞒且不放宽正确位置。阶段 4 采用精确等待实际光标位置等于3再确认的验收方式，不改变 UI；真实连续三轮15/15通过。

验收状态：**verified** 为实际检查通过；**failed** 为真实检查失败；**not_tested** 为没有相应实际证据；**unsupported** 为不支持/未实现的能力；**manual** 为真实部署、具体项目或商业模型等需用户独立验证的条件。不能用测试通过、静态推断或模拟成功替代真实平台能力。

## 2. 阶段 1：获得 Linux 隔离正向证据

详细证据见 [v11-hardening-isolation.md](v11-hardening-isolation.md)。不修改生产隔离策略或主机安全配置，新增严格诊断命令 `pnpm isolation:verify` 与独立 GitHub hosted runner 正向验收。官方 Ubuntu22.04 一次性 runner 使用固定 SHA-256 校验官方 Bubblewrap 0.12.0 发布源码，非 root 构建、正常权限安装到系统路径，测试使用普通用户。实际 bwrap uid/gid=0/0、mode=755、非 setuid；不改变内核/AppArmor/userns，不采用 privileged 或降低安全门槛。

严格步骤已真实成功，**2/2**；并非根据 continue-on-error 的 job 结论推断。[实际 workflow 52279408742 / job 161675667561](https://github.com/oyjt/agent-workbench/actions/runs/52279408742/job/161675667561)：

| 已实际验证的严格能力 | 结果 |
|---|---|
| hostControl、environmentHostControl、bashLoopbackControl（合成宿主正对照） | verified ×3 |
| startup、filesystem、environment、namespaces、syntheticHome、loopback | verified ×6 |
| backgroundCleanup、timeoutTree、cancelTree、failClosed | verified ×4 |
| publicNetwork | not_tested：未访问实际公网目标 |
| cpuLimit、memoryLimit、pidLimit | unsupported：没有 OS 整树强配额实现 |

13 项指定边界全部通过，首次证明满足现有安全条件的 Linux 宿主可以真实启用生产隔离路径。**不能推广为所有 Linux 环境或全功能沙箱认证**。

普通云 Linux 6.18.64 的系统 bwrap 0.12.0 真实 uid/gid 65534/65534，不满足原 root 所有权门槛，前次实际命名空间启动遇到 NETLINK_ROUTE 权限拒绝；严格模式本地1/2、exit1，普通 fail-closed 测试2/2、exit0。普通 CI 低于最小版本时也真实拒绝启动；未偷偷降级至宿主执行。正常主 CI [52279408539](https://github.com/oyjt/agent-workbench/actions/runs/52279408539) 6/6 成功与严格正向矩阵是两种独立证据。

macOS14.1.1 的有限 sandbox-exec 合成诊断仅证明若干文件与本地 listener 边界，环境变量仍继承，生产隔离 unsupported；Windows 未有真实测试机器、生产 unsupported。资源限制、公网拒绝、可信管理员/正确安装系统版本和具体用户项目仍有 not_tested/unsupported/manual 前提。原显式 trusted 模式、Worker 及路径校验不等于 OS sandbox。

## 3. 阶段 2：SQLite 写侧真实优化

详细设计、测试、原始证据见 [v11-hardening-history.md](v11-hardening-history.md)。

- schema2 不新增表、列、索引或依赖。复用 committed 显示视图，Start 在同一权威事务 SQL 批量复制既有相同会话的 ordinal/entry/output，再仅处理真实新用户轮次的尾部。
- 检查点/恢复/完成只在持久化已提交原始字节、SDK canonical 前缀、活动/已提交索引哈希、真实用户边界、来源与审批配对均可证明时投影尾部；原始前缀或真实工具结果变化、跨边界审批、已改历史推理等情况完整写入安全回退，GET 不引入任何全量 fallback。
- 既有内部 Run-start 写一次事件保存绑定会话、Run、原始消息数与真实 raw/canonical JSON 两种 SHA256，使用实际持久化 raw 字节证明，公开 events() 隐去新内部字段，原有字段不变；旧 schema2 活动 Run 缺失证明可严格 canonical 比较。它不是权限、effect 证据或抵抗直接修改 SQLite 的签名。应用信任本地数据库的写一次事件契约，不能声称抗外部数据库任意伪造。
- 同一事务原始 Run/Session 历史、活动/提交索引、输出引用、用户问题键及事件仍原子提交；真实 start/complete 中途子进程退出、真实 SQLite abort、第二连接所有权拒绝、重开 schema2 及各种回退均验证。新专项 5/5，相关7文件25/25，完整48文件177/177且构建、Lint、TypeScript、format 全通过；真实 Chromium 60/60，2.9分钟，阶段 CI [52282326484](https://github.com/oyjt/agent-workbench/actions/runs/52282326484) 6/6成功。

### 实际前后四规模对照

同一 Node22.23.2/SQLite3.51.3/Chromium158.0.8127.0 Linux x64 6.18.64、9 CPU/9.73GiB、1440×900、相同已提交基准脚本及 fixture，100/1k/5k/10k 各三次独立样本中位数。基线是 exact main 独立克隆，lockfile 相同，复制已冻结安装依赖并校验 workspace links；不冒充该克隆新联网安装。执行真正 SQLite/AppStore、Hono、Chromium，诊断独立于计时。

| 原始消息数 | seed ms | Start ms | Checkpoint ms | 后续 Checkpoint ms | Complete ms |
|---:|---:|---:|---:|---:|---:|
| 100 | 24.76→21.80 | 12.96→9.35 | 10.23→4.02 | 6.38→4.50 | 9.31→2.93 |
| 1,000 | 115.60→87.37 | 75.13→50.53 | 48.52→22.46 | 54.23→26.95 | 64.47→20.14 |
| 5,000 | 389.78→350.10 | 359.15→235.56 | 224.52→101.86 | 210.22→104.72 | 280.83→119.88 |
| 10,000 | 748.18→600.34 | 748.06→443.17 | 411.55→230.61 | 425.10→222.63 | 570.84→268.84 |

10k Start / Checkpoint / Complete 分别减少约40.8% /44.0% /52.9%，后续 checkpoint 47.6%。10k 索引 Start SQL 调用 18,005→11，直接变化行 10,002→10,003（额外 meta 写）；Checkpoint 返回 JS 的全前缀 hash 行 9,001→1，后续9,003→3，Complete materialized 索引结果行13,000→3。SQLite 内部仍扫描前缀元数据，这些是真实 SQLite 执行次数/结果行/直接 changes，并不是物理 I/O。写边界为核对 raw 摘要仍真实获取一次已提交原始 JSON（10k fixture 为7,944,686B），不是 GET 全历史读取。原始累计 JSON 持久化、验证、SQL clone 和效应检查仍有 O(n) 成本。

| 原始消息数 | 写进程峰值 RSS KiB | DB 关闭后字节 | Hono 首屏 ms | Hono CPU ms |
|---:|---:|---:|---:|---:|
| 100 | 131,216→128,828 | 987,136→987,136 | 8.43→8.10 | 8.54→8.13 |
| 1,000 | 198,308→174,760 | 7,184,384→7,118,848 | 8.70→9.54 | 8.73→9.57 |
| 5,000 | 332,712→250,364 | 35,176,448→35,188,736 | 15.34→12.06 | 15.39→12.09 |
| 10,000 | 387,064→378,116 | 69,783,552→70,180,864 | 19.69→17.56 | 19.73→17.65 |

10k DB 体积约69.78→70.18MB，未通过破坏原始历史降低空间。真实 Hono 四规模八路径 HTTP body 大小相同，全部仍无原始累计 JSON 读取（0→0）。10k 前翻3.63→4.44ms、后翻3.13→3.67ms、全局搜索11→11.09ms、精确 locate3.31→3.04ms、独立结果2.96→3.31ms、附件10.11→8.31ms，存在正常测量波动，不隐瞒增量。

| 原始消息数 | Chromium 首见 ms | 前翻 ms | 搜索结果 ms | 旧消息定位 ms | 初始 API bytes | 锚点误差 px |
|---:|---:|---:|---:|---:|---:|---:|
| 100 | 254.37→287.50 | 139.22→139.47 | 246.85→346.80 | 113.23→90.94 | 21,135（相同） | -0.44→-0.44 |
| 1,000 | 247.23→239.45 | 139.33→138.73 | 340.98→339.64 | 164.82→137.52 | 22,552（相同） | 0.06→0.06 |
| 5,000 | 262.68→275.44 | 138.63→152.43 | 341.01→354.96 | 162.29→158.03 | 23,983（相同） | 0.06→0.06 |
| 10,000 | 290.16→342.09 | 138.69→164.76 | 363.16→370.85 | 158.49→215.11 | 24,851（相同） | 0.06→0.06 |

初始50条记录、消息区1043 DOM、6 API/25总请求不变，10k 滚动 P95 17.70→17.20ms。真实 UI 功能、锚点和传输语义不回归，但最终10k浏览器首见及定位慢于该次基线；不将读侧波动冒称整体提速，也不选择第一次实验更好单项掩盖最终结果。本次目标是权威写入成本，真实 SQLite 写侧改善已证明。

## 4. 阶段 3：依赖告警与公网 HTML 解析

详细依赖可达性、官方公告、实测边界见 [v11-hardening-web-fetch.md](v11-hardening-web-fetch.md)。真实基线审计 exit1，6条（2 high、4 moderate、0 critical），全部集中 linkedom@0.18.15 → htmlparser2@10.1.0 → domutils@3.2.2。未发现公告所涉及的6个 API 在业务路径直接调用，但真实本地合成10KiB内嵌套正文深度20/300/900的主线程耗时约18/316/4631ms，已证明同步解析阻塞真实可达；这不是六个具体漏洞的复现或线上攻击。

最小锁定：保留直接依赖 linkedom@0.18.15、AI SDK 等原版本，仅在 pnpm-workspace.yaml 使用定向 override `linkedom@0.18.15>htmlparser2: 12.0.0`。旧 htmlparser2 10.1.0、domutils 3.2.2、domhandler 5.0.3、dom-serializer 2.0.0、domelementtype 2.3.0、entities 4.5.0/7.0.1 从锁图删除；新增 htmlparser2 12.0.0 和 entities 8.1.0，复用已存在现代 domutils 4.1.2 及对应 modern DOM 依赖。未单独强升不兼容 DOM 主版本，未改变其他直接依赖。**override 超出 linkedom 上游 ^10.1.0 声明，当前经实际 Parser 业务契约测试通过，不等于上游官方承诺。** 后续 linkedom 更新应重新评估并移除多余 override。

| 安全事项 | 实际结果与边界 |
|---|---|
| 生产依赖审计 | 6→0，pnpm audit --prod --json 实际 exit0（467 production、18 optional、总485） |
| 全部依赖审计 | 6→0，pnpm audit --json 实际 exit0（总752 条、267 dev、133 optional；统计口径可重叠） |
| 公网读取授权/SSRF | 真实既有公网 DNS 判断、固定 dispatcher 地址、逐跳重核验、HTTP(S)和端口等限制、四次重定向、实际1MiB正文上限保持；真实测试通过 |
| HTML / XHTML 解析 | 原生 Node.js 可终止 Worker，正常 HTML、实体、相对链接、未闭合段落、安全过滤真实验证；纯文本/Markdown 仍原路径 |
| 执行容量 | 整体15秒、Worker5秒、同进程最多2个活动 Worker且退出后释放、忙时拒绝；二次 DOM 深度96/节点20000；固定安全错误，真实 timeout/abort/后续正常请求测试 |
| 内存 | V8 老生代96MiB、新生代16MiB；**不是总 RSS 限额、OS 隔离或抗所有 DoS 承诺**，主线程仍处理有界响应，调度与终止可能超出标称墙钟时间 |
| 最低 Node | Node22.18.0 实际官方包校验 + 17/17 真实 web-tools 测试含 native TS Worker，无须提高 engines；当前22.23.2 同一专项17/17 |
| 全量阶段回归 | Node22.23.2 冻结安装、format、TypeScript、Lint、48文件/180测试、生产构建均实际通过 |
| 模型与预览 | 无付费模型或真实公网恶意测试；独立文档 Worker、浏览器 inert HTML/SVG 安全预览、现有 SSRF 和权限链不变 |

审计零告警仅是测试时间已知公告结果，不是无漏洞承诺。官方修复版本证据与 6 条 advisory 链接见上述专报。生产入口仍 pnpm start（原生 TS），编译输出真实抽取验证使用临时正确 workspace 依赖链接后删除，**不承诺 standalone dist 部署**。真实公网任意网站、业务页面兼容和复杂外部风险属于 manual/not_tested。

## 5. 阶段 4 最终验收

| 检查 | 最终实测 |
|---|---|
| frozen lockfile 安装 | **verified**：Node22.23.2/pnpm11.25.0，`CI=true pnpm install --frozen-lockfile` exit0，依赖锁与分阶段定向修改一致 |
| format / 两套 TypeScript / Lint / Vitest / 生产构建（pnpm check） | **verified**：225文件格式，48测试文件 /180/180，TS/Lint/构建全部 exit0 |
| 确定性 Agent Eval（pnpm eval） | **verified**：9/9 本地 fixture/实际 HTTP及真实子进程，不代表真实模型质量 |
| 真实 Chromium E2E（含精确等待 Composer 光标位置） | **verified**：60/60（2.6分钟）；同一浏览器实际光标专项连续三轮15/15（23.1秒），正确位置仍为3 |
| 最低 Node22.18.0：web-tools 及既有运行兼容 | 阶段3真实 Node22.18.0 专项17/17，阶段3 CI 兼容矩阵6/6 通过；最终 PR checks 以实际结果为准 |
| 依赖审计全部/生产 | **verified**：最终 audit prod/all 均 exit0、0 advisories（485/752 total） |
| 实际 CLI 和 Hono 生产入口/start/重启 | **verified**：真实 pnpm chat help、连续两轮、history；真实 pnpm start 两次，health/HTML/CSP/assets/settings/SSE、异 Origin403，已提交 schema2 raw4/runs2/view4、实际内部前缀数量0/2，不对外公开证明，重启复读两轮；HTML Worker本地合成 fetchWeb/过滤/SSRF也通过，不声称实际公网或Hono工具路径 |
| 桌面/平板/移动、Light/Dark 真截图 | **verified**：102 张实际最终 Chromium 截图，1440/1280、768×1024/1024×768、390/375 明暗及按需面板真实状态；另附合成 PDF/DOCX/XLSX实物 |
| 性能：实际 write/SQL/browser/diagnostic | 阶段2最终四规模×3已真实测量；阶段3仅改变HTML工具/依赖，阶段4仅文档和实际UI测试等待，不改历史性能路径；保持原结果及波动，不重复声称一次额外真实读写基准。最终既有确定性缓存基准7变体×8场景56/56（MockLanguageModelV4，无网络） |
| Linux 严格正向与普通负向 | 阶段1实际正向13项 verified；最终云严格命令按预期 exit1，真实启动失败、fail-closed verified，CPU/memory/PID unsupported、其他未测试；最终 PR 再独立运行严格 job |
| GitHub PR、兼容矩阵 CI | 最终独立分支/PR checks 以实际 GitHub Actions 为准，不自行合并 |

本轮不运行自动化商业模型 eval:live、不发布 Release、不合并 PR。用户自身模型与授权、具体项目脚本、宿主条件、未支持的完整沙箱资源配额均须后续独立判断。

## 6. Git 提交、CI 与证据索引

本地验收树与 GitHub 实际推送树一致（connector 创建提交时 metadata/parent 不同，SHA 不同，完整 tree 已核对），其映射如下：

| 阶段 | 本地提交 | GitHub 实际提交 |
|---|---|---|
| 0 | `a31fb0f87873a6d3b0dbdd690839b54b0e63a719` | [d06d2da6385ff2b0803245f3f2c2b3386117b3e8](https://github.com/oyjt/agent-workbench/commit/d06d2da6385ff2b0803245f3f2c2b3386117b3e8) |
| 1 | `e91656fe11165e5dbec3b28cad90ac79789ea06f` | [24308a07f20574d52c3fc2395f93415694a28aaf](https://github.com/oyjt/agent-workbench/commit/24308a07f20574d52c3fc2395f93415694a28aaf) |
| 1 独立正向证据记录 | `22442d7ff145aac3d982210acf74267138f60720` | [e07df7ead64b80d36b6b55eb770ce6dd065ac83e](https://github.com/oyjt/agent-workbench/commit/e07df7ead64b80d36b6b55eb770ce6dd065ac83e) |
| 2 | `d0af61b2518830b9e3c5e00aaa7b9eaddd3f2519` | [4010fcf0f648a94b6295e59ca885a684a2cf311e](https://github.com/oyjt/agent-workbench/commit/4010fcf0f648a94b6295e59ca885a684a2cf311e) |
| 3 | `298d792e2c8470e06b7d6c3c8b9d5efde9073a10` | [16578d458591843714072a71a9246f6490f47304](https://github.com/oyjt/agent-workbench/commit/16578d458591843714072a71a9246f6490f47304) |
| 4 | 本报告所在提交 | [独立分支最终代码](https://github.com/oyjt/agent-workbench/tree/feature/v11-hardening)，最终实际 head 及 CI 由外部交付明确 |

CI 证据：阶段1普通兼容[52279408539](https://github.com/oyjt/agent-workbench/actions/runs/52279408539) 6/6；独立严格诊断[52279408742/job161675667561](https://github.com/oyjt/agent-workbench/actions/runs/52279408742/job/161675667561) 真实 strict step 与 2/2测试通过；阶段2 [52282326484](https://github.com/oyjt/agent-workbench/actions/runs/52282326484) 6/6；阶段3 [52283370057](https://github.com/oyjt/agent-workbench/actions/runs/52283370057) 6/6 成功；阶段4 首版 push [52284407344/job161692226593](https://github.com/oyjt/agent-workbench/actions/runs/52284407344/job/161692226593) 的 Node22.23.2 实际 10k differential fixture 遇默认5秒测试预算超时（该文件6450ms、179/180），保留日志。该测试验证真实等价/安全性而非性能 SLA（四规模实际性能独立测量）；只对该大型用例设置30秒测试预算，不改变任何断言、测试规模或生产逻辑。PR 后续独立严格 [52285322320/job161695277362](https://github.com/oyjt/agent-workbench/actions/runs/52285322320/job/161695277362) 的实际矩阵13项 verified、断言2/2，却由合成 TCP listener 未处理 ECONNRESET 导致 Vitest exit1。原因是 Bash 宿主正对照打开 socket 后立即退出，改为真实读取并核对完整 marker，同时记录并断言 listener 无错误，不改变生产隔离和其他安全断言。最终修正 [分支 Actions](https://github.com/oyjt/agent-workbench/actions?query=branch%3Afeature%2Fv11-hardening) 以最终实际 push/PR 结果为准。

实际日志、JSON性能记录及截图通过独立证据包递交，不提交临时 DB 或大型图片进仓库：

- 0：awb-v11-hardening-baseline-install.log / baseline-check.log / baseline-e2e.log / baseline-cursor-retry.log（完整文件名均以 awb-v11-hardening- 开头）。
- 1：awb-v11-hardening-stage1-strict.json/.log、.json.filesystem.json；严格正向 runner 日志与矩阵 artifact（见上述真实 job）。
- 2：awb-v11-hardening-before-{write,sql,browser,write-sql}.json/.log、awb-v11-hardening-after-{write,sql,browser,write-sql}.json/.log、第一次优化实验 .initial 文件；独立 diagnostic-only 脚本；stage2-focused/check/e2e.log；真实 history-load-earlier.png、history-paged.png（合成历史 fixture）。
- 3：生产/完整 pnpm audit JSON、Node22.18.0与22.23.2真实 web-tools 测试与完整 check 日志，详见阶段专报；依赖变更可从真实锁文件提交逐条复核。
- 4：awb-v11-hardening-final-{install,check,eval,cursor,e2e,isolation}.log、final-{audit-prod,audit-all,isolation,cache-benchmark}.json、final-cache-benchmark.log、stage4-{cli,production}.log；最终真实截图及合成实物单独证据包。

## 7. 结论与仍需人工验证的限制

阶段 0–4 完成独立设计、实施、实际测量/回归与阶段提交。Linux 正向证据已从全平台未证实提升到指定可信 runner 13项实际验证；10k 写入边界明显改善；真实可达 HTML 同步阻塞转至受控 Worker，当前已知依赖告警6→0。本地全量结果与远端实际 CI 分开记录。

剩余边界明确：现有 SQLite 完整原始 JSON 持久化仍有 O(n) 成本，写侧快路径不是复杂增量模型历史；10k UI 计时个别指标较慢；OS 公网和硬资源限额未验证/未支持，非 Linux 生产隔离仍不支持；本地 SQLite、宿主管理员和已认可项目程序必须可信；Worker V8 heap 不是完整进程 RSS 或通用安全隔离；定向跨主版本 override 需要随上游更新复核。上述不以删改用户数据、扩大权限或额外框架换取指标。完成阶段4后停止，独立 PR 等待用户确认，不自行合并、不发布 Release。
