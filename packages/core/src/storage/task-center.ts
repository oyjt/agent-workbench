import type { AppStore } from './index.ts'
import type { TaskCenterItem } from '@agent-workbench/protocol/run'

/** 全局只读索引，复用真实运行状态；操作仍由既有会话 API 完成。 */
export function listTasks(store: AppStore): TaskCenterItem[] {
  const rows = store.db
    .prepare(`
    SELECT r.id,r.session,r.status,r.updated,s.title,
      (SELECT count(*) FROM chat_approvals a WHERE a.run=r.id AND a.decision IS NULL) AS pending
    FROM chat_runs r JOIN sessions s ON s.id=r.session
    ORDER BY (r.status IN ('running','awaiting','paused','reconcile')) DESC,r.updated DESC,r.id LIMIT 100
  `)
    .all()
  const tasks: TaskCenterItem[] = rows.map((row) => {
    const session = String(row.session)
    const status = row.status === 'running' ? store.state(session).status : String(row.status)
    return {
      id: String(row.id),
      session,
      run: String(row.id),
      kind: 'run',
      title: String(row.title),
      status,
      updatedAt: Number(row.updated),
      pendingApprovals: status === 'awaiting' ? Number(row.pending) : 0,
    }
  })
  // 包含后台命令在内；崩溃状态由原有 jobs() 负责恢复标记，不重放任务。
  const jobSessions = store.db
    .prepare(`
    SELECT session,MAX(updated) AS changed FROM background_jobs GROUP BY session ORDER BY changed DESC LIMIT 100
  `)
    .all()
  for (const row of jobSessions) {
    const session = String(row.session)
    for (const job of store.jobs(session))
      tasks.push({
        id: job.id,
        session,
        run: job.run,
        kind: 'job',
        title: store.session(session).title + ' · ' + job.name,
        status: job.status,
        updatedAt: job.updatedAt,
        pendingApprovals: 0,
      })
  }
  const active = (item: TaskCenterItem) =>
    Number(['running', 'awaiting', 'paused', 'reconcile'].includes(item.status))
  return tasks.sort((a, b) => active(b) - active(a) || b.updatedAt - a.updatedAt).slice(0, 100)
}
