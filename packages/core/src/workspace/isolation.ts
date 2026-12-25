import { existsSync } from 'node:fs'

export type CommandIsolation = 'trusted' | 'bubblewrap'

/** Linux Bubblewrap：无网络、无宿主 HOME、只读系统运行库，唯一可写宿主目录为项目根。 */
export function isolatedCommand(root: string, argv: readonly string[]): string[] {
  if (process.platform !== 'linux') throw Error('Bubblewrap 执行隔离仅支持 Linux')
  const executable = ['/usr/bin/bwrap', '/bin/bwrap'].find(existsSync)
  if (!executable) throw Error('未安装 Bubblewrap，不回退宿主命令')
  const args = [
    executable,
    '--unshare-all',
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
