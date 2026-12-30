/** 等待响应头与 SDK 有效输出的独立上限；累计运行时间仍由 Run 预算控制。 */
export const providerTimeouts = {
  headersMs: 30_000,
  firstChunkMs: 60_000,
  chunkMs: 60_000,
  toolMs: 60_000,
}

export class ProviderHeadersTimeout extends Error {
  constructor() {
    super('供应商等待连接或响应头超时')
  }
}

/** 只限制 fetch 返回响应头的等待；不替换 SDK/Run 取消，也不缓冲或读取响应流。 */
export function providerFetch(headersMs = providerTimeouts.headersMs): typeof fetch {
  return async (input, init) => {
    const upstream = AbortSignal.any([
      ...(input instanceof Request ? [input.signal] : []),
      ...(init?.signal ? [init.signal] : []),
    ])
    const timerAbort = new AbortController()
    const signal = AbortSignal.any([upstream, timerAbort.signal])
    const timer = setTimeout(() => timerAbort.abort(new ProviderHeadersTimeout()), headersMs)
    try {
      return await fetch(input, { ...init, signal })
    } catch (error) {
      // 外层取消优先，超时分类来自真实本地计时器而不是供应商文本。
      upstream.throwIfAborted()
      timerAbort.signal.throwIfAborted()
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
}
