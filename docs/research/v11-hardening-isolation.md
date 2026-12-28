# v1.1 加固阶段 1：Linux 隔离正向验收

## 范围与验收状态

本阶段不改变生产 `bubblewrap` 安全策略、启动方式或宿主机配置，不新增依赖。原普通回归继续在不可用的环境验证**拒绝执行、禁止回退宿主**。新增严格验收入口：

```bash
# 仅 Linux、已由可信管理员准备好原生系统 bwrap、普通用户执行。
# 可选 JSON 报告路径（应是自己可写的临时目录）。
AW_ISOLATION_MATRIX_FILE=/tmp/awb-isolation-strict.json pnpm isolation:verify
```

严格模式成功须实际验证启动、六种 namespace、项目内文件的读写、合成项目外文件和 HOME 的隔离、合成环境变量清除、有真实宿主 loopback 正对照的隔离拒绝、背景子进程、超时和 AbortSignal 取消后的子进程清理，以及启动失败不回退。不能启动时仍记录 fail-closed，但严格验收返回非零。单项失败即记录该项 failed，其余未触及的项目不宣称通过；日志和 JSON 在断言失败时仍输出，报告文件缺失也不得推断成功。

应用本身未部署 cgroup CPU、内存和 PID 整树硬配额，矩阵明确为 unsupported；现有并发数、输出大小和墙钟超时不是这些 OS 配额。公共网络没有实际访问测试，只验证本机合成 TCP listener，故 publicNetwork 为 not_tested。严格命令的成功意味着上述指定边界的实际测试通过，**不等同于完整的资源配额/任意工作负载安全认证**。

## 可信环境、固定版本与 CI

云 Linux 6.18.64 的系统 bwrap 0.12.0 不满足 root 所有权（uid/gid 65534），前次实际启动同一 namespace 组合也遇到 NETLINK_ROUTE 权限拒绝。此前 [PR #16 实际 CI 日志](https://github.com/oyjt/agent-workbench/actions/runs/52274825796/job/161660390884) 为 Ubuntu 26.04 标准镜像，低于保守要求的 0.12.0；启动失败且负向验证通过。保持这些限制，不降低阈值。

新增独立、非必需的 `Linux isolation positive evidence` GitHub Actions 诊断，在官方 `ubuntu-22.04` 一次性 runner 上：

1. 仅来自官方系统 apt 的编译依赖。
2. 下载 [官方 Bubblewrap 0.12.0 发布源码](https://github.com/containers/bubblewrap/releases/tag/v0.12.0)，发布标签由维护者签名、GitHub 显示 Verified，所指提交为 `2a76602a8c71f36c1527cf9fc3417d9149822e0c`。固定的 [官方 release API 资产 SHA-256](https://api.github.com/repos/containers/bubblewrap/releases/tags/v0.12.0) 为 `9760d007363e3abba7c747489910f9f82d9fca53ba3bd3282e396fa3c97a3314`；先比对固定值，再解包，不执行远程安装脚本。CI 验证固定资产摘要，并不声称在 runner 上独立进行了 GPG 信任链验证。
3. 非 root Meson/Ninja 构建，禁止获取 Meson 子项目；仅使用正常一次性 runner 权限将该已验证源码的唯一构建产物安装到固定系统路径，root 所有、0755、非 setuid，无额外能力设置。应用与测试仍以普通用户运行，不能修改 AppArmor、内核、userns、容器权限；不在用户电脑或云开发机进行任何上述安装。
4. 运行真实严格测试。独立诊断任务配置不阻塞常规 CI，严格步骤未通过、报告缺失或任一 requiredChecks 未 verified 即仍为未验收。无论失败成功均尽量保留实际矩阵日志与 JSON artifact。

固定 0.12.0 是 [CVE-2026-87766 官方修复版本](https://github.com/containers/bubblewrap/security/advisories/GHSA-pxhw-h44j-8pfx)，并移除了 setuid 构建；当前官网新版本 0.13.1 含其他正常修复。固定最低版本用来验证项目已经明确要求的兼容基线，而非推荐长期停留旧版本。正式部署继续由可信系统维护方选择经安全更新的版本。

[GitHub 官方 runner 列表](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) 没有标准 Fedora 44/Ubuntu 26.10 标签。系统管理员可自行在满足条件的正常 Linux 主机使用发行版签名的 0.12.0+ 包；不得为求测试通过而修改安全策略。原 macOS/Windows 生产支持状态不变。

本阶段没有足够证据时，正向验收保持 BLOCKED；不得将严格诊断是否启动、普通 CI 是否通过与实际 OS 边界通过混为一谈。

## 真实本地结果（当前云 Linux）

Node.js 22.23.2；格式化、针对该测试的 oxlint、全项目 TypeScript 类型检查通过。普通 `vitest run tests/os-isolation.test.ts` 为 2/2、exit 0；严格 `pnpm isolation:verify` 为 1/2（预期严格验收失败）、exit 1，真实 JSON 已生成。

| 项目 | 结果 |
| --- | --- |
| 合成 host 文件、TCP、环境变量正对照 | verified |
| 实际 bwrap 启动 | failed：二进制不满足 root 所有、非 setuid、非组/其他用户可写要求 |
| 项目 FS/环境/namespace/HOME、loopback 拒绝、背景子进程、超时/取消清理 | not_tested：未进入隔离命令 |
| 启动失败拒绝执行、不回退宿主 | verified |
| 项目扫描拒绝硬链接/FIFO | verified |
| Unix socket 元数据 fixture | unsupported（当前环境创建 socket 不可用） |
| CPU、内存、PID 硬限制 | unsupported（项目未实现） |
| 公共网络 | not_tested |

对照 [0.13.0 官方发布](https://github.com/containers/bubblewrap/releases/tag/v0.13.0)、[0.13.1 官方发布](https://github.com/containers/bubblewrap/releases/tag/v0.13.1) 与 [当前官方安全公告列表](https://github.com/containers/bubblewrap/security/advisories)：未发现新的已公布高危公告影响已修复的 0.12.0；后续版本有 mount_setattr 实现和正常 bug 修复。此次 CI 保留已校验的最低版本，不能据此保证未来无新漏洞；严格正向结果依赖新工作流真实运行。

## 实际 GitHub 正向证据（已通过明确边界）

独立临时官方 Ubuntu22.04 [实际 job 161675667561](https://github.com/oyjt/agent-workbench/actions/runs/52279408742/job/161675667561)，对应提交 `24308a07f20574d52c3fc2395f93415694a28aaf`。固定官方源码 SHA-256 验证、非 root 编译、临时 runner 内安装步骤全部成功；实际系统 Bubblewrap 0.12.0 `uid=0 gid=0 mode=755`。**严格验收步骤真实 success，2/2 测试通过**，不是依赖 job 的 continue-on-error 结论。实际矩阵：

- verified：hostControl、environmentHostControl、bashLoopbackControl、startup、filesystem、environment、namespaces、syntheticHome、loopback、backgroundCleanup、timeoutTree、cancelTree、failClosed。
- not_tested：publicNetwork（未访问实际公网目标）。
- unsupported：cpuLimit、memoryLimit、pidLimit（当前应用没有 OS 整树硬配额，并非通过）。

这首次验证满足原安全条件的 Linux 宿主可正常启用现有生产 Bubblewrap 路径及上述明确边界。测试未修改内核/AppArmor/userns 安全策略，未访问真实用户数据。其他运行环境仍独立受实际启动门槛约束，不能由本次 runner 推定任意生产部署可用，更不能宣称完整隔离、无限制资源攻击防护或公网验证。云开发机和普通 CI 不符合前置条件时仍 fail-closed。
