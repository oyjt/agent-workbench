import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { JSONRPCMessage, MCPTransport, MCPTransportSendOptions } from '@ai-sdk/mcp'
import { z } from 'zod'

export class McpCleanupError extends Error {}
const maxMessageBytes = 1024 * 1024
const id = z.union([z.string(), z.number()])
const envelope = z.union([
  z
    .object({
      jsonrpc: z.literal('2.0'),
      method: z.string(),
      id: id.optional(),
      params: z.looseObject({}).optional(),
    })
    .strict(),
  z.object({ jsonrpc: z.literal('2.0'), id, result: z.looseObject({}) }).strict(),
  z
    .object({
      jsonrpc: z.literal('2.0'),
      id: id.optional(),
      error: z.object({ code: z.number(), message: z.string(), data: z.unknown().optional() }),
    })
    .strict(),
])

/**
 * SDK 的 stdio transport.close() 仅发送 SIGTERM，无法保证忽略 SIGTERM 的进程退出。
 * 在 SDK 公共 transport 接口上只负责自有进程与有界 JSONL 管道；握手、RPC、
 * 工具转换、请求取消与协议校验仍由 SDK MCPClient 管理。
 */
export class OwnedStdioTransport implements MCPTransport {
  readonly supportsProtocolVersionDiscovery = true
  readonly sendsCancellationNotification = true
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void
  private child?: ChildProcessWithoutNullStreams
  private closing?: Promise<void>
  private exited?: Promise<void>
  private buffer = Buffer.alloc(0)
  private notified = false
  private notifyClosed() {
    if (this.notified) return
    this.notified = true
    this.onclose?.()
  }

  private readonly config: { command: string; args: string[]; env: Record<string, string> }
  constructor(config: { command: string; args: string[]; env: Record<string, string> }) {
    this.config = config
  }

  async start() {
    if (this.child || this.closing) throw Error('MCP 进程已启动或关闭')
    // 同 SDK 的最小默认环境，只额外传递可信配置中显式提供的环境变量。
    const keys =
      process.platform === 'win32'
        ? [
            'APPDATA',
            'HOMEDRIVE',
            'HOMEPATH',
            'LOCALAPPDATA',
            'PATH',
            'PROCESSOR_ARCHITECTURE',
            'SYSTEMDRIVE',
            'SYSTEMROOT',
            'TEMP',
            'USERNAME',
            'USERPROFILE',
          ]
        : ['HOME', 'LOGNAME', 'PATH', 'SHELL', 'TERM', 'USER']
    const env = { ...this.config.env }
    for (const key of keys) {
      const value = process.env[key]
      if (
        value !== undefined &&
        !value.startsWith('()') &&
        !Object.keys(env).some((k) =>
          process.platform === 'win32' ? k.toUpperCase() === key : k === key
        )
      )
        env[key] = value
    }
    const child = spawn(this.config.command, this.config.args, {
      env,
      shell: false,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child
    // 不收集/转发 stderr（可能包含命令、认证信息）。
    child.stderr.resume()
    this.exited = new Promise<void>((resolve) => {
      child.once('close', () => {
        this.notifyClosed()
        resolve()
      })
    })
    child.stdout.on('data', (chunk: Buffer) => {
      if (this.closing) return
      if (this.buffer.length + chunk.length > maxMessageBytes) {
        this.onerror?.(Error('MCP 消息超过限制'))
        void this.close().catch(() => console.warn('MCP 子进程退出未确认'))
        return
      }
      this.buffer = Buffer.concat([this.buffer, chunk])
      for (let end = this.buffer.indexOf(10); end !== -1; end = this.buffer.indexOf(10)) {
        const line = this.buffer.subarray(0, end)
        this.buffer = this.buffer.subarray(end + 1)
        try {
          const message = envelope.parse(JSON.parse(line.toString())) as JSONRPCMessage
          this.onmessage?.(message)
        } catch {
          this.onerror?.(Error('MCP 消息格式无效'))
          void this.close().catch(() => console.warn('MCP 子进程退出未确认'))
          return
        }
      }
    })
    for (const stream of [child.stdin, child.stdout, child.stderr])
      stream.on('error', () => this.onerror?.(Error('MCP 管道失败')))
    child.on('error', () => this.onerror?.(Error('MCP 进程失败')))
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', () => reject(Error('MCP 进程启动失败')))
    })
  }

  send(message: JSONRPCMessage, options?: MCPTransportSendOptions) {
    return new Promise<void>((resolve, reject) => {
      const signal = options?.signal,
        child = this.child
      if (signal?.aborted || !child || this.closing || child.stdin.destroyed) {
        reject(Error('MCP 管道已关闭或取消'))
        return
      }
      const payload = JSON.stringify(message) + '\n'
      if (Buffer.byteLength(payload) > maxMessageBytes) {
        reject(Error('MCP 消息超过限制'))
        return
      }
      const abort = () => {
        signal?.removeEventListener('abort', abort)
        reject(Error('MCP 请求已取消'))
      }
      signal?.addEventListener('abort', abort, { once: true })
      child.stdin.write(payload, (error) => {
        signal?.removeEventListener('abort', abort)
        if (error) reject(Error('MCP 管道写入失败'))
        else resolve()
      })
    })
  }

  close() {
    return (this.closing ??= (async () => {
      const child = this.child
      this.buffer = Buffer.alloc(0)
      if (!child) return
      // 仅当直接子进程仍存活且 PID 由本次 spawn 持有时才发信号；
      // 不对已退出进程的旧 PID/PGID 发送信号。
      const live = () => child.exitCode === null && child.signalCode === null && !!child.pid
      const terminate = (signal: NodeJS.Signals) => {
        if (!live()) return
        try {
          if (process.platform !== 'win32') process.kill(-child.pid!, signal)
          else child.kill(signal)
        } catch {
          // 组信号失败时仅回退本次仍存活的直接子进程，不使用旧 PGID。
          try {
            if (live()) child.kill(signal)
          } catch {
            /* 退出可能与信号竞争。 */
          }
        }
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      const wait = async (ms: number) => {
        await Promise.race([
          this.exited,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, ms)
          }),
        ])
        clearTimeout(timer)
      }
      terminate('SIGTERM')
      await wait(100)
      terminate('SIGKILL')
      child.stdin.destroy()
      child.stdout.destroy()
      child.stderr.destroy()
      await wait(300)
      child.unref()
      this.notifyClosed()
      if (live()) throw new McpCleanupError('MCP 子进程退出未确认')
    })())
  }
}
