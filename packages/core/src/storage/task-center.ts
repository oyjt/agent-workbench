import { isProcessAlive, type AppStore } from './index.ts'
import type {
  TaskCenterItem,
  TaskFilter,
  TaskPulse,
  TaskPulseItem,
} from '@agent-workbench/protocol/run'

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

/** 有界、只读的全局状态采样。历史完成时刻来自真实事件而非后续工具或后台日志。 */
export function taskPulse(store: AppStore): TaskPulse {
  const observedAt = Date.now(),
    cap = 100
  const rows = store.db
    .prepare(`
    WITH sample AS MATERIALIZED (
      SELECT id,kind,status,updated,pid FROM (
        SELECT r.id,'run' AS kind,r.status,r.updated,r.pid FROM chat_runs r
        UNION ALL
        SELECT j.id,'job',j.status,j.updated,j.pid FROM background_jobs j
      )
      ORDER BY (status IN ('running','awaiting','paused','reconcile','interrupted')) DESC,updated DESC,id
      LIMIT ?
    )
    SELECT sample.*,
      CASE WHEN kind='run' AND status='awaiting' THEN
        (SELECT count(*) FROM chat_approvals a WHERE a.run=sample.id AND a.decision IS NULL AND a.consumed=0) ELSE 0 END AS pending,
      CASE WHEN kind='job' THEN updated
        WHEN status IN ('awaiting','completed','paused','reconcile') THEN
        (SELECT MAX(e.created) FROM run_events e WHERE e.run=sample.id AND e.type='run.'||sample.status) END AS transition
    FROM sample
  `)
    .all(cap + 1)
  const items: TaskPulseItem[] = rows.slice(0, cap).map((row) => {
    const kind = row.kind === 'run' ? 'run' : 'job'
    const status =
      row.status === 'running' && !isProcessAlive(row.pid)
        ? kind === 'run'
          ? 'paused'
          : 'interrupted'
        : String(row.status)
    return {
      id: String(row.id),
      kind,
      status,
      updatedAt: Number(row.updated),
      pendingApprovals: Number(row.pending),
      transitionAt:
        status === row.status && row.transition !== null ? Number(row.transition) : null,
    }
  })
  return {
    observedAt,
    truncated: rows.length > cap,
    items,
    counts: {
      running: items.filter((item) => item.status === 'running').length,
      approval: items.filter((item) => item.status === 'awaiting' && item.pendingApprovals > 0)
        .length,
      attention: items.filter((item) => attention(item.status)).length,
      finished: items.filter((item) =>
        ['completed', 'abandoned', 'succeeded', 'failed', 'cancelled'].includes(item.status)
      ).length,
    },
  }
}
