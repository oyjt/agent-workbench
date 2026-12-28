import { createHash } from 'node:crypto'
import type { ModelMessage } from 'ai'
import type { SearchRange, SessionSearchMatch } from '@agent-workbench/protocol/api'

export type SearchableEntry = { role: 'user' | 'assistant'; text: string; messageIndex: number }
const maxHighlights = 12

/** 仅搜索历史 UI 可见的用户正文、助手文本，不搜索运行上下文、附件、推理或工具数据。 */
export function* searchableText(messages: ModelMessage[]): Generator<SearchableEntry> {
  for (const [messageIndex, message] of messages.entries()) {
    if (message.role === 'user') {
      const text =
        typeof message.content === 'string'
          ? message.content
          : message.content[0]?.type === 'text'
            ? message.content[0].text
            : ''
      if (
        typeof message.content === 'string' &&
        (text.startsWith('[Workbench 当前运行上下文数据') || text.startsWith('[Workbench 续写]'))
      )
        continue
      if (text) yield { role: 'user', text, messageIndex }
    } else if (message.role === 'assistant') {
      const texts =
        typeof message.content === 'string'
          ? [message.content]
          : message.content.flatMap((part) => (part.type === 'text' ? [part.text] : []))
      for (const text of texts) if (text.trim()) yield { role: 'assistant', text, messageIndex }
    }
  }
}

/** 字面量 Unicode 不区分大小写；索引取自原文，避免 lower() 改变 UTF-16 长度。 */
export function searchRanges(text: string, query: string): SearchRange[] {
  if (!query) return []
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  const ranges: SearchRange[] = []
  for (const match of text.matchAll(pattern)) {
    ranges.push({ start: match.index, end: match.index + match[0].length })
    if (ranges.length === maxHighlights) break
  }
  return ranges
}

/** 定位绑定会话、原始消息序号、角色、完整正文；追加不会移动已提交消息。 */
export function messageSearchLocator(
  session: string,
  entry: { role: string; messageIndex?: number; text: string }
): string | undefined {
  if ((entry.role !== 'user' && entry.role !== 'assistant') || entry.messageIndex === undefined)
    return undefined
  return (
    entry.messageIndex +
    '.' +
    createHash('sha256')
      .update(JSON.stringify([session, entry.messageIndex, entry.role, entry.text]))
      .digest('hex')
  )
}
function excerpt(text: string, first: SearchRange, query: string) {
  let start = Math.max(0, first.start - 40),
    end = Math.min(text.length, first.end + 80)
  // 不拆分 Unicode 代理对。
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start])) start--
  if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) end++
  const snippet = text.slice(start, end)
  return {
    text: snippet,
    ranges: searchRanges(snippet, query),
    leading: start > 0,
    trailing: end < text.length,
  }
}
/** 已由 SQLite 精确选择匹配正文时，复用相同摘要、范围和定位规则。 */
export function searchEntryMatch(
  session: string,
  title: string,
  entry: SearchableEntry | undefined,
  query: string
): SessionSearchMatch | undefined {
  const target = query.trim()
  if (!target) return undefined
  const titleRanges = searchRanges(title, target)
  const first = entry ? searchRanges(entry.text, target)[0] : undefined
  if (entry && first)
    return {
      titleRanges,
      message: {
        ...excerpt(entry.text, first, target),
        role: entry.role,
        locator: messageSearchLocator(session, entry)!,
      },
    }
  return titleRanges.length ? { titleRanges } : undefined
}
export function sessionSearchMatch(
  session: string,
  title: string,
  messages: ModelMessage[],
  query: string
): SessionSearchMatch | undefined {
  const target = query.trim()
  if (!target) return undefined
  const titleRanges = searchRanges(title, target)
  for (const entry of searchableText(messages)) {
    const first = searchRanges(entry.text, target)[0]
    if (first)
      return {
        titleRanges,
        message: {
          ...excerpt(entry.text, first, target),
          role: entry.role,
          locator: messageSearchLocator(session, entry)!,
        },
      }
  }
  return titleRanges.length ? { titleRanges } : undefined
}
