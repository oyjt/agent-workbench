# Agent Workbench v1.0.0 P0 增量验收

## 基线和范围

实施前核实 main `7eb3116f615f34383d82e17f8a9fa7e52e831c1d`（PR #13 已合并）、README、DESIGN、AGENTS、v0.9 P0/P1 报告及源码，未回退其功能。保留 Final v1.0 UI、React/Tailwind/shadcn/ui/Streamdown、Hono、SQLite、AI SDK 7.1.20 ToolLoopAgent 与原有安全/持久化机制。无迁移、备份、恢复旧数据库、Workflow、账户系统、在线 IDE、PPTX 或新状态管理框架；不覆盖旧数据目录。该开发分支仅交付 P0，未发布 Release 或启动 P1。

基线实际 Node 22.23.2/SQLite 3.51.3/pnpm 11.25.0/Chromium 158.0.8127.0：`pnpm check` 32 个文件、103 项；Chromium 31 项（55.9s）；`pnpm eval` 4/4；cache benchmark 56/56。所有供应商调用均为 SDK Mock 或本地环回 HTTP fixture，数据及生成文件是合成样例；无真实付费模型请求。用户主动评测/诊断功能自身已实现并验证授权边界。

## 逐项实施与验收

A–F 独立实现、测试及提交；G 完整清洁安装、回归、性能与文档。下列 SHA 对应 GitHub 使用的精确文件树：

| 阶段 | 验收结果及边界 | 提交 |
| --- | --- | --- |
| A Agent Eval | 4 个原有测试扩大为 9 项；实际 SDK、原生搜索 HTTP 来源/off、真实 PDF/DOCX/XLSX 解析、审批后的真实代码差异、计划与检查点、真实子进程崩溃未知 effect 防重放。真实评测单独 opt-in、合成工作区、无真实付费调用。 | `b3ee850` |
| B Provider 诊断 | 现有模型卡片，手动确认启用；基础、流、工具、Reasoning、Vision、Structured、原生搜索与 Usage。声明/本次证据/未知分离，不靠模型名；固定试题、无本地工具执行、无密钥响应。专项测试 5/5、Chromium 1/1。 | `122a3db` |
| C 手动 Compact | 只替换已完成大型普通工具结果为可访问归档，用户/助手文字、决定、审批、effect、原始 Run 及历史不变；失败原子回滚；权限/执行状态拦截，默认关闭自动压缩。专项 12/12、Chromium 4/4。 | `bcf95b2` |
| D 执行中消息 | 当前页最多 6 条，保留附件及选项，编辑和取消；实际 Run ID/完成状态及事务 CAS；审批、停机、恢复、未知结果、编辑过程阻断自动领取；断网人工核实，不注入在途工具链。专项 13/13，4 个新增 Chromium 场景均通过（顺序、审批回答、停止补充、编辑/断网）。 | `b2a6998` |
| E Artifacts | 现有右侧文件面板，HTML/SVG 仅静态白名单重建、受控内嵌 CSS、无权限 Sandbox iframe、拒绝网络 CSP、源码/全屏/原字节下载。实际 Chromium 检查无宿主/API/外网/本地文件、导航和弹窗，含移动端。任意 JS 无法证明执行隔离，因此禁用执行；独立 CSS 源码/下载。Vitest 9/9、Chromium 3/3。 | `79c9740` |
| F 真实文件生成 | 实际 document-generation Skill、SDK 人工审批、固定有界 Worker、独立 PDF/OOXML 解析验证、SQLite 真实 BLOB、正确 MIME/attachment/nosniff、metadata-only 输出、无需 Schema 迁移。真实 PDF/DOCX/XLSX 下载与内容/哈希、中文 PDF（配置字体）、字面公式、拒绝/未知 effect/重启与会话隔离。专项 12/12、Chromium 4/4。 | `d26bc3b` |
| G 完整回归 | 收紧真实 Eval 预算与禁止能力检查，严格数字 rubric 与用量 coverage；旧 Skill 测试新增真实文档 Skill 校验，保留原安全断言。类型、Lint、构建、完整测试、性能和真实入口，版本元数据 1.0.0，未发布。 | 本报告所在提交 |

## 完整回归

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm eval
pnpm benchmark
pnpm test:e2e
pnpm chat --session smoke --prompt '回答版本测试'
pnpm chat --session smoke --history
pnpm start
```

本地实际冻结安装使用隔离 checkout/CI mode，19.4s；不是修改用户机器。格式、类型、Lint、Vitest 35 文件 / 120 项及生产构建通过。首次全量浏览器 38/39 通过，唯一失败为 F 新增合法 Skill 后旧无作用域 locator 匹配两条，并非生产接口回归；G 已改为按真实技能各自校验与预览，仍保留无效技能和脚本不执行断言。**最终完整重跑 Chromium 39/39（1.5m），格式/类型/Lint/Vitest 35 文件 120/120、构建和 Eval 9/9 全部通过。**

实际启动以独立临时数据目录与本地合成模型服务验证：`pnpm chat` exit 0 返回“回答版本 1”，独立 `--history` exit 0 读取保持的 user/assistant 历史；`pnpm start` 获得 HTTP `/health` 200 `{ok:true}`、`/` 200、`/api/models` 200，后主动终止并清理。未访问用户数据库或工作区。

覆盖真实审批/拒绝、停止、并发、旧 Run CAS、防注入、真实子进程崩溃恢复、工具账本、版本、已提交历史、MCP/Skills、文件修改、SSRF、分页锚点、多模型配置、记忆、预设及浏览器安全。服务端执行隔离仍遵循 Bubblewrap 自检失败即关闭，不自动回退宿主信任执行；单独真实 `tests/policy.test.ts` 2/2：当前平台 Bubblewrap 自检失败且未启动任何宿主命令，明确故障关闭；未验证此机器成功 OS 隔离。

真实页面证据由同一 E2E fixture 获取，包括 1440×900、1280×800、390×844、375×812，Neutral 明暗、主页、普通聊天、Agent Run/Plan、上下文估算未知/超限/Compact、设置诊断、搜索、真实待发送队列及审批、HTML/SVG 与全屏、真实三种二进制产物。截图和实物作为单独验收附件交付，不提交临时截图、数据库或日志入源码。

## Agent Eval 对比

| 项目 | 原 main | P0 后 |
| --- | ---: | ---: |
| 确定性 eval 任务 | 4/4 | 9/9 |
| 用量、耗时与安全断言 | 旧测试未逐项输出 | 每任务结构化调用/报告 Token/耗时/判定 |
| 真实付费模型评测 | 无独立入口 | 明确用户 opt-in，未运行实际付费请求 |

9/9 表示覆盖增加，不能解释为模型准确率提升。最终本地一轮已报告的 fixture 输入/输出 token 示例：时间工具 6/4、8 步限制 24/16、原生搜索 20/40、文件审批 6/4；独立进程异常无模型报告，null（不是 0）。真实评测负向测试实际连接本地 HTTP：未确认 0 请求；deny/preset 禁止场景 not-run、全局 off 不联网、输出 64，响应 142 不通过，42 通过；没有 usage 时总量 null、field coverage 0。详细 [P0-A 评测基线](agent-evaluation-v10.md)。

## 性能实测

同环境、同确定性 cache benchmark fixture，7 变体 × 8 场景前后均 56/56。所有调用数、模拟输入 token、模拟缓存前缀读取数完全相同：基线 42 / 333,517 / 267,880；组合 43 / 27,103 / 20,687；组合运行本地 203.6→207.9ms，单轮时延波动，不作供应商速度/费用结论。旧 compaction/combined 是保留的历史实验算法，非 v1.0 生产手动投影；无权读取归档则使用完整原始历史。C 实测真实已完成工具结果 15,895→838 字符，本地估算 3,986→241 token，不代表供应商计费或任意会话收益。

历史性能使用 exact 原 main 与完成 F 的正式生产代码各建立隔离 SQLite，本地 Chromium 1440×900，100/1000/5000 原始消息各三次（共18次），取三轮中位数。G 未修改历史投影或产品 UI，只改评测、版本元数据、验收与测试。

| 原始消息数量 | 首屏 ms 前→后 | 初始 API 字节 前=后 | 初始 API 请求/显示条目/DOM 前=后 | 滚动 p95 ms 前→后 | 加载更早 ms 前→后 | 锚点偏差 px 前=后 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 283.14→311.77 | 20,538 | 5/50/1043 | 17→18.8 | 138.84→149.59 | -0.44 |
| 1,000 | 297.80→289.20 | 21,814 | 5/50/1043 | 16.9→17.1 | 139.11→146.64 | 0.06 |
| 5,000 | 360.99→368.76 | 23,089 | 5/50/1043 | 16.9→18.1 | 187.62→174.10 | 0.06 |

全 HTTP 请求均 24 次；响应详情数据量未增加，稳定 50 条可视分页，服务器仍读取/构建完整安全投影后切片，不声称 SQLite 只查询50条。首屏与滚动局部变化混合、没有普遍加速，未观察到传输或 DOM 膨胀。原始 JSON 和日志单独附交付证据。

## 依赖与安全

- 仅为真实文件生成新增固定版本 `pdfkit@0.21.0`、`fontkit@3.1.1`、`docx@9.21.0`、`write-excel-file@4.1.23` 和开发类型 `@types/pdfkit@0.17.7`；50 个新增依赖记录，无原有版本替换；`fflate@0.8.4`；直接 `@types/node` 仍 `^22.0.0`，docx 自带间接 Node26 类型；实际支持矩阵保持 Node22.18/22.23.2/22.24/24/26，奇数已结束支持版本不承诺。Node22.23.2 是兼容性开发版本，安全部署仍遵循 [Node 兼容说明](../runtime/node-compatibility.md)。
- 实际在原 main 和新锁运行 `pnpm audit --prod --json`，均报告完全相同 6 项（2 high、4 moderate、0 critical），仅既有 linkedom→htmlparser2→domutils@3.2.2，修复版本 >=4.1.0；新增文件生成库未出现在审计告警路径。告警不是“漏洞不存在”。
- 官方高危告警 [GHSA-42h4-gpjh-8xhf](https://github.com/advisories/GHSA-42h4-gpjh-8xhf) 和 [GHSA-67qx-9g9r-35qr](https://github.com/advisories/GHSA-67qx-9g9r-35qr) 涉及特定 DOM 集合/Feed 处理资源耗尽；中危 [qx47-vpjg-465w](https://github.com/advisories/GHSA-qx47-vpjg-465w)、[f3vc-4w2g-4762](https://github.com/advisories/GHSA-f3vc-4w2g-4762)、[5pwf-qwq7-cwxj](https://github.com/advisories/GHSA-5pwf-qwq7-cwxj)、[pvqx-4ghw-x6gp](https://github.com/advisories/GHSA-pvqx-4ghw-x6gp) 涉及深嵌套遍历/文本及节点顺序。核源码：`packages/core/src/tools/web-fetch.ts` 旧接口调用 `linkedom.parseHTML`，linkedom 0.18.15 `esm/shared/parse-from-string.js` 使用 `htmlparser2.Parser`，未调用 `parseFeed/getFeed/DomUtils`；selector 使用 `esm/shared/matches.js` 自有 adapter，css-select 7 已锁修复的 domutils4.1.2。新 E 使用浏览器原生 inert template/CSSOM，F 固定生成/独立解析 Worker 无 linkedom 调用，不扩大原有路径。旧 Web Fetch 仍对公网恶意 HTML 使用有体积上限的同步 DOM 解析，复杂输入 CPU/栈风险不能排除；后续需独立隔离/升级及回归，不在本轮盲目跨 major 升级。建议高风险环境限制网页读取权限，使用已修补运行时。
- E 验证 hostile HTML/SVG 的脚本、事件、链接、iframe、form、meta refresh、资源 URL、外网/宿主 API、本地文件、弹窗均无执行与网络请求；空 sandbox 无 same-origin 权限，CSP default/script/connect/img/font/frame/object none，有限静态布局。任意 JS self-navigation 无法证明隔离，故源码/原始下载，不伪造“安全执行”。
- F 真实下载正确 MIME 与 attachment/nosniff/sandbox。独立验证 PDF 开头、Office ZIP/根内容和文本；额外签名防误写。实物用 `file` 识别 PDF 1.3/Office 2007+，`pdftotext` 确认识别英文及中文，`unzip -t` Office 无错；XLSX 公式样式输入保留 shared strings，不出现公式，DOCX 字样 `<script>` 被转义。工具输出及 JSON 元数据不含二进制，跨会话拒绝；人工批准前零写入，未知/取消后不自动重放。真实 Worker 资源限制不是 OS sandbox。

## 剩余问题与取舍

- 本轮真实付费模型未调用，只有用户显式配置且选择后才能评估商用模型质量、原生搜索实际能力、价格或 SLA；诊断失败/未知不等同不支持。无完整推理内容不能伪造 Reasoning。
- 压缩不丢用户/助手正文，不使用模型生成摘要；若历史以长文字为主、归档不可用或存在未完成任务，不能安全缩减则保留原数据或安全暂停。队列页内存不跨刷新持久化，不在其他页面、恢复或未知状态自动发送。
- 任意 HTML/JS 执行、独立 CSS 的任意页面目标、Office 文档原地编辑和复杂模板/宏/公式均未实现；中文 PDF 需要管理员显式配置支持字符的字体（本机 Noto CJK TTC 实测），没有字体则失败。XLSX/DOCX/PDF 生成定位为基础可交付格式，非完整 Office 引擎。
- 不宣称 OS 级隔离或外部副作用 exactly-once。遗留间接依赖告警如上，后续独立处理；不把已通过用例当通用安全认证。保持单侧栏、已有主题配置、权限、历史与数据范围。
- 本阶段结束暂停 P1；工作区文件浏览、Composer @ /、Memory 提议、MCP/Skills 安装、分支历史、全局提醒、产物版本等须另行确认，并非本次完成项。
