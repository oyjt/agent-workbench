/** 派生、可重建的安全展示索引。所有写入由 AppStore 权威事务持有，不参与模型历史或副作用。 */
import type { DatabaseSync } from 'node:sqlite'
import type { ModelMessage } from 'ai'
import type { Entry, HistoryPage, HistoryPageInfo } from '@agent-workbench/protocol/api'
import type { AttachmentView } from '@agent-workbench/protocol/attachments'
import { createHash } from 'node:crypto'
import { stableHash } from '../agent/prompt.ts'
import {
  actualUser,
  questionIdentity,
  visibleHistory,
  projectHistory,
  associateSources,
  redactHistoryInputs,
  historyToken,
  type HistorySourceGroup,
} from './history-projection.ts'
import {
  messageSearchLocator,
  searchableText,
  searchRanges,
  type SearchableEntry,
} from './session-search.ts'

export const committedView = 'committed'
export const historyPageSize = 50
const eagerOutputBytes = 4096
export type HistoryQuery = { before?: string; after?: string; q?: string; locate?: string }
type Row = Record<string, unknown>
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** 精确复用 JS Unicode 字面搜索，不将 LIKE/FTS 的不同 case folding 当成相同语义。 */
export function registerHistorySearch(db: DatabaseSync) {
  db.function('history_match', { deterministic: true }, (text, query) =>
    typeof text === 'string' && typeof query === 'string' && searchRanges(text, query).length
      ? 1
      : 0
  )
}
export function writeRunBounds(
  db: DatabaseSync,
  run: string,
  messages: ModelMessage[],
  offset = 0
) {
  const afterUser = messages.findLastIndex(
    (m) =>
      m.role === 'user' &&
      !(typeof m.content === 'string' && m.content.startsWith('[Workbench 续写]'))
  )
  db.prepare(
    'INSERT INTO history_run_bounds(run,after_user,after_message) VALUES(?,?,?) ON CONFLICT(run) DO UPDATE SET after_user=excluded.after_user,after_message=excluded.after_message'
  ).run(run, afterUser + offset, messages.length - 1 + offset)
}

/** 原始 ModelMessage 的完整安全参考投影；仅权威写路径调用。 */
export function replaceHistoryView(
  db: DatabaseSync,
  session: string,
  view: string,
  messages: ModelMessage[],
  timings: Map<string, number>,
  sources: HistorySourceGroup[]
) {
  writeProjectedView(
    db,
    session,
    view,
    messages,
    associateSources(visibleHistory(messages, timings), sources)
  )
}

type Prefix = ReturnType<typeof viewMeta> & { rawCount: number; reasoningCount: number }

/** 真正的可见用户边界清空工具聚合。跨前缀的审批映射不能猜测。 */
export function isIsolatedHistorySuffix(messages: ModelMessage[]) {
  const firstUser = messages.findIndex(actualUser)
  if (
    firstUser < 0 ||
    messages
      .slice(0, firstUser)
      .some((m) => m.role !== 'user' || typeof m.content !== 'string' || actualUser(m))
  )
    return false
  const requests = new Set<string>()
  for (const message of messages)
    if (Array.isArray(message.content))
      for (const part of message.content) {
        if (part.type === 'tool-approval-request') requests.add(part.approvalId)
        if (part.type === 'tool-approval-response' && !requests.has(part.approvalId)) return false
      }
  return true
}

const entryColumns =
  'session,view,ordinal,entry_json,attachments_json,search_text,global_search_text,search_role,raw_index,locator,cursor,row_hash,reasoning_key'
/** 仅在当前权威写事务内使用。原始前缀已由调用方按持久化 JSON 精确证明。 */
export function tryReplaceHistorySuffix(
  db: DatabaseSync,
  session: string,
  view: string,
  run: string,
  rawCount: number,
  suffix: ModelMessage[],
  timings: Map<string, number>,
  groups: HistorySourceGroup[],
  hasCurrentSources: boolean
): boolean {
  if (!isIsolatedHistorySuffix(suffix)) return false
  const priorGroups = hasCurrentSources ? groups.slice(0, -1) : groups
  const ownGroup = hasCurrentSources ? groups.at(-1) : undefined
  if (
    priorGroups.some((g) => g.afterMessage >= rawCount) ||
    (hasCurrentSources &&
      (!ownGroup ||
        ownGroup.afterUser < rawCount ||
        ownGroup.afterMessage !== rawCount + suffix.length - 1))
  )
    return false

  const meta = viewMeta(db, session, committedView)
  const count = db
    .prepare(
      `SELECT count(*) AS n, count(reasoning_key) AS reasoning,
        coalesce(sum(CASE WHEN ordinal<0 OR ordinal>=? OR row_hash='' THEN 1 ELSE 0 END),0) AS unsafe
        FROM history_entries WHERE session=? AND view=?`
    )
    .get(meta.total, session, committedView)
  if (Number(count?.n) !== meta.total || Number(count?.unsafe) !== 0) return false
  const prefix: Prefix = { ...meta, rawCount, reasoningCount: Number(count?.reasoning) }
  const active = db
    .prepare('SELECT total FROM history_views WHERE session=? AND view=?')
    .get(session, run)
  if (active) {
    // 同一事务检查所有前缀哈希；不把累计 JSON/哈希数组带到 JS。
    if (
      Number(active.total) < meta.total ||
      db
        .prepare(`SELECT 1 FROM history_entries c
      LEFT JOIN history_entries a ON a.session=c.session AND a.view=? AND a.ordinal=c.ordinal
      WHERE c.session=? AND c.view=? AND c.ordinal>=0 AND c.ordinal<? AND
        (a.row_hash IS NULL OR a.row_hash IS NOT c.row_hash OR c.row_hash='') LIMIT 1`)
        .get(run, session, committedView, meta.total)
    )
      return false
  } else {
    if (view === committedView) return false
    // SQL 批量复制真实显示记录+输出，保持原 ordinal、游标和引用内容；绝不跨会话复制。
    db.prepare(
      'INSERT INTO history_views(session,view,total,last_answer,last_user,last_assistant_raw,has_attachments) SELECT session,?,total,last_answer,last_user,last_assistant_raw,has_attachments FROM history_views WHERE session=? AND view=?'
    ).run(run, session, committedView)
    db.prepare(
      `INSERT INTO history_entries(${entryColumns}) SELECT session,?,ordinal,entry_json,attachments_json,search_text,global_search_text,search_role,raw_index,locator,cursor,row_hash,reasoning_key FROM history_entries WHERE session=? AND view=?`
    ).run(run, session, committedView)
    db.prepare(
      'INSERT INTO history_outputs(session,view,ordinal,output_json,output_ref) SELECT session,?,ordinal,output_json,output_ref FROM history_outputs WHERE session=? AND view=?'
    ).run(run, session, committedView)
  }
  const projected = projectHistory(suffix, timings, {
    messageOffset: rawCount,
    reasoningOffset: prefix.reasoningCount,
  })
  writeProjectedView(
    db,
    session,
    view,
    suffix,
    associateSources(projected.entries, ownGroup ? [ownGroup] : []),
    prefix
  )
  return true
}

/** 共享完整/增量投影写入语义；前缀证明成功才允许范围写入。 */
function writeProjectedView(
  db: DatabaseSync,
  session: string,
  view: string,
  messages: ModelMessage[],
  entries: Entry[],
  prefix?: Prefix
) {
  redactHistoryInputs(entries)
  const rawOffset = prefix?.rawCount ?? 0
  const entryOffset = prefix?.total ?? 0
  const lastAnswer = entries.findLastIndex(
    (entry) => entry.role === 'assistant' || entry.role === 'user'
  )
  const lastUser = entries.findLast((entry) => entry.role === 'user')?.messageIndex
  const lastAssistantRaw = messages.findLastIndex(
    (message) =>
      message.role === 'assistant' &&
      (typeof message.content === 'string'
        ? !!message.content
        : message.content.some((part) => part.type === 'text' && !!part.text))
  )
  db.prepare(
    'INSERT INTO history_views(session,view,total,last_answer,last_user,last_assistant_raw,has_attachments) VALUES(?,?,?,?,?,?,?) ON CONFLICT(session,view) DO UPDATE SET total=excluded.total,last_answer=excluded.last_answer,last_user=excluded.last_user,last_assistant_raw=excluded.last_assistant_raw,has_attachments=excluded.has_attachments'
  ).run(
    session,
    view,
    entryOffset + entries.length,
    lastAnswer < 0 ? (prefix?.lastAnswerIndex ?? -1) : entryOffset + lastAnswer,
    lastUser ?? prefix?.lastUserMessageIndex ?? null,
    lastAssistantRaw < 0 ? (prefix?.lastAssistantRaw ?? -1) : rawOffset + lastAssistantRaw,
    prefix?.hasAttachments || entries.some((e) => !!e.attachments?.length) ? 1 : 0
  )
  // 全局搜索严格沿用旧 raw 可搜索正文生成器；仅关联与真实显示定位一致的条目。
  const searchable = new Map<string, SearchableEntry>()
  for (const entry of searchableText(messages)) {
    entry.messageIndex += rawOffset
    const locator = messageSearchLocator(session, entry)
    if (locator && !searchable.has(locator)) searchable.set(locator, entry)
  }
  const existing = new Map(
    db
      .prepare(
        'SELECT ordinal,row_hash FROM history_entries WHERE session=? AND view=? AND ordinal>=?'
      )
      .all(session, view, entryOffset)
      .map((row) => [Number(row.ordinal), String(row.row_hash)])
  )
  const insert =
    db.prepare(`INSERT INTO history_entries(session,view,ordinal,entry_json,attachments_json,search_text,global_search_text,search_role,raw_index,locator,cursor,row_hash,reasoning_key)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(session,view,ordinal) DO UPDATE SET entry_json=excluded.entry_json,attachments_json=excluded.attachments_json,search_text=excluded.search_text,global_search_text=excluded.global_search_text,search_role=excluded.search_role,raw_index=excluded.raw_index,locator=excluded.locator,cursor=excluded.cursor,row_hash=excluded.row_hash,reasoning_key=excluded.reasoning_key`)
  const outputInsert =
    db.prepare(`INSERT INTO history_outputs(session,view,ordinal,output_json,output_ref) VALUES(?,?,?,?,?)
    ON CONFLICT(session,view,ordinal) DO UPDATE SET output_json=excluded.output_json,output_ref=excluded.output_ref`)
  const outputDelete = db.prepare(
    'DELETE FROM history_outputs WHERE session=? AND view=? AND ordinal=?'
  )
  let reasoningOrdinal = prefix?.reasoningCount ?? 0
  for (const [i, entry] of entries.entries()) {
    const ordinal = entryOffset + i
    const reasoningKey =
      entry.role === 'reasoning' ? reasoningOrdinal++ + ':' + stableHash(entry.text) : null
    const cursor = historyToken(session, ordinal, entry)
    const locator = messageSearchLocator(session, entry)
    const global = locator ? searchable.get(locator) : undefined
    const { attachments, ...rest } = entry
    const payload: Entry = rest
    const attachmentsJson = attachments?.length ? JSON.stringify(attachments) : null
    if (attachments && attachments.length === 0) payload.attachments = []
    const hasOutput = entry.role === 'tool' && entry.output !== undefined
    const outputJson = hasOutput ? JSON.stringify(entry.output) : undefined
    const outputRef = hasOutput ? historyToken(session, ordinal, entry, true) : undefined
    if (outputJson !== undefined && Buffer.byteLength(outputJson) > eagerOutputBytes) {
      delete payload.output
      payload.outputRef = outputRef
      payload.outputBytes = Buffer.byteLength(outputJson)
    }
    const entryJson = JSON.stringify(payload)
    const text = entry.role === 'user' || entry.role === 'assistant' ? entry.text : null
    const rowHash = hash([
      entryJson,
      attachmentsJson,
      text,
      global?.text,
      global?.role,
      entry.messageIndex,
      locator,
      cursor,
      outputJson,
      outputRef,
      reasoningKey,
    ])
    if (existing.get(ordinal) === rowHash) continue
    insert.run(
      session,
      view,
      ordinal,
      entryJson,
      attachmentsJson,
      text,
      global?.text ?? null,
      global?.role ?? null,
      entry.messageIndex ?? null,
      locator ?? null,
      cursor,
      rowHash,
      reasoningKey
    )
    if (outputJson !== undefined && outputRef)
      outputInsert.run(session, view, ordinal, outputJson, outputRef)
    else outputDelete.run(session, view, ordinal)
  }
  db.prepare('DELETE FROM history_entries WHERE session=? AND view=? AND ordinal>=?').run(
    session,
    view,
    entryOffset + entries.length
  )
  if (view === committedView) {
    // 模型分支的版本身份包括用户原始附件 payload，不能从展示文本猜测。
    const oldKeys = new Map(
      db
        .prepare(
          'SELECT raw_index,question_hash FROM history_user_keys WHERE session=? AND raw_index>=?'
        )
        .all(session, rawOffset)
        .map((row) => [Number(row.raw_index), String(row.question_hash)])
    )
    const put = db.prepare(
      'INSERT INTO history_user_keys(session,raw_index,question_hash) VALUES(?,?,?) ON CONFLICT(session,raw_index) DO UPDATE SET question_hash=excluded.question_hash'
    )
    const remove = db.prepare('DELETE FROM history_user_keys WHERE session=? AND raw_index=?')
    for (const [index, message] of messages.entries()) {
      const i = index + rawOffset
      if (!actualUser(message)) continue
      const identity = questionIdentity(message)
      if (!identity) continue
      if (oldKeys.get(i) !== identity) put.run(session, i, identity)
      oldKeys.delete(i)
    }
    for (const i of oldKeys.keys()) remove.run(session, i)
  }
}
export function deleteHistoryView(db: DatabaseSync, session: string, view: string) {
  db.prepare('DELETE FROM history_views WHERE session=? AND view=?').run(session, view)
}
function viewMeta(db: DatabaseSync, session: string, view: string) {
  const row = db
    .prepare(
      'SELECT total,last_answer,last_user,last_assistant_raw,has_attachments FROM history_views WHERE session=? AND view=?'
    )
    .get(session, view)
  if (!row) throw Error('历史展示索引缺失；请检查数据目录')
  return {
    total: Number(row.total),
    lastAnswerIndex: Number(row.last_answer),
    lastUserMessageIndex: row.last_user == null ? undefined : Number(row.last_user),
    lastAssistantRaw: Number(row.last_assistant_raw),
    hasAttachments: row.has_attachments === 1,
  }
}
function parseRow(row: Row): Entry {
  const entry = JSON.parse(String(row.entry_json)) as Entry
  if (row.attachments_json != null)
    entry.attachments = JSON.parse(String(row.attachments_json)) as AttachmentView[]
  return entry
}
function tokenIndex(value: string) {
  if (!/^\d{1,10}\.[0-9a-f]{64}$/.test(value)) throw Error('历史游标无效')
  return Number(value.split('.')[0])
}
function verifiedIndex(db: DatabaseSync, session: string, view: string, value: string) {
  const index = tokenIndex(value)
  const row = db
    .prepare('SELECT cursor FROM history_entries WHERE session=? AND view=? AND ordinal=?')
    .get(session, view, index)
  if (row?.cursor !== value) throw Error('历史位置已变化，请重新打开会话')
  return index
}
/** 真正的复合键范围读取：页最多 50 个展示条目，未请求的大输出不读取。 */
export function indexedHistoryPage(
  db: DatabaseSync,
  session: string,
  view: string,
  query: HistoryQuery = {}
): HistoryPage {
  const meta = viewMeta(db, session, view),
    total = meta.total
  let end = total,
    start = Math.max(0, end - historyPageSize),
    match = -1
  if (query.q?.trim()) {
    const row = db
      .prepare(
        'SELECT ordinal FROM history_entries WHERE session=? AND view=? AND search_text IS NOT NULL AND history_match(search_text,?)=1 ORDER BY ordinal LIMIT 1'
      )
      .get(session, view, query.q.trim())
    if (row) match = Number(row.ordinal)
  }
  if (query.locate) {
    const row = db
      .prepare(
        'SELECT ordinal FROM history_entries WHERE session=? AND view=? AND locator=? ORDER BY ordinal LIMIT 1'
      )
      .get(session, view, query.locate)
    if (!row) throw Error('消息位置已变化，请重新搜索')
    match = Number(row.ordinal)
  }
  if (query.before) {
    end = verifiedIndex(db, session, view, query.before)
    start = Math.max(0, end - historyPageSize)
  } else if (query.after) {
    start = verifiedIndex(db, session, view, query.after) + 1
    end = Math.min(total, start + historyPageSize)
  } else if (match >= 0 && match < start) {
    start = Math.max(0, match - Math.floor(historyPageSize / 2))
    end = Math.min(total, start + historyPageSize)
  }
  const rows = db
    .prepare(
      'SELECT ordinal,entry_json,attachments_json,cursor FROM history_entries WHERE session=? AND view=? AND ordinal>=? AND ordinal<? ORDER BY ordinal LIMIT 50'
    )
    .all(session, view, start, end)
  if (rows.length !== end - start) throw Error('历史展示索引不完整')
  const info: HistoryPageInfo = {
    start,
    end,
    total,
    previous: start > 0 && rows[0] ? String(rows[0].cursor) : undefined,
    next: end < total && rows.length ? String(rows.at(-1)!.cursor) : undefined,
    matchIndex: match >= 0 ? match : undefined,
    lastAnswerIndex: meta.lastAnswerIndex,
    lastUserMessageIndex: meta.lastUserMessageIndex,
    hasAttachments: meta.hasAttachments,
  }
  return { ...info, entries: rows.map(parseRow) }
}
export function indexedHistoryOutput(db: DatabaseSync, session: string, view: string, ref: string) {
  const index = tokenIndex(ref)
  const row = db
    .prepare(
      'SELECT output_json,output_ref FROM history_outputs WHERE session=? AND view=? AND ordinal=?'
    )
    .get(session, view, index)
  if (!row || row.output_ref !== ref) throw Error('历史位置已变化，请重新打开会话')
  return { output: JSON.parse(String(row.output_json)) as unknown }
}
export function indexedHistoryAttachments(db: DatabaseSync, session: string, view: string) {
  viewMeta(db, session, view)
  return db
    .prepare(
      'SELECT attachments_json FROM history_entries WHERE session=? AND view=? AND attachments_json IS NOT NULL ORDER BY ordinal'
    )
    .all(session, view)
    .flatMap((row) => JSON.parse(String(row.attachments_json)) as AttachmentView[])
}
/** 显式未分页调用：完整安全展示记录，不读原始累计 JSON。 */
export function indexedFullHistory(db: DatabaseSync, session: string, view: string): Entry[] {
  const meta = viewMeta(db, session, view)
  const rows = db
    .prepare(`SELECT e.entry_json,e.attachments_json,o.output_json
    FROM history_entries e LEFT JOIN history_outputs o ON o.session=e.session AND o.view=e.view AND o.ordinal=e.ordinal
    WHERE e.session=? AND e.view=? ORDER BY e.ordinal`)
    .all(session, view)
  if (rows.length !== meta.total) throw Error('历史展示索引不完整')
  return rows.map((row) => {
    const entry = parseRow(row)
    if (row.output_json != null) {
      entry.output = JSON.parse(String(row.output_json))
      delete entry.outputRef
      delete entry.outputBytes
    }
    return entry
  })
}
export function historyQuestion(db: DatabaseSync, session: string, at?: number) {
  const row =
    at === undefined
      ? db
          .prepare(
            'SELECT raw_index,question_hash FROM history_user_keys WHERE session=? ORDER BY raw_index DESC LIMIT 1'
          )
          .get(session)
      : db
          .prepare(
            'SELECT raw_index,question_hash FROM history_user_keys WHERE session=? AND raw_index=?'
          )
          .get(session, at)
  return row ? { index: Number(row.raw_index), hash: String(row.question_hash) } : undefined
}
export function firstHistoryQuestionAt(db: DatabaseSync, session: string, from: number) {
  const row = db
    .prepare(
      'SELECT raw_index,question_hash FROM history_user_keys WHERE session=? AND raw_index>=? ORDER BY raw_index LIMIT 1'
    )
    .get(session, from)
  return row ? { index: Number(row.raw_index), hash: String(row.question_hash) } : undefined
}
export function historyAnsweredAfter(db: DatabaseSync, session: string, from: number) {
  return viewMeta(db, session, committedView).lastAssistantRaw > from
}
