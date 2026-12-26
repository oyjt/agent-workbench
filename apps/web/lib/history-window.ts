import type { HistoryPage, Session } from '@agent-workbench/protocol/api'

export type HistoryWindow = HistoryPage & { id: string }
export function latestWindow(session: Session): HistoryWindow {
  return {
    start: 0,
    end: session.history.length,
    total: session.history.length,
    lastAnswerIndex: session.history.findLastIndex(
      (e) => e.role === 'user' || e.role === 'assistant'
    ),
    lastUserMessageIndex: session.history.findLast((e) => e.role === 'user')?.messageIndex,
    hasAttachments: session.history.some((e) => !!e.attachments?.length),
    ...session.historyPage,
    entries: session.history,
    id: session.id,
  }
}

/** 刷新仅替换权威尾页重叠区；正在阅读旧页时不跳转或删除已读取的前缀。 */
export function refreshWindow(
  old: HistoryWindow | undefined,
  latest: HistoryWindow
): HistoryWindow {
  if (!old || old.id !== latest.id || old.start >= latest.start || old.end > latest.total)
    return latest
  if (old.next) {
    if (old.end > latest.start) {
      return {
        ...latest,
        start: old.start,
        previous: old.previous,
        entries: [...old.entries.slice(0, latest.start - old.start), ...latest.entries],
      }
    }
    return {
      ...old,
      total: latest.total,
      lastAnswerIndex: latest.lastAnswerIndex,
      lastUserMessageIndex: latest.lastUserMessageIndex,
      hasAttachments: latest.hasAttachments,
    }
  }
  if (old.end < latest.start) return latest
  return {
    ...latest,
    start: old.start,
    previous: old.previous,
    entries: [...old.entries.slice(0, latest.start - old.start), ...latest.entries],
  }
}
