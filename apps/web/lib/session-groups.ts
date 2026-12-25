import type { Listing } from './api.ts'

type SessionRow = Listing['sessions'][number]

/** 按浏览器本地日期分组；搜索仍由服务端匹配标题与正文。 */
export function groupSessions(sessions: SessionRow[], query = '', now = new Date()) {
  if (query.trim()) return [{ label: '搜索结果', sessions }]
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime()
  const week = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime()
  const labels = ['置顶', '今天', '昨天', '最近七天', '更早']
  const groups = labels.map((label) => ({ label, sessions: [] as SessionRow[] }))
  for (const row of sessions) {
    const index = row.pinned
      ? 0
      : row.updated >= today
        ? 1
        : row.updated >= yesterday
          ? 2
          : row.updated >= week
            ? 3
            : 4
    groups[index].sessions.push(row)
  }
  return groups.filter((group) => group.sessions.length)
}
