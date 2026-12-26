import { webSourceSchema, type WebSource } from '@agent-workbench/protocol/search'

export function source(value: unknown): WebSource | undefined {
  const parsed = webSourceSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}
export async function boundedBody(response: Response, limit: number): Promise<string> {
  const length = response.headers.get('content-length')
  if (length && Number(length) > limit) {
    await response.body?.cancel()
    throw Error('响应超过大小限制')
  }
  if (!response.body) return ''
  const reader = response.body.getReader()
  let count = 0
  const parts: Uint8Array[] = []
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      count += value.length
      if (count > limit) throw Error('响应超过大小限制')
      parts.push(value)
    }
    return Buffer.concat(parts).toString('utf8')
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
