import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isolatedCommand, type CommandIsolation } from './isolation.ts'
/** 由本地命令自己的 deadline 触发，区别于上层取消。 */
export class ProjectCommandTimeout extends Error {
  constructor() {
    super('命令已终止；实际外部副作用需核实')
  }
}
/** 上层取消仍需核实实际副作用；不把原始 signal reason 传给模型或界面。 */
export class ProjectCommandCancelled extends Error {
  constructor() {
    super('命令已终止；实际外部副作用需核实')
  }
}
/** 受信任工作区进程：无 shell、有限输出、超时/取消。不是 OS 沙箱。 */
export async function runProjectProcess(
  root: string,
  argv: readonly string[],
  signal?: AbortSignal,
  timeout = 60_000,
  isolation: CommandIsolation = 'trusted',
  syntheticProbe = false
) {
  if (process.platform === 'win32') throw Error('尚未验证 Windows 进程树终止，禁止启动工作区命令')
  if (!argv.length) throw Error('命令未配置')
  signal?.throwIfAborted()
  const home = await mkdtemp(join(tmpdir(), 'aw-process-home-'))
  try {
    return await new Promise<{
      exitCode: number
      stdout: string
      stderr: string
      truncated: boolean
    }>((resolve, reject) => {
      if (signal?.aborted) {
        reject(Error('已取消'))
        return
      }
      const [executable, ...args] = isolation === 'bubblewrap' ? isolatedCommand(root, argv) : argv
      const child = spawn(executable, args, {
        cwd: root,
        shell: false,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          HOME: home,
          TMPDIR: home,
          LANG: 'C.UTF-8',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
          GIT_NO_LAZY_FETCH: '1',
          // 仅固定隔离自检注入合成标记以验证 --clearenv，不允许项目设置或任意环境。
          ...(isolation === 'bubblewrap' && syntheticProbe
            ? { AW_ISOLATION_TEST_SECRET: 'synthetic-env-only' }
            : {}),
        },
      })
      let out: Buffer = Buffer.alloc(0),
        err: Buffer = Buffer.alloc(0),
        truncated = false,
        stopped = false,
        settled = false,
        settleTimer: ReturnType<typeof setTimeout> | undefined
      const limit = 64 * 1024
      const collect = (chunk: Buffer, before: Buffer) => {
        const available = limit - before.length
        if (chunk.length > available) truncated = true
        return available > 0 ? Buffer.concat([before, chunk.subarray(0, available)]) : before
      }
      const stoppedError = () =>
        signal?.aborted ? new ProjectCommandCancelled() : new ProjectCommandTimeout()
      const kill = () => {
        if (stopped) return
        stopped = true
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL')
        } catch {
          /* 组已退出或无权限；仍尝试终止本次直接子进程。 */
        }
        try {
          child.kill('SIGKILL')
        } catch {
          /* 已退出 */
        }
        // 非隔离宿主进程可能逃离进程组并保留管道；不得无限等待 close。
        settleTimer = setTimeout(() => {
          if (settled) return
          settled = true
          child.stdout.destroy()
          child.stderr.destroy()
          child.unref()
          clean()
          reject(stoppedError())
        }, 500)
      }
      const timer = setTimeout(kill, timeout)
      signal?.addEventListener('abort', kill, { once: true })
      if (signal?.aborted) kill()
      const clean = () => {
        clearTimeout(timer)
        clearTimeout(settleTimer)
        signal?.removeEventListener('abort', kill)
      }
      child.stdout.on('data', (data: Buffer) => {
        out = collect(data, out)
      })
      child.stderr.on('data', (data: Buffer) => {
        err = collect(data, err)
      })
      child.on('error', () => {
        if (settled) return
        settled = true
        clean()
        reject(Error('命令启动失败'))
      })
      child.on('close', (code) => {
        if (settled) return
        settled = true
        clean()
        if (stopped || signal?.aborted) {
          reject(stoppedError())
          return
        }
        resolve({
          exitCode: code ?? 1,
          stdout: out.toString('utf8'),
          stderr: err.toString('utf8'),
          truncated,
        })
      })
    })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}
