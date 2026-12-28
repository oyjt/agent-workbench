# v1.1 P0-F 执行环境隔离能力验证

## 范围与结论

命令仍由原 Workspace 固定 argv、Policy、SDK 审批及副作用账本运行，不创建第二套执行器。**本轮没有任何平台完成生产隔离全部正向验证。** Linux Bubblewrap 仅在具体宿主实际通过自检后才启用；当前 Linux 容器不能启用。macOS 和 Windows 生产 OS 隔离仍 unsupported。Worker、路径校验、信任命令及普通子进程不等于 OS Sandbox。

## Linux：代码与实测

- `workspace/isolation.ts`：明确要求独立 user、PID、网络、IPC、UTS 及 mount namespace，禁用后续 user namespace，禁止默认回退；保持独立 session、capability drop、环境清空、只读系统运行库、私有 HOME/tmp 与项目绑定。只有管理员 root 所有、非 setuid、非组/其他用户可写的系统 Bubblewrap 二进制，且上游版本至少 0.12.0，才进入启动流程。发行版较旧版本等价 backport 不自动推断；保守拒绝。安装和更新须由用户按可信发行版维护，本次未安装、改权限或改系统配置。
- `workspace/isolation-probe.ts`：启动前固定、离线的自检使用临时合成项目和外部 sentinel：内部真实读取/写入、外部合成文件读写拒绝、外部文件内容不变、环境中显式注入合成 marker 后经 bwrap clearenv 不可见、HOME/tmp 固定，逐个对比自身 namespace 标识。只有全部成功后才允许实际项目绑定自检。
- `Workspace.open/command`：检查真实项目根，拒绝广泛系统目录及包含宿主 HOME 的根；在隔离模式有界扫描目录（最多 100,000 项、64 层），拒绝特殊文件（套接字、FIFO、设备）、硬链接及子挂载，包括 mountinfo 中相同设备的 bind mount。普通符号链接不跟随，namespace 内核解析；现有内置文件读写仍禁止链接。需要注意 pnpm 或其它硬链接安装可能拒绝运行，必须由用户自行选择不使用硬链接的项目副本/依赖安装配置，不自动清理或降级。项目绑定为可读写，其内部文件（包括 .env 等）可被已批准项目脚本接触；只读绑定的系统运行库（例如 /usr 及其内部文件）同样可读，管理员不应将秘密存放于这些挂载内，不能把文件工具的秘密路径过滤当作沙箱内部数据保护。路径限制下仍按原 Policy 禁止无法安全细粒度约束的命令。假定本地管理员和同一项目的并发宿主进程可信；扫描不是抵抗恶意宿主并发变更的原子安全边界。
- `workspace/process.ts`：仍使用固定 argv、无 shell、64 KiB/路输出及超时/取消；补充直接子进程终止和 500ms 管道清理截止，避免普通宿主子进程逃离组后持有管道导致永久等待。它不证明已逃离宿主进程组的子进程死亡；结果仍未知、需原账本人工核实。既有每服务进程最多四个项目命令槽位不是 OS PID/cgroup 限额。

### 实际观测（Linux 6.18.64 x86_64, Bubblewrap 0.12.0）

初次使用新增严格 namespace flags 的固定合成自检实际启动失败：

`bwrap: loopback: Failed to create NETLINK_ROUTE socket: Operation not permitted`

已确认当前系统二进制 uid/gid 65534:65534（不是 root），最终的可信二进制所有权门槛也明确拒绝启动。没有修改权限、owner、系统配置或尝试绕过。当前环境既未进入隔离子进程，也未运行项目命令；实际宿主 loopback 正对照及合成环境变量子进程正对照成功，生产自检失败后真实项目未产生任何命令标记。只读根检查真实拒绝硬链接和 FIFO；普通符号链接不跟随；本地 Unix socket 创建本身 EPERM，不能据此声称验证了拒绝套接字的正向 Linux 能力。

| 能力 | 当前 Linux 观测 | 说明 |
|---|---|---|
| 管理员二进制检查及真实 namespace 启动 | failed | 当前云环境所有权不满足；前置实测 NETLINK 权限失败 |
| 隔离失败不回退宿主 | verified | 合成项目 marker 未出现 |
| 真实宿主本地 listener/合成 env/文件正对照 | verified | 仅临时合成数据 |
| 项目绑定内读取/写入，外部读写及合成 HOME 拒绝 | not_tested | 自检未启动；保留实际成功宿主上的测试分支 |
| 外部硬链接/FIFO 阻断 | verified | 实际临时文件元数据检查，不是成功运行的 OS 隔离 |
| Unix socket 边界 | unsupported | 此环境创建测试 socket 即 EPERM，未验证真实拒绝 |
| 子挂载边界 | not_tested | 未创建挂载或修改 OS 权限 |
| namespace 与合成环境隔离 | not_tested | 未进入沙箱进程 |
| 隔离内访问宿主环回 | not_tested | 宿主正对照通过；成功启动分支还有实际同 Bash redirection 正对照 |
| 公网访问 | not_tested | 不探测真实外部主机；未宣称公网拒绝已经实际验证 |
| 后台子进程/超时树清理/逃逸 | not_tested | 未进入沙箱，保留真实合成标记与 timeout 用例 |
| CPU/内存/PID 实际 OS 限制 | not_tested | 没有已验证 cgroup/Job Objects 或资源限制实现 |

现有 GitHub Actions Linux Node 版本矩阵通过 `pnpm check` 运行 `tests/os-isolation.test.ts`，是否成功启动由实际宿主决定，不以安装或运行测试成功代替隔离能力证据。CI 仅查询已存在的 Bubblewrap 版本，不自动安装或修改宿主设置；将正/负结果的真实结构化矩阵写入 runner 临时目录并打印。未生成时明确标记未执行。

真实专项 Vitest 4 文件 / 12 项通过（包括负向 fail-closed、现有路径/权限、真实固定命令、取消；并非全部 Linux OS 能力通过）。结构化矩阵由测试环境变量 AW_ISOLATION_MATRIX_FILE 指定输出，未写入用户真实数据；正向分支只在启动成功时测试合成本机文件、同一 loopback listener、后台 marker 及超时树。无法启动时不把未运行分支算作已验证。

官方 Bubblewrap [安全模型](https://github.com/containers/bubblewrap/security/policy) 说明隔离效果取决于调用方选项。实际版本 CVE-2026-87766 [官方修复公告](https://github.com/containers/bubblewrap/security/advisories/GHSA-pxhw-h44j-8pfx) 明确 0.12.0 已修复，旧 setuid 分支没有官方 backport；不进行漏洞利用测试。强制 namespace 及禁用嵌套 userns 参见 [上游手册](https://github.com/containers/bubblewrap/blob/main/bwrap.xml)。版本门槛不是未来漏洞检测或系统完整性证明，仍需管理员使用及时更新、可信的系统软件。

## macOS 可行性（已真实诊断，生产 unsupported）

连接 Mac 实测 macOS 14.1.1 arm64，存在系统 `/usr/bin/sandbox-exec` 和 `codesign`。仅在临时合成目录和本地监听器运行了最小诊断 profile（默认允许 + 对合成外部路径及网络拒绝），不是生产安全 profile：

| 独立观测 | 结果 |
|---|---|
| 宿主正对照读取；诊断启动/内部读取 | verified |
| 内部写入 | verified |
| 合成外部读取、写入拒绝，宿主 sentinel 不变 | verified |
| 宿主环回可达、诊断环境环回被拒绝 | verified |
| 合成环境变量隐藏 | failed（仍继承） |
| PID namespace/进程树清理、资源上限、真实公网、完整逃逸验证 | not_tested |

未访问真实 HOME、凭据，无安装、签名或权限配置变更，临时文件和监听器已移除。以上不能验证通用生产执行隔离。Apple 支持的 [App Sandbox](https://developer.apple.com/documentation/security/app-sandbox) 结合签名应用、entitlements、授权文件访问及 [保护用户数据](https://developer.apple.com/documentation/security/protecting-user-data-with-app-sandbox)；当前 Node 本地项目没有经审查、签名和测试的专用 helper，不能将现有诊断 profile 或普通进程当作可靠 sandbox。

## Windows 可行性（unsupported，未实测）

没有可用 Windows 环境。本轮没有创建原生执行器或尝试凭静态配置宣称支持。[Microsoft AppContainer 隔离](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation) 支持身份、文件、注册表与网络能力边界；[Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) 可管理进程树、时间、进程数和资源，并使用 kill-on-close。两者互补而非互相替代，需要受信任原生 helper、可信权限配置和真实 Windows 子进程/文件/网络测试。当前 Windows 工作区命令仍拒绝启动（原进程树终止未经验证）。文件系统、敏感数据、网络、环境、进程清理、CPU/内存/PID 限制均 not_tested。

## 保留边界

不自动从 Linux Bubblewrap 降级到普通宿主 shell。明确用户选择的 trusted 模式只是原有受信任本地命令，不是隔离：可能访问宿主数据、网络及启动不受组管理的子进程。MCP stdio、扩展及文档 Worker 也没有因此获得 OS sandbox。成功启动某个沙箱的代码退出并不等于用户任务通过，也不保证外部副作用 exactly-once。

### CI 条件探针与验收

GitHub Actions 每个 Linux 运行时矩阵均保留 `tests/os-isolation.test.ts`，固定系统二进制路径存在仍须通过真实所有权/版本/启动检测才执行正向边界测试；移除原 workflow 自动 apt 安装 Bubblewrap 的步骤，不改变 runner 权限或系统配置。`pnpm check` 写入 `RUNNER_TEMP` 内的合成隔离矩阵，CI 始终打印实际检测 JSON；报告缺失不得推定能力通过。Chromium 安装仍是原有测试依赖流程，与 Bubblewrap 验证无关。

实测验收：Node22.23.2 `pnpm check` exit 0，格式/TypeScript/Lint（零警告/错误）/生产构建、47 文件 172 测试全部通过；相关真实隔离及恢复专项 4 文件 12/12（矩阵的 failed/not_tested 是实际平台结论，不冒充已隔离）。生产 Web 构建真实 Chromium 项目测试与 Workbench 连续 11/11（26.1 秒），原显式 trusted 命令/后台任务/审批交互无回归，但不将其当作 OS Sandbox。原始证据 `awb-v11-f-macos-probe.log`、`awb-v11-f-linux-matrix.log`、`awb-v11-f-linux-check.log`、`awb-v11-F-e2e.log`。
