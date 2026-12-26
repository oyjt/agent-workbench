import { webSourceSchema, type WebSource } from '@agent-workbench/protocol/search'
import type { Entry } from './api.ts'

const canonical = (url: string) => {
  try {
    return new URL(url).href
  } catch {
    return url
  }
}

/** 同一轮来源去重、编号稳定；来源只从已校验的工具或 SDK 事件获得。 */
export function numberedSources(values: WebSource[]) {
  const sources = new Map<string, WebSource>()
  for (const value of values) {
    const parsed = webSourceSchema.safeParse(value)
    if (parsed.success && !sources.has(canonical(parsed.data.url)))
      sources.set(canonical(parsed.data.url), parsed.data)
  }
  return [...sources.values()]
}

export function citationIndex(sources: WebSource[], url?: string) {
  if (!url) return -1
  return sources.findIndex((source) => canonical(url) === canonical(source.url))
}

export function withLiveSources(entries: Entry[]) {
  // source-url 流事件保持真实返回顺序（并行工具完成顺序可能不同）；工具结果只补充摘要。
  const metadata = new Map(
    entries
      .flatMap((entry) => entry.sources ?? [])
      .filter((source) => source.snippet)
      .map((source) => [canonical(source.url), source.snippet])
  )
  const sources = numberedSources(
    entries
      .filter((entry) => entry.role === 'sources')
      .flatMap((entry) => entry.sources ?? [])
      .map((source) => ({ ...source, snippet: metadata.get(canonical(source.url)) }))
  )
  if (!sources.length) return entries
  const last = entries.findLastIndex((entry) => entry.role === 'assistant')
  // 没有正文时（例如审批之间），仍显示已实际获得的来源和工具进度。
  if (last < 0)
    return [
      ...entries.filter((entry) => entry.role !== 'sources'),
      { role: 'sources', text: '来源', sources },
    ]
  return entries.flatMap((entry, index) => {
    if (entry.role === 'sources') return []
    if (entry.role === 'assistant') return [{ ...entry, sources, showSources: index === last }]
    return [entry]
  })
}
