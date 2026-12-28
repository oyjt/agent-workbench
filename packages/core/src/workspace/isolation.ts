import { existsSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { lstat, opendir, realpath, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative, isAbsolute } from 'node:path'

export type CommandIsolation = 'trusted' | 'bubblewrap'
const systemRoots = [
  '/boot',
  '/dev',
  '/etc',
  '/proc',
  '/run',
  '/sys',
  '/usr',
  '/bin',
  '/sbin',
  '/lib',
  '/lib64',
  '/var/lib',
  '/var/log',
  '/var/cache',
  '/var/spool',
]

function within(parent: string, path: string) {
  const name = relative(parent, path)
  return name === '' || (!isAbsolute(name) && name !== '..' && !name.startsWith('../'))
}
/** 整个项目绑定可读写，不能将宿主套接字、特殊文件、外部硬链接或子挂载带进去。 */
export async function assertIsolatedProject(root: string, signal?: AbortSignal) {
  if (process.platform !== 'linux') throw Error('Bubblewrap 执行隔离仅支持 Linux')
  const canonical = await realpath(root)
  if (
    canonical !== root ||
    within(root, homedir()) ||
    systemRoots.some((p) => within(root, p) || within(p, root)) ||
    ['/tmp', '/var', '/var/tmp', '/home', '/root', '/workspace', '/mnt', '/media', '/opt'].includes(
      root
    )
  )
    throw Error('隔离工作区必须是明确项目目录')
  const initial = await lstat(root)
  if (!initial.isDirectory()) throw Error('隔离工作区必须是实际目录')
  let count = 0
  const visit = async (directory: string, depth: number): Promise<void> => {
    if (depth > 64) throw Error('隔离工作区目录深度超限')
    for await (const item of await opendir(directory)) {
      signal?.throwIfAborted()
      const name = item.name
      if (++count > 100000) throw Error('隔离工作区边界检查数量超限')
      const path = join(directory, name),
        info = await lstat(path)
      // 普通符号链接由 namespace 内核解析，不遍历链接目标；允许项目内常见的依赖链接。
      if (info.isSymbolicLink()) continue
      if (info.dev !== initial.dev) throw Error('隔离工作区不允许嵌套挂载')
      if (info.isDirectory()) await visit(path, depth + 1)
      else if (!info.isFile() || info.nlink !== 1) throw Error('隔离工作区不允许特殊文件或硬链接')
    }
  }
  await visit(root, 0)
  // 同文件系统 bind mount 可能共享 st_dev；读取自身 mountinfo 不读取宿主私密文件正文。
  const table = await readFile('/proc/self/mountinfo', 'utf8')
  for (const line of table.split('\n')) {
    const mount = line.split(' ')[4]
    if (!mount) continue
    const path = mount.replace(/\\([0-7]{3})/g, (_, octal: string) =>
      String.fromCharCode(parseInt(octal, 8))
    )
    if (path !== root && within(root, path)) throw Error('隔离工作区不允许嵌套挂载')
  }
}

function bubblewrapExecutable() {
  if (process.platform !== 'linux') throw Error('Bubblewrap 执行隔离仅支持 Linux')
  const executable = ['/usr/bin/bwrap', '/bin/bwrap'].find(existsSync)
  if (!executable) throw Error('未安装 Bubblewrap，不回退宿主命令')
  const file = statSync(executable)
  if (!file.isFile() || file.uid !== 0 || (file.mode & 0o6022) !== 0)
    throw Error('Bubblewrap 二进制不满足 root 所有、非 setuid、非组/其他用户可写要求')
  const version = spawnSync(executable, ['--version'], {
    encoding: 'utf8',
    timeout: 2000,
    maxBuffer: 4096,
    env: { LANG: 'C' },
  })
  const match = /^bubblewrap (\d+)\.(\d+)\.(\d+)\s*$/.exec(version.stdout ?? '')
  // CVE-2026-87766 上游 0.12.0 修复；旧 setuid 分支没有官方 backport，保守拒绝。
  if (version.status !== 0 || !match || (Number(match[1]) === 0 && Number(match[2]) < 12))
    throw Error('Bubblewrap 至少需要上游 0.12.0 安全修复版本（或发行版等价验证尚不支持）')
  return executable
}

/** Linux Bubblewrap：明确要求全部关键 namespace；失败不得改用宿主运行。 */
export function isolatedCommand(root: string, argv: readonly string[]): string[] {
  const executable = bubblewrapExecutable()
  const args = [
    executable,
    '--unshare-user',
    '--unshare-pid',
    '--unshare-net',
    '--unshare-ipc',
    '--unshare-uts',
    '--disable-userns',
    '--assert-userns-disabled',
    '--die-with-parent',
    '--new-session',
    '--cap-drop',
    'ALL',
    '--clearenv',
    '--setenv',
    'PATH',
    '/usr/local/bin:/usr/bin:/bin',
    '--setenv',
    'HOME',
    '/tmp/workbench-home',
    '--setenv',
    'TMPDIR',
    '/tmp',
    '--setenv',
    'LANG',
    'C.UTF-8',
    '--setenv',
    'GIT_CONFIG_NOSYSTEM',
    '1',
    '--setenv',
    'GIT_CONFIG_GLOBAL',
    '/dev/null',
    '--setenv',
    'GIT_TERMINAL_PROMPT',
    '0',
    '--ro-bind',
    '/usr',
    '/usr',
  ]
  for (const path of ['/bin', '/lib', '/lib64', '/etc/ld.so.cache', '/etc/localtime']) {
    if (existsSync(path)) args.push('--ro-bind', path, path)
  }
  args.push(
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--tmpfs',
    '/tmp',
    '--dir',
    '/tmp/workbench-home',
    '--bind',
    root,
    '/workspace',
    '--chdir',
    '/workspace',
    '--',
    ...argv
  )
  return args
}
