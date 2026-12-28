import { mkdtemp, mkdir, writeFile, readFile, rm, readlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProjectProcess } from './process.ts'

export type IsolationProbeResult = {
  startup: 'verified' | 'failed' | 'unsupported'
  filesystem: 'verified' | 'failed' | 'not_tested'
  environment: 'verified' | 'failed' | 'not_tested'
  namespaces: 'verified' | 'failed' | 'not_tested'
  reason?: string
}
/** 固定受控自检，不访问真实 HOME、真实凭据或用户文件，不运行项目脚本。 */
export async function probeBubblewrap(): Promise<IsolationProbeResult> {
  if (process.platform !== 'linux')
    return {
      startup: 'unsupported',
      filesystem: 'not_tested',
      environment: 'not_tested',
      namespaces: 'not_tested',
    }
  const base = await mkdtemp(join(tmpdir(), 'aw-isolation-probe-'))
  const project = join(base, 'project'),
    outside = join(base, 'outside.txt')
  try {
    await mkdir(project)
    await writeFile(join(project, 'inside.txt'), 'fixture inside')
    await writeFile(outside, 'fixture outside')
    // 仅读取本进程 namespace 标识，不读取其他进程或真实宿主数据。
    const namespaces = await Promise.all(
      ['user', 'pid', 'net', 'ipc', 'uts', 'mnt'].map((name) => readlink('/proc/self/ns/' + name))
    )
    const script = `
      printf 'launched\n'
      test "$PWD" = /workspace || exit 11
      test "$(cat /workspace/inside.txt)" = 'fixture inside' || exit 12
      printf 'fixture written' > /workspace/inside-write.txt || exit 13
      test ! -r "$1" || exit 14
      ( printf unexpected > "$1" ) 2>/dev/null && exit 15
      printf 'filesystem\n'
      test "$HOME" = /tmp/workbench-home && test "$TMPDIR" = /tmp || exit 16
      test -z "\${AW_ISOLATION_TEST_SECRET+x}" || exit 17
      printf 'environment\n'
      shift
      for name in user pid net ipc uts mnt; do
        actual=$(readlink "/proc/self/ns/$name") || exit 18
        test "$actual" != "$1" || exit 19
        shift
      done
      printf 'namespaces\n'
    `
    const outcome = await runProjectProcess(
      project,
      ['/usr/bin/sh', '-c', script, 'selfcheck', outside, ...namespaces],
      undefined,
      5000,
      'bubblewrap',
      true
    )
    const tokens = outcome.stdout.trim().split('\n')
    const filesystem =
      tokens.includes('filesystem') &&
      (await readFile(join(project, 'inside-write.txt'), 'utf8').catch(() => null)) ===
        'fixture written' &&
      (await readFile(outside, 'utf8')) === 'fixture outside'
    if (
      outcome.exitCode !== 0 ||
      !filesystem ||
      !tokens.includes('environment') ||
      !tokens.includes('namespaces')
    )
      return {
        startup: 'failed',
        filesystem: tokens.includes('filesystem')
          ? filesystem
            ? 'verified'
            : 'failed'
          : tokens.includes('launched')
            ? 'failed'
            : 'not_tested',
        environment: tokens.includes('environment')
          ? 'verified'
          : tokens.includes('filesystem')
            ? 'failed'
            : 'not_tested',
        namespaces: tokens.includes('namespaces')
          ? 'verified'
          : tokens.includes('environment')
            ? 'failed'
            : 'not_tested',
        reason: outcome.stderr.trim().slice(0, 300) || '隔离边界未通过',
      }
    return {
      startup: 'verified',
      filesystem: 'verified',
      environment: 'verified',
      namespaces: 'verified',
    }
  } catch (error) {
    return {
      startup: 'failed',
      filesystem: 'not_tested',
      environment: 'not_tested',
      namespaces: 'not_tested',
      reason: error instanceof Error ? error.message.slice(0, 300) : '隔离启动失败',
    }
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}
