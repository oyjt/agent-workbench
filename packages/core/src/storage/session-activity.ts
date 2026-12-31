import { isProcessAlive, type AppStore } from './index.ts'
import type {
  SessionActivity,
  SessionActivityItem,
  SessionActivitySummary,
} from '@agent-workbench/protocol/run'

const activeRun = ['running', 'awaiting', 'paused', 'reconcile']
const observedStatus = (row: Record<string, unknown>) =>
  row.status === 'running' && !isProcessAlive(row.pid)
    ? row.kind === 'run'
      ? 'paused'
      : 'interrupted'
    : String(row.status)

/** 查询只读：单独计算可见会话的精确计数，跨会话通知仍仅采样100项。 */
export function sessionActivity(store: AppStore, ids: readonly string[] = []): SessionActivity {
  const observedAt = Date.now(),
    cap = 100
  const rows = store.db
    .prepare(`
    WITH sample AS MATERIALIZED (
      SELECT id,session,run,kind,status,updated,pid FROM (
        SELECT r.id,r.session,r.id AS run,'run' AS kind,r.status,r.updated,r.pid FROM chat_runs r
        UNION ALL
        SELECT j.id,j.session,j.run,'job' AS kind,j.status,j.updated,j.pid FROM background_jobs j
      )
      ORDER BY (status IN ('running','awaiting','paused','reconcile','interrupted')) DESC,updated DESC,id
      LIMIT ?
    )
    SELECT sample.*,
      CASE WHEN kind='run' AND status='awaiting' THEN
        (SELECT count(*) FROM chat_approvals a WHERE a.run=sample.id AND a.decision IS NULL AND a.consumed=0) ELSE 0 END AS pending,
      CASE WHEN kind='job' THEN updated
        WHEN status IN ('awaiting','completed','paused','reconcile') THEN
        (SELECT MAX(e.created) FROM run_events e WHERE e.run=sample.id AND e.type='run.'||sample.status) END AS transition,
      CASE WHEN kind='run' THEN
        (SELECT json_extract(e.data,'$.chatMode') FROM run_events e WHERE e.run=sample.id AND e.type='run.started' ORDER BY e.id LIMIT 1) END AS chat_mode
    FROM sample
  `)
    .all(cap + 1)
  const items: SessionActivityItem[] = rows.slice(0, cap).map((row) => {
    const kind = row.kind === 'run' ? 'run' : 'job'
    const status = observedStatus(row)
    return {
      id: String(row.id),
      session: String(row.session),
      run: String(row.run),
      kind,
      status,
      updatedAt: Number(row.updated),
      pendingApprovals: Number(row.pending),
      transitionAt:
        status === row.status && row.transition !== null ? Number(row.transition) : null,
      ...(row.chat_mode === 'agent' || row.chat_mode === 'chat' ? { chatMode: row.chat_mode } : {}),
    }
  })
  const summaries = new Map<string, SessionActivitySummary>()
  if (ids.length) {
    // 参数化 JSON 数组避免动态 SQL；仅获取实际存在的会话，而非伪造空闲值。
    const selected = JSON.stringify(ids)
    for (const row of store.db
      .prepare('SELECT id FROM sessions WHERE id IN (SELECT value FROM json_each(?))')
      .all(selected))
      summaries.set(String(row.id), { approval: 0, attention: 0, running: 0, historicalUnknown: 0 })
    const states = store.db
      .prepare(`
        SELECT r.session,'run' AS kind,r.status,r.pid,
          CASE WHEN r.status='awaiting' THEN
            (SELECT count(*) FROM chat_approvals a WHERE a.run=r.id AND a.decision IS NULL AND a.consumed=0)
            ELSE 0 END AS pending,
          EXISTS(SELECT 1 FROM effects e WHERE e.run=r.id AND e.status='unknown') AS unknown_effect
        FROM chat_runs r
        WHERE r.session IN (SELECT value FROM json_each(?))
          AND (r.status IN ('running','awaiting','paused','reconcile') OR
            EXISTS(SELECT 1 FROM effects e WHERE e.run=r.id AND e.status='unknown'))
        UNION ALL
        SELECT j.session,'job' AS kind,j.status,j.pid,0,0
        FROM background_jobs j
        WHERE j.session IN (SELECT value FROM json_each(?)) AND j.status IN ('running','interrupted','failed')
      `)
      .iterate(selected, selected)
    for (const row of states) {
      const summary = summaries.get(String(row.session))
      if (!summary) continue
      const status = observedStatus(row)
      const historical =
        row.kind === 'run' && !activeRun.includes(String(row.status)) && row.unknown_effect === 1
      if (historical) summary.historicalUnknown++
      // 一个 Run 只计一次类别；后台 Job 仍按真实独立标识逐项统计。
      if (status === 'awaiting' && Number(row.pending) > 0) summary.approval += Number(row.pending)
      else if (
        row.unknown_effect === 1 ||
        ['awaiting', 'paused', 'reconcile', 'interrupted', 'failed'].includes(status)
      )
        summary.attention++
      else if (status === 'running') summary.running++
    }
  }
  return {
    observedAt,
    truncated: rows.length > cap,
    items,
    sessions: Object.fromEntries(summaries),
  }
}
