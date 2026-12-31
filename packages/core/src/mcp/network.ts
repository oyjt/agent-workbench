import { Agent } from 'undici'
import { publicAddresses, publicUrl } from '../tools/web-fetch.ts'
import { abortable } from '../agent/abortable.ts'

/** Registry 安装只允许明确的 HTTPS 公网传输；禁止 URL 凭据、查询密钥与跳转。 */
export function publicMcpUrl(value: string) {
  const original = new URL(value)
  const url = publicUrl(value)
  if (url.protocol !== 'https:' || url.port || url.search || original.hash)
    throw Error('仅支持无查询凭据的 HTTPS 公网 MCP')
  return url
}

/** 在 DNS 验证结果上建立实际连接，保留 TLS 主机校验；响应体及连接存活均有上限。 */
export async function pinnedMcpFetch(
  value: string | URL,
  init: RequestInit,
  allowed: (url: URL) => boolean,
  signal?: AbortSignal
): Promise<Response> {
  const url = publicUrl(String(value))
  if (url.protocol !== 'https:' || url.port || !allowed(url)) throw Error('MCP 网络目标未授权')
  const deadline = AbortSignal.any([
    AbortSignal.timeout(10000),
    ...(signal ? [signal] : []),
    ...(init.signal ? [init.signal] : []),
  ])
  const addresses = await abortable(deadline, () => publicAddresses(url))
  const dispatcher = new Agent({
    connect: {
      lookup: (_hostname, options, callback) => {
        if (options.all) callback(null, addresses)
        else callback(null, addresses[0].address, addresses[0].family)
      },
    },
  })
  try {
    const response = await fetch(url, {
      ...init,
      signal: deadline,
      redirect: 'error',
      dispatcher,
    } as RequestInit & { dispatcher: Agent })
    const max = 2 * 1024 * 1024
    if (Number(response.headers.get('content-length') ?? 0) > max) {
      await response.body?.cancel().catch(() => {})
      throw Error('MCP 响应超限')
    }
    if (!response.body) {
      await dispatcher.destroy()
      return response
    }
    const reader = response.body.getReader()
    let bytes = 0,
      closed = false
    const close = async () => {
      if (closed) return
      closed = true
      deadline.removeEventListener('abort', abort)
      await reader.cancel().catch(() => {})
      try {
        reader.releaseLock()
      } catch {
        /* 正在取消读取时连接仍会销毁。 */
      }
      await dispatcher.destroy().catch(() => {})
    }
    const abort = () => {
      void close()
    }
    deadline.addEventListener('abort', abort, { once: true })
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          deadline.throwIfAborted()
          const { done, value } = await reader.read()
          if (done) {
            controller.close()
            await close()
            return
          }
          if ((bytes += value.length) > max) throw Error('MCP 响应超限')
          controller.enqueue(value)
        } catch (error) {
          controller.error(error)
          await close()
        }
      },
      cancel: close,
    })
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  } catch (error) {
    await dispatcher.destroy().catch(() => {})
    throw error
  }
}
