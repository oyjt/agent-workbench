# Runtime Refinement E：保留真实任务入口，消除重复提醒

基线 main `ddbfad284b97c83d850dc50d0be129906c37d31d`，阶段 D 已合并且普通及严格 Linux 独立 main CI 4/4。遵循用户已确认的 Final V3、React/Radix、Streamdown。没有新增任务引擎、调度器、依赖、协议、SQLite 格式、权限或自动执行；不改原有 UI 架构。

## 真实缺口和最小措施

- 真实新临时 SQLite 初始 pulse `running=0, approval=0, attention=0, finished=0`，旧版仍常驻侧栏任务中心；首次真实 pulse 请求失败没有“待更新”。当前仅有实际活动/待审批/需核实/读取失败时显示同一侧栏入口，状态不明不伪装闲置，需核实定位原有对应筛选，空闲可由 Composer + 或 /tasks 主动访问完整历史与真实任务列表。
- 真实同一会话完成 Run 且正文已显示、连续2次真实 completed pulse，旧版仍弹出“有任务已完成”。仅在可见标签和实际当前 Run ID 确切匹配时抑制普通完成重复提醒；观察和去重仍发生，切会话后不重放。没有可靠当前 ID、隐藏标签、其他会话、后台 Job、审批、异常继续按真实状态提醒；原系统通知仍仅用户主动授权，通知文本不含会话名/正文/路径。
- 保留实际任务索引、最多100采样、截断下界、失败退避，以及现有审批定位、会话守卫和状态读取；不把缓存/样本当全库状态、不自动批准或重放。
- D 一次实际 @ 文件引用光标期望3实际6，当前 D 原断言重复5/5、独立 C 15/15未稳定复现，不能声称唯一根因已经证实。但旧 controlled textarea set state 后单次 requestAnimationFrame 与原生 selectionchange/React SelectEvent 之间存在具体顺序缺陷：DOM 临时移动到末尾可能使 onSelect 增加交互版本并取消待恢复，或者 frame 尚未得到新 DOM value。最小以 layout effect 在正确的 controlled DOM commit 后消费一次受会话、实际草稿、交互和 DOM 文本约束的光标恢复；保持既有取消/输入/选区/IME/迟到请求保护，不放宽原断言。

## 实际 Markdown 渲染复核（不更换渲染器）

在现有真实本地 HTTP Provider SSE fixture 中，真实输出中文列表、表格与未闭合代码围栏后暂停1.5秒，再继续公式、Mermaid和安全图片占位。实际 Chromium 观察到未闭合时已显示正文和高亮代码，主按钮为停止，公式未到达；最终完整显示表、代码、公式和图，正文不重复、远程图片/原生HTML不产生目标网络请求、无页面错误，刷新主题和历史保留。仅扩展原 E2E（目标1/1），没有改变 Streamdown 实现或生产数据。

## 长历史实测（不新增虚拟列表）

沿用已存在的 history-benchmark.ts，独立精确 D baseline checkout，Node22.23.2 / SQLite3.51.3 / 同 Chromium 158.0.8127.0、1440×900，隔离合成数据库与本地服务，100/1000/5000/10000原始消息分别3次全新 browser context，实际首屏、API传输、DOM、滚动48帧与分页锚点。无模型调用，不能将合成一次本机时间当各设备保证；未对实时不合作模型/真实付费端点进行性能测试。E 不重复实现历史投影、虚拟列表或降级 Markdown。

| 原始消息 | 首条可视(ms) 中位，前→后 | 初始API字节，前→后 | 初始请求数 / 可视条目 / 消息DOM | 滚动帧P95(ms) 中位，前→后 | 分页锚点最大误差(px)，前→后 |
|---|---:|---:|---:|---:|---:|
| 100 | 336.48→316.04 | 21135→21135 | 25/50/1087 不变 | 17.2→17.1 | 0.13→0.13 |
| 1000 | 313.92→316.28 | 22552→22552 | 25/50/1087 不变 | 17.4→17.1 | 0.37→0.37 |
| 5000 | 326.02→317.41 | 23983→23983 | 25/50/1087 不变 | 17.3→18.1 | 0.37→0.37 |
| 10000 | 304.15→319.49 | 24851→24851 | 25/50/1087 不变 | 17.0→17.3 | 0.37→0.37 |

全部12+12样本实测；after 是同 D 基线 checkout 上本轮冻结源码实际构建，Git HEAD显示 D（推送前），apps/tests 二进制 diff SHA256 `f6a3ea641941b1d79f912c3ec1f84ad4661f0676b5f32c6e008551a45d777904`。原始 JSON 和日志随证据提供。10k首屏本次后测增加15.34ms，5000项滚动P95增加0.8ms，其他指标相近或略改善；不把本机波动当性能提升或回归定论。所有可视条目、实际请求与字节数相同，锚点稳定：没有实证支持增加虚拟列表或替换现有历史分页。没有测量几十页同时高频流式更新时的设备上限。

## 聚焦实测

- 涉及真实状态读取/通知的两个现有 Core/单元文件8/8；独立真 Chromium 聚焦10/10（45.1秒），包含当前 Run 结束不重复通知、同会话真实后台 check Job 完成仍通知、另一会话实际完成通知、待审批、首次脉搏断线/恢复、移动深色拒绝浏览器授权后的页面提醒、真实工作区文件引用版本失效队列、原5项 Composer 测试。
- 原 @ 光标选择重复5次5/5（11.3s），原精确 selectionStart=3 不变；全部截图为真实 Chromium 合成 fixture，不涉及用户历史或真实模型费用。

## 最终完整验收

| 本地完整验收 | 结果 |
|---|---|
| Node / pnpm / frozen | 22.23.2 / 11.25.0，冻结安装通过，不改依赖、锁、schema2 |
| pnpm check | format/typecheck/lint/test/build全绿；46文件224项 |
| pnpm eval | 9/9本地确定性合成 |
| pnpm test:e2e | 63/63真实 Chromium/Hono/SQLite（新增实际首次状态请求失败/恢复1项；既有用例扩展，不放宽其他测试） |
| 真实截图、性能原始数据 | 同会话/跨会话/后台 Job/审批/状态失败与恢复、深色手机、实际 Markdown中间态及最终，4规模前后各3样本 |

Git 精确 push/PR 与独立 main CI 结果随最终交付提供。

### 合并后 CI 的补充验收

E #31 初始 push/PR 6/6成功并合并至 `16315f2b2952cf61d23827d3fa154dc7be437c10`。独立 main [CI 52783204666](https://github.com/oyjt/agent-workbench/actions/runs/52783204666) 的24.x真实浏览器移动端权限拒绝检查失败（62/63），其他矩阵通过。未把分支绿灯当作 main 已绿，也未放宽测试。

真实 Chromium 158 loopback CDP 探针：目标 Playwright 隔离 browserContextId 存在；本地 headless 默认 Notification.permission=denied 但原生 Permissions API state=prompt；之前 Browser.setPermission 不指定 context 仍 prompt；显式设置实际 context ID 后 state=denied 且刷新仍 denied。因此原测试不能可靠证明真正当前上下文被拒绝。只补既有测试 fixture：Target.getTargetInfo 获取真实 browserContextId，在实际同源只读脉搏页核实 Notification.permission 和 Permissions API 均 denied，再进入工作台。保留原实际界面拒绝状态、页面内跨会话完成提醒、深色移动布局的全部严格断言；不伪造浏览器授权、不改生产通知hook或协议。真实定向通知3/3，拒绝权限重复5/5，核心相关8/8，格式/Lint/类型/Web构建通过。补充全量回归及独立PR/合并证据随交付记录。

补充源码最终本机完整 `pnpm check`（46文件224/224、format/typecheck/lint/build）绿，`pnpm eval` 9/9，实 Chromium `pnpm test:e2e` 63/63，原断言及新增真实授权检查均通过。生产代码、配置与锁文件未变化。
