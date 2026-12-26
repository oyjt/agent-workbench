import type { AppStore } from './index.ts'
import type { TaskCenterItem, TaskFilter } from '@agent-workbench/protocol/run'

const active = (status: string) =>
  ['running', 'awaiting', 'paused', 'reconcile', 'interrupted'].includes(status)
const attention = (status: string) =>
  ['paused', 'reconcile', 'interrupted', 'failed'].includes(status)
function matches(item: TaskCenterItem, status: TaskFilter['status']) {
  switch (status) {
    case 'active':
      return active(item.status)
    case 'approval':
      return item.kind === 'run' && item.status === 'awaiting' && item.pendingApprovals > 0
    case 'attention':
      return attention(item.status)
    case 'finished':
      return ['completed', 'abandoned', 'succeeded', 'failed', 'cancelled'].includes(item.status)
    default:
      return true
  }
}
const runStatuses: Record<Exclude<TaskFilter['status'], 'all'>, string[]> = {
  active: ['running', 'awaiting', 'paused', 'reconcile'],
  approval: ['awaiting'],
  attention: ['running', 'paused', 'reconcile'],
  finished: ['completed', 'abandoned'],
}
const jobStatuses: Record<Exclude<TaskFilter['status'], 'all'>, string[]> = {
  active: ['running', 'interrupted'],
  approval: [],
  attention: ['running', 'interrupted', 'failed'],
  finished: ['succeeded', 'failed', 'cancelled'],
}
const placeholders = (items: readonly string[]) => items.map(() => '?').join(',')
/** 真实状态的只读索引。筛选发生在结果上限前，崩溃状态仍由现有 store 恢复语义判定。 */
export function listTasks(
  store: AppStore,
  filter: TaskFilter = { status: 'all', kind: 'all' }
): TaskCenterItem[] {
  const tasks: TaskCenterItem[] = []
  if (filter.kind !== 'job') {
    const raw = filter.status === 'all' ? [] : runStatuses[filter.status]
    const rows = store.db
      .prepare(`
      SELECT r.id,r.session,r.status,r.updated,s.title,
        (SELECT count(*) FROM chat_approvals a WHERE a.run=r.id AND a.decision IS NULL) AS pending
      FROM chat_runs r JOIN sessions s ON s.id=r.session
      ${raw.length ? 'WHERE r.status IN (' + placeholders(raw) + ')' : ''}
      ORDER BY (r.status IN ('running','awaiting','paused','reconcile')) DESC,r.updated DESC,r.id
    `)
      .iterate(...raw)
    for (const row of rows) {
      const session = String(row.session)
      const status = row.status === 'running' ? store.state(session).status : String(row.status)
      const item: TaskCenterItem = {
        id: String(row.id),
        session,
        run: String(row.id),
        kind: 'run',
        title: String(row.title),
        status,
        updatedAt: Number(row.updated),
        pendingApprovals: status === 'awaiting' ? Number(row.pending) : 0,
      }
      if (matches(item, filter.status)) tasks.push(item)
      if (tasks.length === 100) break
    }
  }
  // 分别取活动/历史命令，防止大量历史命令遮住仍需核实的后台任务。
  if (filter.kind !== 'run' && filter.status !== 'approval') {
    const groups =
      filter.status === 'all'
        ? [jobStatuses.active, jobStatuses.finished]
        : [jobStatuses[filter.status]]
    for (const group of groups) {
      const sessions = store.db
        .prepare(`
        SELECT j.session,s.title,MAX(j.updated) AS changed FROM background_jobs j JOIN sessions s ON s.id=j.session
        WHERE j.status IN (${placeholders(group)})
        GROUP BY j.session,s.title ORDER BY changed DESC,j.session LIMIT 100
      `)
        .all(...group)
      for (const row of sessions) {
        const session = String(row.session)
        for (const job of store.jobs(session, group)) {
          const item: TaskCenterItem = {
            id: job.id,
            session,
            run: job.run,
            kind: 'job',
            title: String(row.title) + ' · ' + job.name,
            status: job.status,
            updatedAt: job.updatedAt,
            pendingApprovals: 0,
          }
          if (matches(item, filter.status)) tasks.push(item)
        }
      }
    }
  }
  return tasks
    .sort(
      (a, b) =>
        Number(active(b.status)) - Number(active(a.status)) ||
        b.updatedAt - a.updatedAt ||
        a.id.localeCompare(b.id)
    )
    .slice(0, 100)
}
