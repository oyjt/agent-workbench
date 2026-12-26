import { createHash } from 'node:crypto'
import { messageSearchLocator, searchRanges } from '@agent-workbench/core/storage/index'
import type { Entry, HistoryPage, HistoryPageInfo } from '@agent-workbench/protocol/api'

export const historyPageSize = 50
const eagerOutputBytes = 4096
function token(session: string, index: number, entry: Entry, output = false) {
  const identity = [
    session,
    index,
    entry.role,
    entry.messageIndex,
    entry.callId,
    entry.toolName,
    entry.callId ? undefined : entry.text,
    output ? entry.output : undefined,
  ]
  return index + '.' + createHash('sha256').update(JSON.stringify(identity)).digest('hex')
}
function verifiedIndex(session: string, history: Entry[], value: string, output = false) {
  if (!/^\d{1,10}\.[0-9a-f]{64}$/.test(value)) throw Error('历史游标无效')
  const index = Number(value.split('.')[0])
  if (!history[index] || token(session, index, history[index], output) !== value)
    throw Error('历史位置已变化，请重新打开会话')
  return index
}
export type HistoryQuery = { before?: string; after?: string; q?: string; locate?: string }

/** 只分页已经合并、脱敏的展示历史；不参与模型上下文或 SQLite 权威记录。 */
export function historyPage(
  session: string,
  history: Entry[],
  query: HistoryQuery = {}
): HistoryPage {
  const total = history.length
  let end = total
  let start = Math.max(0, end - historyPageSize)
  const target = query.q?.trim()
  let match = target
    ? history.findIndex(
        (e) =>
          (e.role === 'user' || e.role === 'assistant') && searchRanges(e.text, target).length > 0
      )
    : -1
  if (query.locate) {
    const messageIndex = Number(query.locate.split('.')[0])
    match = history.findIndex(
      (entry) =>
        entry.messageIndex === messageIndex && messageSearchLocator(session, entry) === query.locate
    )
    if (match < 0) throw Error('消息位置已变化，请重新搜索')
  }
  if (query.before) {
    end = verifiedIndex(session, history, query.before)
    start = Math.max(0, end - historyPageSize)
  } else if (query.after) {
    start = verifiedIndex(session, history, query.after) + 1
    end = Math.min(total, start + historyPageSize)
  } else if (match >= 0 && match < start) {
    start = Math.max(0, match - Math.floor(historyPageSize / 2))
    end = Math.min(total, start + historyPageSize)
  }
  const info: HistoryPageInfo = {
    start,
    end,
    total,
    previous: start > 0 && history[start] ? token(session, start, history[start]) : undefined,
    next: end < total && end > start ? token(session, end - 1, history[end - 1]) : undefined,
    matchIndex: match >= 0 ? match : undefined,
    lastAnswerIndex: history.findLastIndex((e) => e.role === 'assistant' || e.role === 'user'),
    lastUserMessageIndex: history.findLast((e) => e.role === 'user')?.messageIndex,
    hasAttachments: history.some((e) => !!e.attachments?.length),
  }
  const entries = history.slice(start, end).map((entry, i) => {
    if (entry.role !== 'tool' || entry.output === undefined) return entry
    const bytes = Buffer.byteLength(JSON.stringify(entry.output))
    if (bytes <= eagerOutputBytes) return entry
    const { output: _, ...rest } = entry
    return { ...rest, outputRef: token(session, start + i, entry, true), outputBytes: bytes }
  })
  return { ...info, entries }
}

/** 依据会话与输出内容绑定的游标取同一条已投影结果，绝不访问其他会话的账本。 */
export function historyOutput(session: string, history: Entry[], ref: string) {
  const entry = history[verifiedIndex(session, history, ref, true)]
  if (entry.role !== 'tool' || entry.output === undefined) throw Error('没有可查看的工具结果')
  return { output: entry.output }
}
