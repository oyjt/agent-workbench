import type { DatabaseSync } from 'node:sqlite'
import type { Entry } from '@agent-workbench/protocol/api'
import { stableHash } from '../agent/prompt.ts'
import { associateSources, historyToken, type HistorySourceGroup } from './history-projection.ts'

/** 真实推理事件可能早于权威检查点；此时不创建展示项，下一个检查点会读取事件。 */
export function refreshReasoningTiming(
  db: DatabaseSync,
  run: string,
  ordinal: number,
  hash: string,
  durationMs: number
) {
  const row = db
    .prepare(
      'SELECT session,ordinal,entry_json FROM history_entries WHERE view=? AND reasoning_key=?'
    )
    .get(run, `${ordinal}:${hash}`)
  if (!row) return
  const entry = JSON.parse(String(row.entry_json)) as Entry
  if (entry.role !== 'reasoning' || stableHash(entry.text) !== hash)
    throw Error('推理展示索引不一致')
  entry.durationMs = durationMs
  // 让下一次权威写边界重新核对派生行哈希；游标不依赖推理时长。
  db.prepare(
    "UPDATE history_entries SET entry_json=?,row_hash='' WHERE session=? AND view=? AND ordinal=?"
  ).run(JSON.stringify(entry), String(row.session), run, Number(row.ordinal))
}

/** 当前真实来源事件只影响本次 Run 的答案或其末尾独立来源行；不能证明边界则由写路径完整投影。 */
export function refreshHistorySources(
  db: DatabaseSync,
  session: string,
  run: string,
  groups: readonly HistorySourceGroup[],
  kind: 'source' | 'citation'
): boolean {
  const bounds = db
    .prepare('SELECT after_user,after_message FROM history_run_bounds WHERE run=?')
    .get(run)
  const group = groups.at(-1)
  if (!bounds) return false
  if (
    !group ||
    group.afterUser !== Number(bounds.after_user) ||
    group.afterMessage !== Number(bounds.after_message)
  )
    return false
  const rows = db
    .prepare(`SELECT ordinal,entry_json FROM history_entries
    WHERE session=? AND view=? AND raw_index>? AND raw_index<=? AND json_extract(entry_json,'$.role')='assistant'
    ORDER BY ordinal`)
    .all(session, run, group.afterUser, group.afterMessage)
  if (rows.length) {
    const entries = rows.map((row) => JSON.parse(String(row.entry_json)) as Entry)
    // 保留对象引用；associateSources 可能为旧组插入独立来源占位，不写入本轮的答案范围。
    associateSources([...entries], groups)
    const update = db.prepare(
      "UPDATE history_entries SET entry_json=?,row_hash='' WHERE session=? AND view=? AND ordinal=?"
    )
    for (const [i, entry] of entries.entries())
      update.run(JSON.stringify(entry), session, run, Number(rows[i].ordinal))
    return true
  }
  if (kind === 'citation') return true // 独立来源占位不展示文字引用
  // 仅在最后可见用户就是本次 Run 的真实边界时，才能证明旧 Run 独立来源行排在其前。
  const meta = db
    .prepare('SELECT total,last_user FROM history_views WHERE session=? AND view=?')
    .get(session, run)
  if (!meta || meta.last_user !== group.afterUser) return false
  const total = Number(meta.total)
  if (total <= 0) return false
  const tail = db
    .prepare(
      'SELECT entry_json,raw_index FROM history_entries WHERE session=? AND view=? AND ordinal=?'
    )
    .get(session, run, total - 1)
  if (!tail) return false
  const previous = JSON.parse(String(tail.entry_json)) as Entry
  const standalone: Entry = { role: 'sources', text: '来源', sources: group.sources }
  if (previous.role === 'sources') {
    if (tail.raw_index !== null) return false
    db.prepare(
      "UPDATE history_entries SET entry_json=?,row_hash='' WHERE session=? AND view=? AND ordinal=?"
    ).run(JSON.stringify(standalone), session, run, total - 1)
  } else {
    db.prepare(
      `INSERT INTO history_entries(session,view,ordinal,entry_json,cursor,row_hash) VALUES(?,?,?,?,?,'')`
    ).run(session, run, total, JSON.stringify(standalone), historyToken(session, total, standalone))
    if (
      db
        .prepare('UPDATE history_views SET total=total+1 WHERE session=? AND view=? AND total=?')
        .run(session, run, total).changes !== 1
    )
      throw Error('历史来源展示索引已变化')
  }
  return true
}
