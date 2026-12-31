import { presetIdSchema, type PresetId } from '@agent-workbench/protocol/api'
import {
  type SearchMode,
  type WebSource,
  searchModeSchema,
  webSourceSchema,
} from '@agent-workbench/protocol/search'
import type { ModelBinding } from './scope.ts'
import { assertPortableHistory } from './switch-history.ts'
import {
  committedView,
  deleteHistoryView,
  registerHistorySearch,
  replaceHistoryView,
  isIsolatedHistorySuffix,
  tryReplaceHistorySuffix,
  writeRunBounds,
} from './history-index.ts'
import { actualUser } from './history-projection.ts'
import { searchEntryMatch, type SearchableEntry } from './session-search.ts'
export { searchRanges } from './session-search.ts'
import { stableHash } from '../agent/prompt.ts'
import { deliveryRequirement } from '../agent/completion.ts'
import {
  turnOptionsSchema,
  type TurnOptions,
  type FileChange,
  type FileChangeProposal,
  type SessionSearchMatch,
  type SessionMeta,
} from '@agent-workbench/protocol/api'
import {
  summarizeUsage,
  metricSchema,
  type UsageMetric,
  type CallMetric,
  type ToolDelta,
} from '../agent/metrics.ts'
import type { RequestContextEstimate } from '@agent-workbench/protocol/context'
import {
  archiveEntryBytes,
  archiveSessionBytes,
  archiveReadBytes,
  eligibleArchiveOutput,
  planContextCompaction,
  utf8Prefix,
  type ContextChange,
} from '../agent/context-snapshot.ts'
import { DatabaseSync } from 'node:sqlite'
import { questionSchema, validateAnswer } from '@agent-workbench/protocol/question'
import { refreshReasoningTiming, refreshHistorySources } from './history-event-refresh.ts'
import { initializeSchema } from './schema.ts'
import { projectTests } from './project-tests.ts'
import { toolTimings } from '../agent/tool-timing.ts'
import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import {
  modelMessageSchema,
  validateModelMessages,
  type ModelMessage,
  type ToolApprovalResponse,
  type UserContent,
} from 'ai'
import { z } from 'zod'
import {
  planSchema,
  runPauseReasonSchema,
  runBudgetReasonSchema,
  observedProviderFinishReason,
  type ProviderFinishReason,
  deliveryRequirementSchema,
  deliveryCheckSchema,
  type DeliveryCheck,
  continuationMetadataSchema,
  runActivitySchema,
  type RunActivity,
  type ContinuationMetadata,
  type RunPauseReason,
  type RunBudgetReason,
  verificationConditionsSchema,
  verificationConditionSchema,
  type VerificationSummary,
  type VerificationStatus,
  type RecoveryObservation,
  type RecoveryRecord,
  type PlanItem,
  type RunSummary,
  type RunEvent,
  type JobSummary,
} from '@agent-workbench/protocol/run'

const sessionIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const messageSchema = z.array(modelMessageSchema)
// 仅内部写边界证明；不返回给事件 API，不是权限或副作用凭据。
const historyPrefixSchema = z.object({
  session: z.string(),
  run: z.string(),
  count: z.number().int().nonnegative(),
  raw: z.string().regex(/^[0-9a-f]{64}$/),
  canonical: z.string().regex(/^[0-9a-f]{64}$/),
})
const historyDigest = (bytes: string) => createHash('sha256').update(bytes).digest('hex')

const statuses = ['running', 'awaiting', 'paused', 'reconcile', 'completed', 'abandoned'] as const
type Status = (typeof statuses)[number]
export class QueuedTurnConflict extends Error {}
export type ChatRun = {
  id: string
  session: string
  status: Status
  messages: ModelMessage[]
  attempts: number
}
export type ApprovalRequest = {
  id: string
  toolCallId: string
  tool: string
  input: unknown
  fileProposal?: FileChangeProposal | null
}
export type Approval = ApprovalRequest & { decision?: boolean; fileChange?: FileChange }
function sessionMetadata(row: Record<string, unknown>): SessionMeta & { scope: string } {
  return {
    id: String(row.id),
    scope: String(row.scope),
    profile: row.profile ? String(row.profile) : undefined,
    workspace: row.workspace ? String(row.workspace) : undefined,
    preset: row.preset ? presetIdSchema.parse(row.preset) : undefined,
    title: String(row.title),
    pinned: row.pinned === 1,
    archived: row.archived === 1,
    parentSession: row.parent_session ? String(row.parent_session) : undefined,
    parentMessage: row.parent_message == null ? undefined : Number(row.parent_message),
    created: Number(row.created),
    updated: Number(row.updated),
  }
}
function decodeMessages(value: unknown): ModelMessage[] {
  return messageSchema.parse(JSON.parse(String(value)))
}
function decode(row: Record<string, unknown>, messages = decodeMessages(row.messages)): ChatRun {
  return {
    id: String(row.id),
    session: String(row.session),
    status: z.enum(statuses).parse(row.status),
    messages,
    attempts: Number(row.attempts),
  }
}
/** 完整已验证 JSON 前缀必须与实际写入字节一致，且有数组元素边界。 */
function appendedJsonSuffix(serialized: string, prefix: string): string | undefined {
  if (!serialized.startsWith('[') || !serialized.endsWith(']')) return
  if (prefix === '[]') return serialized
  const end = prefix.length - 1
  if (serialized[end] === ',' && serialized.startsWith(prefix.slice(0, end)))
    return '[' + serialized.slice(end + 1)
}
export function isProcessAlive(pid: unknown) {
  if (typeof pid !== 'number' || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  return (
    '{' +
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, v]) => JSON.stringify(key) + ':' + canonical(v))
      .join(',') +
    '}'
  )
}
export function inputHash(tool: string, input: unknown) {
  return createHash('sha256')
    .update(tool + '\n' + canonical(input))
    .digest('hex')
}

export class AppStore {
  readonly db: DatabaseSync
  readonly owner = randomUUID()
  constructor(path = ':memory:') {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const existed = path === ':memory:' || existsSync(path)
    this.db = new DatabaseSync(path)
    if (!existed) chmodSync(path, 0o600)
    initializeSchema(this.db)
    registerHistorySearch(this.db)
  }
  close() {
    this.db.close()
  }
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  /** 权威事务内维护展示索引；只在真实提交前缀完全一致时增量投影。 */
  private updateHistoryView(
    session: string,
    view: string,
    messages: ModelMessage[],
    run = view === committedView ? undefined : view,
    knownStartBase?: number
  ) {
    if (run) {
      // start 刚在同一事务读取已提交原文，直接使用真实前缀长度；其他写入须重新证明。
      const stored =
        knownStartBase === undefined
          ? this.db
              .prepare('SELECT messages,json_array_length(messages) AS n FROM sessions WHERE id=?')
              .get(session)
          : undefined
      const rawCount = knownStartBase ?? Number(stored?.n)
      const prefix = Number.isSafeInteger(rawCount) && rawCount >= 0 && rawCount < messages.length
      let samePrefix = knownStartBase !== undefined
      if (prefix && stored && !samePrefix) {
        const raw = String(stored.messages)
        const bytes = JSON.stringify(messages.slice(0, rawCount))
        const event = this.db
          .prepare(
            "SELECT e.data FROM run_events e JOIN chat_runs r ON r.id=e.run WHERE e.run=? AND r.session=? AND e.type='run.started' ORDER BY e.id LIMIT 1"
          )
          .get(run, session)
        const proof = historyPrefixSchema.safeParse(
          event ? JSON.parse(String(event.data)).historyPrefix : undefined
        )
        // 原始已提交字节变动/元数据无法证明时，不信任旧证明。原始字节变更还可能使旧索引失效。
        const boundProof =
          proof.success &&
          proof.data.session === session &&
          proof.data.run === run &&
          proof.data.count === rawCount
        const rawMismatch = boundProof && proof.data.raw !== historyDigest(raw)
        if (!rawMismatch) {
          samePrefix =
            raw === bytes || (boundProof && proof.data.canonical === historyDigest(bytes))
        }
      }
      if (prefix && samePrefix) {
        const suffix = decodeMessages(JSON.stringify(messages.slice(rawCount)))
        if (isIsolatedHistorySuffix(suffix)) {
          writeRunBounds(this.db, run, suffix, rawCount)
          if (
            tryReplaceHistorySuffix(
              this.db,
              session,
              view,
              run,
              rawCount,
              suffix,
              this.reasoningTimings(session),
              this.webSources(session),
              this.webRunSources(run).length > 0
            )
          )
            return
        }
      }
    }
    // 无法证明边界时仍由现有完整投影保证同一事务一致性，不在读接口回退。
    const canonical = decodeMessages(JSON.stringify(messages))
    if (run) writeRunBounds(this.db, run, canonical)
    replaceHistoryView(
      this.db,
      session,
      view,
      canonical,
      this.reasoningTimings(session),
      this.webSources(session)
    )
  }
  /** 仅在写入真实来源/引用/推理事件时刷新当前检查点；GET 不调用。 */
  private updateActiveHistory(run: string) {
    const row = this.db
      .prepare("SELECT session,messages FROM chat_runs WHERE id=? AND status='running'")
      .get(run)
    if (!row) throw Error('运行展示索引已失效')
    this.updateHistoryView(String(row.session), run, decodeMessages(row.messages))
  }
  ensureSession(
    id: string,
    scope: string,
    profile?: string,
    workspace?: string,
    binding?: ModelBinding,
    preset?: PresetId
  ) {
    sessionIdSchema.parse(id)
    this.transaction(() => {
      const inserted = this.db
        .prepare(
          'INSERT OR IGNORE INTO sessions(id,scope,created,updated,profile,workspace) VALUES (?,?,?,?,?,?)'
        )
        .run(id, scope, Date.now(), Date.now(), profile ?? null, workspace ?? null)
      const stored = this.db
        .prepare('SELECT scope,profile,workspace FROM sessions WHERE id=?')
        .get(id)
      if (
        stored?.scope !== scope ||
        stored.profile !== (profile ?? null) ||
        stored.workspace !== (workspace ?? null)
      )
        throw Error('会话配置已变化，请选择其他会话 ID')
      if (inserted.changes === 1) {
        if (binding) this.saveModelBinding(id, binding)
        if (preset) this.savePreset(id, preset)
        this.updateHistoryView(id, committedView, [])
      } else if (this.session(id).preset && this.session(id).preset !== preset)
        throw Error('会话预设已变化')
    })
  }
  private savePreset(session: string, preset: PresetId) {
    this.db
      .prepare('INSERT INTO session_presets(session,preset) VALUES (?,?)')
      .run(session, presetIdSchema.parse(preset))
  }
  private saveModelBinding(session: string, binding: ModelBinding) {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO session_model_bindings(session,safety_scope,service_scope) VALUES (?,?,?)'
      )
      .run(session, binding.safetyScope, binding.serviceScope)
    const stored = this.modelBinding(session)
    if (stored?.safetyScope !== binding.safetyScope || stored.serviceScope !== binding.serviceScope)
      throw Error('会话权限配置已变化')
  }
  modelBinding(session: string): ModelBinding | undefined {
    const row = this.db
      .prepare('SELECT safety_scope,service_scope FROM session_model_bindings WHERE session=?')
      .get(session)
    return row
      ? { safetyScope: String(row.safety_scope), serviceScope: String(row.service_scope) }
      : undefined
  }
  /** 不绕开当前会话未完成、未核实操作和后台任务。 */
  canSwitchModel(session: string) {
    const source = this.session(session)
    return (
      !source.archived &&
      !!source.workspace &&
      !!source.profile &&
      !this.activeHeader(session) &&
      !this.db
        .prepare("SELECT 1 FROM background_jobs WHERE session=? AND status='running' LIMIT 1")
        .get(session) &&
      !this.db
        .prepare(
          "SELECT 1 FROM effects e JOIN chat_runs r ON r.id=e.run WHERE r.session=? AND e.status IN ('unknown','executing') LIMIT 1"
        )
        .get(session)
    )
  }
  /** 唯一的新会话插入发生在事务内，原会话与任何运行账本保持不变。 */
  switchModel(
    source: string,
    target: string,
    destination: {
      profile: string
      workspace: string
      scope: string
      binding: ModelBinding
      supportsImages: boolean
      preset?: PresetId
    },
    verifiedSource?: { scope: string; binding: ModelBinding }
  ) {
    this.transaction(() => {
      const session = this.session(source)
      if (!this.canSwitchModel(source)) throw Error('会话存在未完成、未核实操作或不可切换')
      if (session.preset && session.preset !== destination.preset)
        throw Error('切换模型不能改变预设')
      if (session.workspace !== destination.workspace) throw Error('切换模型不能变更工作区')
      if (session.scope === destination.scope) throw Error('请选择其他模型配置')
      const binding =
        this.modelBinding(source) ??
        (verifiedSource?.scope === session.scope ? verifiedSource.binding : undefined)
      if (!binding || binding.safetyScope !== destination.binding.safetyScope)
        throw Error('无法确认原会话权限与目标一致，禁止切换')
      const history = this.history(source)
      assertPortableHistory(history, {
        sameService: binding.serviceScope === destination.binding.serviceScope,
        supportsImages: destination.supportsImages,
      })
      const now = Date.now()
      this.db
        .prepare(
          'INSERT INTO sessions(id,scope,profile,workspace,title,parent_session,messages,created,updated) VALUES (?,?,?,?,?,?,?,?,?)'
        )
        .run(
          sessionIdSchema.parse(target),
          destination.scope,
          destination.profile,
          destination.workspace,
          session.title.slice(0, 100) + ' · 模型分支',
          source,
          JSON.stringify(history),
          now,
          now
        )
      this.saveModelBinding(target, destination.binding)
      if (destination.preset) this.savePreset(target, destination.preset)
      this.updateHistoryView(target, committedView, history)
    })
    return this.session(target)
  }
  session(id: string) {
    const row = this.db
      .prepare(
        'SELECT id,scope,profile,workspace,title,pinned,archived,parent_session,parent_message,created,updated,(SELECT preset FROM session_presets WHERE session=sessions.id) AS preset FROM sessions WHERE id=?'
      )
      .get(sessionIdSchema.parse(id))
    if (!row) throw Error('会话不存在')
    return sessionMetadata(row)
  }
  /** 单次有序读取；非空查询只匹配已提交、实际可展示的正文，绝不扫描原始 JSON 子串。 */
  listSessionOverview(
    scope: string,
    query = '',
    archived = false,
    compatible?: (session: SessionMeta & { scope: string }) => boolean
  ) {
    const target = query.trim()
    const columns =
      'id,scope,profile,workspace,title,pinned,archived,parent_session,parent_message,created,updated,(SELECT preset FROM session_presets WHERE session=sessions.id) AS preset'
    // 相关子查询在 SQLite 内按已提交可见正文的有序索引定位首个真实匹配；
    // 标题/正文保持字面 Unicode 规则，单条 SQL 有序返回最多 200 会话，不读取原始 JSON。
    const selectMatch = target
      ? ',e.global_search_text AS history_search_text,e.search_role AS history_search_role,e.raw_index AS history_search_raw'
      : ''
    const joinHistory = target
      ? ` LEFT JOIN history_entries e ON e.session=sessions.id AND e.view='committed' AND e.ordinal=(
      SELECT ordinal FROM history_entries WHERE session=sessions.id AND view='committed' AND global_search_text IS NOT NULL
      AND history_match(global_search_text,?)=1 ORDER BY ordinal LIMIT 1)`
      : ''
    const filter = target ? ' AND (e.ordinal IS NOT NULL OR history_match(title,?)=1)' : ''
    const rows = this.db
      .prepare(
        'SELECT ' +
          columns +
          selectMatch +
          ' FROM sessions' +
          joinHistory +
          ' WHERE archived=?' +
          filter +
          ' ORDER BY pinned DESC,updated DESC,id LIMIT 200'
      )
      .iterate(...(target ? [target, archived ? 1 : 0, target] : [archived ? 1 : 0]))
    const results: (SessionMeta & { compatible: boolean; searchMatch?: SessionSearchMatch })[] = []
    for (const row of rows) {
      const metadata = sessionMetadata(row)
      const role = row.history_search_role
      const matching: SearchableEntry | undefined =
        (role === 'user' || role === 'assistant') && typeof row.history_search_text === 'string'
          ? { role, text: row.history_search_text, messageIndex: Number(row.history_search_raw) }
          : undefined
      const searchMatch = target
        ? searchEntryMatch(metadata.id, metadata.title, matching, target)
        : undefined
      if (target && !searchMatch) continue
      const { scope: stored, ...session } = metadata
      results.push({
        ...session,
        compatible: compatible ? compatible(metadata) : stored === scope,
        ...(searchMatch ? { searchMatch } : {}),
      })
      if (results.length >= 200) break
    }
    return results
  }
  /** 元数据变更不改变模型消息、运行检查点或审批账本。 */
  updateSession(id: string, patch: { title?: string; pinned?: boolean; archived?: boolean }) {
    this.transaction(() => {
      const current = this.session(id)
      if (
        patch.archived === true &&
        (this.activeRow(id) ||
          this.db
            .prepare("SELECT pid FROM background_jobs WHERE session=? AND status='running'")
            .all(id)
            .some((r) => isProcessAlive(r.pid)))
      )
        throw Error('未完成任务不能归档')
      const title =
        patch.title === undefined
          ? current.title
          : z.string().trim().min(1).max(120).parse(patch.title)
      this.db
        .prepare('UPDATE sessions SET title=?,pinned=?,archived=? WHERE id=?')
        .run(
          title,
          (patch.pinned ?? current.pinned) ? 1 : 0,
          (patch.archived ?? current.archived) ? 1 : 0,
          id
        )
    })
    return this.session(id)
  }
  deleteSession(id: string) {
    this.transaction(() => {
      this.session(id)
      if (
        this.activeRow(id) ||
        this.db
          .prepare("SELECT pid FROM background_jobs WHERE session=? AND status='running'")
          .all(id)
          .some((r) => isProcessAlive(r.pid))
      )
        throw Error('运行中的会话不能删除')
      this.db.prepare('DELETE FROM sessions WHERE id=?').run(id)
    })
  }
  /** 分支仅复制已完成的模型消息，不复制 Run、审批或副作用账本。 */
  forkSession(source: string, target: string, before?: number, verifiedBinding?: ModelBinding) {
    this.transaction(() => {
      const session = this.session(source),
        history = this.history(source)
      if (this.activeRow(source)) throw Error('未完成任务不能分支')
      let messages = history
      if (before !== undefined) {
        const message = history[before]
        if (
          !Number.isInteger(before) ||
          message?.role !== 'user' ||
          (typeof message.content === 'string' &&
            (message.content.startsWith('[Workbench 当前运行上下文数据') ||
              message.content.startsWith('[Workbench 续写]')))
        )
          throw Error('仅能从已完成的用户消息创建分支')
        messages = history.slice(0, before)
      }
      sessionIdSchema.parse(target)
      const now = Date.now()
      this.db
        .prepare(
          'INSERT INTO sessions(id,scope,profile,workspace,title,parent_session,parent_message,messages,created,updated) VALUES (?,?,?,?,?,?,?,?,?,?)'
        )
        .run(
          target,
          session.scope,
          session.profile ?? null,
          session.workspace ?? null,
          session.title.slice(0, 108) + ' · 分支',
          source,
          before ?? null,
          JSON.stringify(messageSchema.parse(messages)),
          now,
          now
        )
      const binding = this.modelBinding(source) ?? verifiedBinding
      if (binding) this.saveModelBinding(target, binding)
      if (session.preset) this.savePreset(target, session.preset)
      this.updateHistoryView(target, committedView, messages)
    })
    return this.session(target)
  }
  /** 优先保留请求会话及祖先路径，再广度遍历真实后代；不读取历史消息。 */
  sessionLineage(requested: string) {
    const cap = 100
    const columns =
      'id,scope,profile,workspace,title,pinned,archived,parent_session,parent_message,created,updated,(SELECT preset FROM session_presets WHERE session=sessions.id) AS preset'
    const one = this.db.prepare('SELECT ' + columns + ' FROM sessions WHERE id=?')
    const children = this.db.prepare(
      'SELECT ' + columns + ' FROM sessions WHERE parent_session=? ORDER BY created,id LIMIT ?'
    )
    const first = one.get(sessionIdSchema.parse(requested))
    if (!first) throw Error('会话不存在')
    const nodes = new Map([[requested, sessionMetadata(first)]])
    const ancestors = [requested]
    let top = requested,
      root: string | undefined,
      missingParent: string | undefined,
      cycle = false,
      truncated = false
    while (true) {
      const parent = nodes.get(top)!.parentSession
      if (!parent) {
        root = top
        break
      }
      if (nodes.has(parent)) {
        cycle = true
        break
      }
      if (nodes.size >= cap) {
        truncated = true
        break
      }
      const row = one.get(parent)
      if (!row) {
        missingParent = parent
        break
      }
      nodes.set(parent, sessionMetadata(row))
      top = parent
      ancestors.push(parent)
    }
    // 路径优先，避免根的宽分支挤掉当前会话。
    const queue = ancestors.reverse()
    if (missingParent) queue.unshift(missingParent) // 保留缺失父会话的真实幸存同辈，不伪造父节点
    for (let i = 0; i < queue.length; i++) {
      for (const row of children.all(queue[i]!, cap + 1)) {
        const child = sessionMetadata(row)
        if (nodes.has(child.id)) continue
        if (nodes.size >= cap) {
          truncated = true
          break
        }
        nodes.set(child.id, child)
        queue.push(child.id)
      }
      if (nodes.size >= cap) {
        // 即使恰好达上限，也要检查是否还有未纳入的真实关系。
        if (
          queue
            .slice(i + 1)
            .some((id) => children.all(id, cap + 1).some((row) => !nodes.has(String(row.id))))
        )
          truncated = true
        break
      }
    }
    return { requested, root, top, missingParent, cycle, truncated, nodes: [...nodes.values()] }
  }
  replyBranches(source: string, before: number) {
    return this.db
      .prepare(
        'SELECT id FROM sessions WHERE parent_session=? AND parent_message=? ORDER BY created,id LIMIT 64'
      )
      .all(source, before)
      .map((r) => String(r.id))
  }
  importTranscript(
    id: string,
    scope: string,
    profile: string | undefined,
    workspace: string | undefined,
    title: string,
    messages: ModelMessage[],
    binding?: ModelBinding,
    preset?: PresetId
  ) {
    this.transaction(() => {
      sessionIdSchema.parse(id)
      if (
        messages.some(
          (m) => !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string'
        )
      )
        throw Error('仅接受纯文本用户与助手消息')
      const now = Date.now()
      this.db
        .prepare(
          'INSERT INTO sessions(id,scope,profile,workspace,title,messages,created,updated) VALUES (?,?,?,?,?,?,?,?)'
        )
        .run(
          id,
          scope,
          profile ?? null,
          workspace ?? null,
          z.string().trim().min(1).max(120).parse(title),
          JSON.stringify(messageSchema.parse(messages)),
          now,
          now
        )
      if (binding) this.saveModelBinding(id, binding)
      if (preset) this.savePreset(id, preset)
      this.updateHistoryView(id, committedView, messages)
    })
  }
  history(id: string) {
    return decodeMessages(
      this.db.prepare('SELECT messages FROM sessions WHERE id=?').get(id)?.messages ?? '[]'
    )
  }
  hasUnfinishedWork() {
    return (
      !!this.db
        .prepare(
          "SELECT 1 FROM chat_runs WHERE status IN ('running','awaiting','paused','reconcile') LIMIT 1"
        )
        .get() ||
      this.db
        .prepare("SELECT pid FROM background_jobs WHERE status='running'")
        .all()
        .some((r) => isProcessAlive(r.pid))
    )
  }
  sessionMessages(session: string) {
    const active = this.activeRow(session)
    return active ? decodeMessages(active.messages) : this.history(session)
  }
  decidedApprovals(run: string): Approval[] {
    return this.db
      .prepare(
        'SELECT id,call_id,tool,input,decision FROM chat_approvals WHERE run=? AND decision IS NOT NULL ORDER BY rowid'
      )
      .all(run)
      .map((row) => ({
        id: String(row.id),
        toolCallId: String(row.call_id),
        tool: String(row.tool),
        input: JSON.parse(String(row.input)),
        decision: row.decision === 1,
        fileChange: this.fileChange(run, String(row.call_id)),
      }))
  }
  activeRow(session: string) {
    return this.db
      .prepare(
        "SELECT * FROM chat_runs WHERE session=? AND status IN ('running','awaiting','paused','reconcile')"
      )
      .get(session)
  }
  /** UI 状态不读取活动 Run 的完整 ModelMessage JSON。 */
  activeHeader(session: string) {
    return this.db
      .prepare(
        "SELECT id,status,pid FROM chat_runs WHERE session=? AND status IN ('running','awaiting','paused','reconcile')"
      )
      .get(session)
  }
  contextHash(session: string) {
    const row = this.db.prepare('SELECT hash FROM session_context WHERE session=?').get(session)
    return row ? String(row.hash) : undefined
  }
  state(session: string): {
    status: Status | 'idle'
    id?: string
    approvals?: Approval[]
    truncated?: boolean
    reason?: RunPauseReason
    budgetReason?: RunBudgetReason
    autoContinuation?: ContinuationMetadata['continuation']
    completionRepair?: { run: string; count: 1; max: 1 }
    activity?: RunActivity
  } {
    const row = this.activeHeader(session)
    if (!row) return { status: 'idle' as const }
    const storedStatus = z.enum(statuses).parse(row.status)
    const status = storedStatus === 'running' && !isProcessAlive(row.pid) ? 'paused' : storedStatus
    const id = String(row.id)
    const pause = ['paused', 'reconcile'].includes(storedStatus)
      ? this.db
          .prepare('SELECT data FROM run_events WHERE run=? AND type=? ORDER BY id DESC LIMIT 1')
          .get(id, 'run.' + storedStatus)
      : undefined
    const raw = pause ? JSON.parse(String(pause.data)) : {}
    const reason = runPauseReasonSchema.safeParse(raw?.reason)
    const budgetReason = runBudgetReasonSchema.safeParse(raw?.budgetReason)
    const automatic =
      status === 'running'
        ? this.db
            .prepare(
              "SELECT type,data FROM run_events WHERE run=? AND type IN ('run.auto_continued','run.resumed') ORDER BY id DESC LIMIT 1"
            )
            .get(id)
        : undefined
    const progress = continuationMetadataSchema.safeParse({
      continuation: {
        run: id,
        count:
          automatic?.type === 'run.auto_continued'
            ? JSON.parse(String(automatic.data)).count
            : undefined,
        max: 2,
      },
    })
    const observed =
      status === 'running'
        ? this.db
            .prepare(
              "SELECT type,data FROM run_events WHERE run=? AND type IN ('run.activity','run.attempt','run.resumed') ORDER BY id DESC LIMIT 1"
            )
            .get(id)
        : undefined
    const activity = runActivitySchema.safeParse(
      observed?.type === 'run.activity' ? JSON.parse(String(observed.data)) : undefined
    )
    return {
      status,
      id,
      approvals: this.pending(id),
      truncated: status === 'paused' && this.truncated(id),
      ...(reason.success ? { reason: reason.data } : {}),
      ...(budgetReason.success ? { budgetReason: budgetReason.data } : {}),
      ...(progress.success ? { autoContinuation: progress.data.continuation } : {}),
      ...(this.db
        .prepare("SELECT 1 FROM run_events WHERE run=? AND type='run.completion_repair' LIMIT 1")
        .get(id)
        ? { completionRepair: { run: id, count: 1 as const, max: 1 as const } }
        : {}),
      ...(activity.success && activity.data.run === id ? { activity: activity.data } : {}),
    }
  }
  /** 只记录变化的阶段，调用者须持有原 Run。 */
  recordActivity(run: ChatRun, activity: RunActivity) {
    this.transaction(() => {
      this.ownAttempt(run)
      if (activity.run !== run.id) throw Error('运行活动不属于当前任务')
      this.event(run.id, 'run.activity', runActivitySchema.parse(activity))
    })
  }
  start(
    session: string,
    input: UserContent,
    delta?: { hash: string; message?: ModelMessage },
    searchMode: SearchMode = 'auto',
    options: TurnOptions = { chatMode: 'agent' },
    expectedCompletedRun?: string,
    autoCompact?: { budget: number; archiveAvailable: boolean }
  ): ChatRun {
    return this.transaction(() => {
      if (this.activeRow(session)) {
        if (expectedCompletedRun) throw new QueuedTurnConflict('存在未完成任务，请先恢复或放弃')
        throw Error('存在未完成任务，请先恢复或放弃')
      }
      if (expectedCompletedRun) {
        try {
          this.assertContextCompactable(session)
        } catch {
          throw new QueuedTurnConflict('会话还有未完成或结果不确定的任务')
        }
        const latest = this.db
          .prepare('SELECT id,status FROM chat_runs WHERE session=? ORDER BY rowid DESC LIMIT 1')
          .get(session)
        if (
          latest?.id !== expectedCompletedRun ||
          latest.status !== 'completed' ||
          this.pending(expectedCompletedRun).length ||
          !['unconfigured', 'passed'].includes(this.verification(expectedCompletedRun).status)
        )
          throw new QueuedTurnConflict('前一轮安全完成状态已变化，请核实后手动发送')
      }
      const metadata = this.db
        .prepare('SELECT archived,title FROM sessions WHERE id=?')
        .get(session)
      if (!metadata || metadata.archived) throw Error('会话不存在或已归档')
      if (metadata.title === '新对话') {
        const title =
          typeof input === 'string'
            ? input
            : (input.find((p) => p.type === 'text')?.text ?? '附件对话')
        this.db
          .prepare('UPDATE sessions SET title=?,updated=? WHERE id=?')
          .run(title.trim().slice(0, 70) || '新对话', Date.now(), session)
      }
      const id = randomUUID(),
        rawHistory = String(
          this.db.prepare('SELECT messages FROM sessions WHERE id=?').get(session)?.messages ?? '[]'
        ),
        history = decodeMessages(rawHistory),
        messages = [
          ...history,
          ...(delta?.message ? [delta.message] : []),
          { role: 'user' as const, content: input },
        ]
      if (autoCompact) {
        // 与新轮写入同一事务；先通过所有权/队列检查，再仅处理已提交旧轮。
        // 自动尝试失败不提交任何归档/统计；正常模型预算守卫仍独立生效。
        this.db.exec('SAVEPOINT auto_context')
        try {
          this.assertContextCompactable(session)
          const plan = planContextCompaction(
            this,
            session,
            history,
            autoCompact.budget,
            'auto',
            autoCompact.archiveAvailable,
            true,
            messages.slice(history.length)
          )
          if (plan)
            this.saveContextSnapshotInTransaction(
              session,
              history,
              plan.messages,
              plan.change,
              plan.archives,
              plan.version
            )
          this.db.exec('RELEASE auto_context')
        } catch {
          this.db.exec('ROLLBACK TO auto_context; RELEASE auto_context')
        }
      }
      const serialized = JSON.stringify(messages)
      const canonicalHistory = JSON.stringify(history)
      this.db
        .prepare(
          "INSERT INTO chat_runs(id,session,status,messages,owner,pid,created,updated) VALUES (?,?,'running',?,?,?,?,?)"
        )
        .run(id, session, serialized, this.owner, process.pid, Date.now(), Date.now())
      // 仅实际 start 新增的可见用户原文才具有当前会话发送来源；导入和分支复制没有此事件。
      const userMessageIndex = messages.length - 1
      const userText =
        typeof input === 'string' ? input : input[0]?.type === 'text' ? input[0].text : ''
      const delivery = deliveryRequirement(userText, options.chatMode === 'agent')
      this.event(id, 'run.started', {
        ...(delivery ? { delivery } : {}),
        searchMode,
        ...turnOptionsSchema.parse(options),
        userMessageIndex,
        userMessageHash: stableHash([session, id, userMessageIndex, userText]),
        historyPrefix: {
          session,
          run: id,
          count: history.length,
          raw: historyDigest(rawHistory),
          canonical: historyDigest(canonicalHistory),
        },
      })
      if (delta)
        this.db.prepare('INSERT INTO run_context(run,hash) VALUES(?,?)').run(id, delta.hash)
      this.updateHistoryView(session, id, messages, id, history.length)
      // 前缀已用 SDK schema 完整验证；仅在规范 JSON 字节与本次实际持久化
      // 前缀精确相等时，复用该规范结果并校验真实新增字节。原始历史非规范
      // 时重新 JSON 解码，保持持久化后的数值形态（例如 -0 变为 0）。
      const suffix = appendedJsonSuffix(serialized, canonicalHistory)
      if (suffix !== undefined) {
        const row = this.db
          .prepare('SELECT id,session,status,attempts,messages=? AS same FROM chat_runs WHERE id=?')
          .get(serialized, id)!
        if (row.same === 1) {
          const prefix =
            rawHistory === canonicalHistory
              ? history
              : (JSON.parse(canonicalHistory) as ModelMessage[])
          return decode(row, [...prefix, ...decodeMessages(suffix)])
        }
      }
      return decode(this.db.prepare('SELECT * FROM chat_runs WHERE id=?').get(id)!)
    })
  }
  claim(session: string): ChatRun {
    return this.transaction(() => {
      const row = this.activeRow(session)
      if (!row) throw Error('没有待恢复任务')
      if (row.status === 'running' && isProcessAlive(row.pid)) throw Error('当前会话正在运行')
      const run = decode(row)
      if (run.status === 'running')
        this.event(run.id, 'recovery.observed', {
          cause: 'process_exit',
          strategy: 'resume',
          outcome: 'reported',
        } satisfies RecoveryObservation)
      this.db
        .prepare("UPDATE effects SET status='unknown' WHERE run=? AND status='executing'")
        .run(run.id)
      // 长度结束已持久化，但安全末段尚未提交时，绝不能把不完整工具链交给 SDK。
      const uncommittedLength = this.db
        .prepare(
          "SELECT 1 FROM run_events e WHERE e.run=? AND e.type='model.finished' AND json_extract(e.data,'$.finishReason')='length' AND NOT EXISTS(SELECT 1 FROM run_events boundary WHERE boundary.run=e.run AND boundary.id>e.id AND (boundary.type IN ('model.finished','run.auto_continued','run.awaiting','run.completed') OR (boundary.type='run.paused' AND json_extract(boundary.data,'$.reason')='length'))) LIMIT 1"
        )
        .get(run.id)
      if (
        uncommittedLength ||
        run.status === 'reconcile' ||
        this.hasUnknown(run.id) ||
        this.hasOrphanEffect(run.id, run.messages)
      ) {
        this.db
          .prepare("UPDATE chat_runs SET status='reconcile',owner=NULL,pid=NULL WHERE id=?")
          .run(run.id)
        this.event(run.id, 'recovery.observed', {
          cause: this.hasUnknown(run.id) ? 'unknown_effect' : 'checkpoint_incomplete',
          strategy: 'reconcile',
          outcome: 'blocked',
        } satisfies RecoveryObservation)
        this.event(run.id, 'run.reconcile', { reason: 'uncertain-effect-or-checkpoint' })
        return { ...run, status: 'reconcile' }
      }
      const approvals = this.pending(run.id)
      if (approvals.some((a) => a.decision === undefined)) return { ...run, status: 'awaiting' }
      let messages = run.messages
      const continuation = this.truncated(run.id)
      if (
        continuation &&
        !validateModelMessages({
          messages,
          allowTrailingPendingToolCalls: false,
        }).valid
      ) {
        this.db
          .prepare("UPDATE chat_runs SET status='reconcile',owner=NULL,pid=NULL WHERE id=?")
          .run(run.id)
        this.event(run.id, 'recovery.observed', {
          cause: 'checkpoint_incomplete',
          strategy: 'reconcile',
          outcome: 'blocked',
        } satisfies RecoveryObservation)
        this.event(run.id, 'run.reconcile', { reason: 'length-unsafe' })
        return { ...run, status: 'reconcile' }
      }
      if (continuation) {
        // 显式恢复已截断回答；保留已检查点的产物，不能重新发起原始用户任务。
        messages = [
          ...messages,
          {
            role: 'user',
            content:
              '[Workbench 续写] 请从上一条被截断的回答继续，不重复已生成的内容，不重放历史工具。',
          },
        ]
      }
      if (approvals.length) {
        const parts: ToolApprovalResponse[] = approvals.map((a) => ({
          type: 'tool-approval-response',
          approvalId: a.id,
          approved: a.decision === true,
          reason: a.decision ? '用户批准' : '用户拒绝',
        }))
        messages = [...messages, { role: 'tool', content: parts }]
        this.db
          .prepare('UPDATE chat_approvals SET consumed=1 WHERE run=? AND consumed=0')
          .run(run.id)
      }
      this.db
        .prepare("UPDATE chat_runs SET status='running',messages=?,owner=?,pid=? WHERE id=?")
        .run(JSON.stringify(messages), this.owner, process.pid, run.id)
      this.event(run.id, 'recovery.observed', {
        cause: approvals.length
          ? 'approval'
          : run.status === 'running'
            ? 'process_exit'
            : 'unknown',
        strategy: 'resume',
        outcome: 'resumed',
      } satisfies RecoveryObservation)
      const previousContinuation = this.continuationMode(run.id)
      const executedAfterReplan =
        previousContinuation === 'replan' &&
        !!this.db.prepare('SELECT 1 FROM tool_timings WHERE run=? LIMIT 1').get(run.id)
      this.event(
        run.id,
        'run.resumed',
        continuation || (executedAfterReplan && !approvals.length)
          ? { continuation: true, mode: 'answer' }
          : {}
      )
      this.updateHistoryView(session, run.id, messages)
      return { ...run, status: 'running', messages }
    })
  }
  searchMode(run: string): SearchMode {
    const first = this.db
      .prepare("SELECT data FROM run_events WHERE run=? AND type='run.started' ORDER BY id LIMIT 1")
      .get(run)
    return searchModeSchema.parse(
      first ? (JSON.parse(String(first.data)).searchMode ?? 'auto') : 'auto'
    )
  }
  turnOptions(run: string): TurnOptions {
    const first = this.db
      .prepare("SELECT data FROM run_events WHERE run=? AND type='run.started' ORDER BY id LIMIT 1")
      .get(run)
    const value = first ? JSON.parse(String(first.data)) : {}
    return turnOptionsSchema.parse({ chatMode: value.chatMode, reasoning: value.reasoning })
  }
  /** 自动续接事件和原始检查点同事务提交；整个过程保留当前执行所有权。 */
  continuationMode(run: string): 'answer' | 'replan' | undefined {
    const row = this.db
      .prepare(
        "SELECT type,data FROM run_events WHERE run=? AND (type IN ('run.auto_continued','run.completion_repair') OR (type='run.resumed' AND json_extract(data,'$.continuation')=1)) ORDER BY id DESC LIMIT 1"
      )
      .get(run)
    if (!row) return undefined
    return JSON.parse(String(row.data)).mode === 'replan' ? 'replan' : 'answer'
  }
  isContinuation(run: string) {
    return !!this.continuationMode(run)
  }
  autoContinuationCount(run: string) {
    return Number(
      this.db
        .prepare("SELECT count(*) AS n FROM run_events WHERE run=? AND type='run.auto_continued'")
        .get(run)?.n
    )
  }
  deliveryUserIndex(run: string) {
    const row = this.db
      .prepare("SELECT data FROM run_events WHERE run=? AND type='run.started' ORDER BY id LIMIT 1")
      .get(run)
    const index = row ? JSON.parse(String(row.data)).userMessageIndex : undefined
    return Number.isSafeInteger(index) && index >= 0 ? Number(index) : Number.MAX_SAFE_INTEGER
  }
  deliveryRequirement(run: ChatRun) {
    const row = this.db
      .prepare("SELECT data FROM run_events WHERE run=? AND type='run.started' ORDER BY id LIMIT 1")
      .get(run.id)
    if (!row) return undefined
    const data = JSON.parse(String(row.data))
    const index = this.deliveryUserIndex(run.id)
    if (data.delivery === undefined) return undefined
    const message = run.messages[index]
    if (message?.role !== 'user' || data.chatMode !== 'agent') throw Error('交付意图来源无法核实')
    const raw =
      typeof message.content === 'string'
        ? message.content
        : message.content[0]?.type === 'text'
          ? message.content[0].text
          : ''
    if (data.userMessageHash !== stableHash([run.session, run.id, index, raw]))
      throw Error('交付意图来源无法核实')
    return deliveryRequirementSchema.parse(data.delivery)
  }
  recordDelivery(run: ChatRun, check: DeliveryCheck) {
    this.transaction(() => {
      this.ownAttempt(run)
      this.event(run.id, 'run.delivery_checked', check)
    })
  }
  /** 补救只允许无外部效果/审批/后台任务的同一所有者；在再次请求之前持久化次数和正文。 */
  completionRepair(
    run: ChatRun,
    messages: ModelMessage[],
    reason: 'delivery-missing' | 'delivery-blocked' | 'completion-review'
  ) {
    return this.transaction(() => {
      this.ownAttempt(run)
      if (
        this.autoContinuationCount(run.id) >= 2 ||
        this.deliveryUserIndex(run.id) >= run.messages.length ||
        messages
          .slice(this.deliveryUserIndex(run.id))
          .some(
            (m) =>
              Array.isArray(m.content) &&
              m.content.some((part) => 'providerExecuted' in part && part.providerExecuted === true)
          ) ||
        this.db
          .prepare(
            "SELECT 1 FROM run_events WHERE run=? AND type IN ('run.completion_repair','web.fetch.attempt','web.source') LIMIT 1"
          )
          .get(run.id) ||
        this.db.prepare('SELECT 1 FROM effects WHERE run=? LIMIT 1').get(run.id) ||
        this.db.prepare('SELECT 1 FROM chat_approvals WHERE run=? LIMIT 1').get(run.id) ||
        this.db.prepare('SELECT 1 FROM run_children WHERE parent=? LIMIT 1').get(run.id) ||
        this.db.prepare('SELECT 1 FROM background_jobs WHERE run=? LIMIT 1').get(run.id) ||
        this.hasUnknown(run.id) ||
        this.hasOrphanEffect(run.id, messages) ||
        !validateModelMessages({ messages, allowTrailingPendingToolCalls: false }).valid
      )
        return undefined
      const next: ModelMessage[] = [
        ...messages,
        {
          role: 'user',
          content:
            '[Workbench 续写] 上一次模型结束，但本轮实际交付或计划尚未完成。按原用户需求实际完成剩余工作，使用已授权工具与验收，不重复已完成工作；无法执行请说明限制。',
        },
      ]
      this.db
        .prepare('UPDATE chat_runs SET messages=? WHERE id=?')
        .run(JSON.stringify(next), run.id)
      this.event(run.id, 'run.completion_repair', { count: 1, mode: 'replan', reason })
      this.updateHistoryView(run.session, run.id, next)
      return { ...run, messages: next }
    })
  }
  /** 只丢弃 SDK 明确未执行的末段工具意图；保留已完成结果及任何不确定的证据。 */
  prepareLengthContinuation(
    run: ChatRun,
    messages: ModelMessage[],
    candidates: readonly string[],
    needsReplan: boolean
  ) {
    this.ownAttempt(run)
    if (
      this.pending(run.id).length ||
      this.hasUnknown(run.id) ||
      this.hasOrphanEffect(run.id, messages)
    )
      return null
    const done = this.db.prepare('SELECT call_id,status FROM effects WHERE run=?').all(run.id)
    const results = new Set(
      messages.flatMap((m) =>
        Array.isArray(m.content)
          ? m.content.flatMap((p) => (p.type === 'tool-result' ? [p.toolCallId] : []))
          : []
      )
    )
    if (done.some((r) => r.status !== 'done' || !results.has(String(r.call_id)))) return null
    const generated = messages.slice(run.messages.length)
    const removed = new Set(candidates)
    const callIds = new Set<string>()
    for (const m of generated)
      if (Array.isArray(m.content))
        for (const part of m.content) {
          if (part.type === 'tool-call') {
            if (
              callIds.has(part.toolCallId) ||
              (part.providerExecuted && removed.has(part.toolCallId))
            )
              return null
            callIds.add(part.toolCallId)
            if (!results.has(part.toolCallId) && !removed.has(part.toolCallId)) return null
          }
          if (part.type === 'tool-approval-request' && removed.has(part.toolCallId)) return null
        }
    for (const id of removed) {
      if (
        !callIds.has(id) ||
        done.some((r) => r.call_id === id) ||
        this.db
          .prepare('SELECT 1 FROM tool_timings WHERE run=? AND call_id=? LIMIT 1')
          .get(run.id, id) ||
        this.db
          .prepare('SELECT 1 FROM chat_approvals WHERE run=? AND call_id=? LIMIT 1')
          .get(run.id, id)
      )
        return null
    }
    const latestUser = messages.findLastIndex(
      (m) =>
        m.role === 'user' &&
        !(typeof m.content === 'string' && m.content.startsWith('[Workbench 续写]'))
    )
    const completedTool = messages
      .slice(latestUser + 1)
      .some(
        (m) =>
          Array.isArray(m.content) &&
          m.content.some((p) => p.type === 'tool-result' && !removed.has(p.toolCallId))
      )
    // 仅在本轮尚无执行结果时允许重新规划；已执行任务只能续写回答。
    const mode =
      needsReplan && !completedTool && !done.length ? ('replan' as const) : ('answer' as const)
    if (removed.size && mode !== 'replan') return null
    const cleaned = [
      ...messages.slice(0, run.messages.length),
      ...generated.flatMap<ModelMessage>((m) => {
        if (m.role === 'assistant' && Array.isArray(m.content)) {
          const content = m.content.filter(
            (p) => p.type !== 'tool-call' || !removed.has(p.toolCallId)
          )
          return content.length ? [{ ...m, content }] : []
        }
        if (m.role === 'tool') {
          const content = m.content.filter(
            (p) => p.type !== 'tool-result' || !removed.has(p.toolCallId)
          )
          return content.length ? [{ ...m, content }] : []
        }
        return [m]
      }),
    ]
    const parsed = messageSchema.parse(cleaned)
    if (
      !validateModelMessages({
        messages: parsed,
        allowTrailingPendingToolCalls: false,
      }).valid
    )
      return null
    return { messages: parsed, mode, removed: [...removed] }
  }
  autoContinue(
    run: ChatRun,
    prepared: NonNullable<ReturnType<AppStore['prepareLengthContinuation']>>
  ) {
    return this.transaction(() => {
      this.ownAttempt(run)
      const count = this.autoContinuationCount(run.id)
      if (
        count >= 2 ||
        this.pending(run.id).length ||
        this.hasUnknown(run.id) ||
        this.hasOrphanEffect(run.id, prepared.messages) ||
        this.db.prepare("SELECT 1 FROM effects WHERE run=? AND status!='done' LIMIT 1").get(run.id)
      )
        return undefined
      const messages: ModelMessage[] = [
        ...prepared.messages,
        {
          role: 'user',
          content:
            prepared.mode === 'replan'
              ? '[Workbench 续写] 单次输出截断，请拆分剩余任务，重新生成未执行的工具参数；不要重复已完成工作。'
              : '[Workbench 续写] 请从上一条被截断的回答继续，不重复已生成内容，不重放历史工具。',
        },
      ]
      this.db
        .prepare('UPDATE chat_runs SET messages=? WHERE id=?')
        .run(JSON.stringify(messages), run.id)
      this.event(run.id, 'run.auto_continued', {
        count: count + 1,
        mode: prepared.mode,
        reason: 'length',
        discardedUnexecuted: prepared.removed.length,
      })
      this.updateHistoryView(run.session, run.id, messages)
      return { ...run, messages }
    })
  }
  private truncated(run: string) {
    const latest = this.db
      .prepare(
        "SELECT type,data FROM run_events WHERE run=? AND type IN ('run.paused','run.resumed') ORDER BY id DESC LIMIT 1"
      )
      .get(run)
    return latest?.type === 'run.paused' && JSON.parse(String(latest.data)).reason === 'length'
  }
  recordReasoningTiming(run: string, ordinal: number, durationMs: number, text: string) {
    this.transaction(() => {
      this.own(run)
      const hash = stableHash(text)
      this.event(run, 'reasoning.timing', { ordinal, durationMs, hash })
      refreshReasoningTiming(this.db, run, ordinal, hash, durationMs)
    })
  }
  reasoningTimings(session: string): Map<string, number> {
    const rows = this.db
      .prepare(
        "SELECT e.data FROM run_events e JOIN chat_runs r ON r.id=e.run WHERE r.session=? AND r.status!='abandoned' AND e.type='reasoning.timing' ORDER BY e.id"
      )
      .all(session)
    return new Map(
      rows.map((row) => {
        const data = JSON.parse(String(row.data))
        return [data.ordinal + ':' + data.hash, data.durationMs]
      })
    )
  }
  recordWebSource(run: string, value: WebSource) {
    const source = webSourceSchema.parse(value)
    return this.transaction(() => {
      this.own(run)
      const sources = this.webRunSources(run)
      if (sources.length >= 60 || sources.some((item) => item.url === source.url)) return false
      this.event(run, 'web.source', source)
      this.refreshWebHistory(run, 'source')
      return true
    })
  }
  /** 同一 Run 单个规范化 URL 只允许实际尝试一次；事件不保存 URL 参数或密钥。 */
  claimWebFetch(run: string, url: string) {
    this.transaction(() => {
      this.own(run)
      const hash = stableHash(url)
      if (
        this.db
          .prepare(
            "SELECT 1 FROM run_events WHERE run=? AND type='web.fetch.attempt' AND json_extract(data,'$.hash')=? LIMIT 1"
          )
          .get(run, hash)
      )
        throw Error('本轮已尝试读取该网址；请根据实际结果答复，不要重复请求')
      this.event(run, 'web.fetch.attempt', { hash })
    })
  }
  webRunSources(run: string): WebSource[] {
    return this.db
      .prepare("SELECT data FROM run_events WHERE run=? AND type='web.source' ORDER BY id")
      .all(run)
      .map((event) => webSourceSchema.parse(JSON.parse(String(event.data))))
  }
  /** 只记录 SDK text-end 的关联；不复制原始文本与供应商 metadata。 */
  recordWebCitation(run: string, text: string, urls: string[]) {
    if (!text || !urls.length) return
    this.transaction(() => {
      this.own(run)
      this.event(run, 'web.citation', {
        textHash: stableHash(text),
        urls: [...new Set(urls)].slice(0, 60),
      })
      this.refreshWebHistory(run, 'citation')
    })
  }
  private refreshWebHistory(run: string, kind: 'source' | 'citation') {
    if (kind === 'citation' && !this.webRunSources(run).length) return
    const row = this.db
      .prepare("SELECT session FROM chat_runs WHERE id=? AND status='running'")
      .get(run)
    if (!row) throw Error('运行展示索引已失效')
    const session = String(row.session)
    if (!refreshHistorySources(this.db, session, run, this.webSources(session), kind))
      this.updateActiveHistory(run)
  }
  /** 来源与实际引用是响应事件，与模型上下文分别持久化。 */
  webSources(session: string): {
    /** 当前 Run 的最后一条输入消息索引，支持普通对话及内部续写。 */
    afterUser: number
    afterMessage: number
    sources: WebSource[]
    citations: { textHash: string; urls: string[] }[]
  }[] {
    const rows = this.db
      .prepare(
        "SELECT r.id,b.after_user,b.after_message FROM chat_runs r JOIN history_run_bounds b ON b.run=r.id WHERE r.session=? AND r.status IN ('completed','running','awaiting','paused','reconcile') AND EXISTS(SELECT 1 FROM run_events e WHERE e.run=r.id AND e.type='web.source') ORDER BY r.rowid"
      )
      .all(session)
    return rows.flatMap((row) => {
      const sources = this.webRunSources(String(row.id))
      const citations = this.db
        .prepare("SELECT data FROM run_events WHERE run=? AND type='web.citation' ORDER BY id")
        .all(String(row.id))
        .map((event) =>
          z
            .object({ textHash: z.string(), urls: z.array(z.string()) })
            .parse(JSON.parse(String(event.data)))
        )
      return sources.length
        ? [
            {
              afterUser: Number(row.after_user),
              afterMessage: Number(row.after_message),
              sources,
              citations,
            },
          ]
        : []
    })
  }
  private own(run: string) {
    if (
      !this.db
        .prepare("SELECT id FROM chat_runs WHERE id=? AND owner=? AND status='running'")
        .get(run, this.owner)
    )
      throw Error('执行所有权已失效')
  }
  private ownAttempt(run: ChatRun) {
    this.own(run.id)
    if (
      !this.db
        .prepare('SELECT 1 FROM chat_runs WHERE id=? AND attempts=?')
        .get(run.id, run.attempts)
    )
      throw Error('执行尝试已失效')
  }
  attempt(run: ChatRun) {
    this.transaction(() => {
      this.ownAttempt(run)
      if (run.attempts >= 16) throw Error('请求预算耗尽')
      this.db
        .prepare(
          "UPDATE run_verification SET status='blocked',evidence='上次验收中断',checked=? WHERE run=? AND status='running'"
        )
        .run(Date.now(), run.id)
      this.db.prepare('UPDATE chat_runs SET attempts=attempts+1 WHERE id=?').run(run.id)
      run.attempts++
      this.event(run.id, 'run.attempt', { attempt: run.attempts })
    })
  }
  waiting(run: ChatRun, messages: ModelMessage[], requests: ApprovalRequest[]) {
    this.transaction(() => {
      this.ownAttempt(run)
      const count = Number(
        this.db.prepare('SELECT count(*) AS n FROM chat_approvals WHERE run=?').get(run.id)?.n
      )
      if (count + requests.length > 8) throw Error('审批预算耗尽')
      for (const a of requests) {
        this.db
          .prepare('INSERT INTO chat_approvals(run,id,call_id,tool,input) VALUES (?,?,?,?,?)')
          .run(
            run.id,
            a.id,
            a.toolCallId,
            a.tool,
            JSON.stringify(a.fileProposal === null ? {} : a.input)
          )
        if (a.fileProposal !== undefined) {
          this.db
            .prepare(
              'INSERT INTO file_changes(run,call_id,approval_id,input_hash,proposal) VALUES (?,?,?,?,?)'
            )
            .run(
              run.id,
              a.toolCallId,
              a.id,
              inputHash(a.tool, a.input),
              a.fileProposal === null ? null : JSON.stringify(a.fileProposal)
            )
          this.event(run.id, 'file.proposed', {
            callId: a.toolCallId,
            approvalId: a.id,
            available: a.fileProposal !== null,
          })
        }
      }
      this.db
        .prepare("UPDATE chat_runs SET messages=?,status='awaiting',owner=NULL,pid=NULL WHERE id=?")
        .run(JSON.stringify(messages), run.id)
      this.event(run.id, 'recovery.observed', {
        cause: 'approval',
        strategy: 'escalate',
        outcome: 'blocked',
      } satisfies RecoveryObservation)
      this.db.prepare("UPDATE run_git_reviews SET status='awaiting' WHERE run=?").run(run.id)
      this.event(run.id, 'run.awaiting', {
        approvals: requests.map((a) => ({ id: a.id, tool: a.tool, callId: a.toolCallId })),
      })
      this.updateHistoryView(run.session, run.id, messages)
    })
  }
  pending(run: string): Approval[] {
    return this.db
      .prepare(
        'SELECT id,call_id,tool,input,decision FROM chat_approvals WHERE run=? AND consumed=0 ORDER BY rowid'
      )
      .all(run)
      .map((row) => ({
        id: String(row.id),
        toolCallId: String(row.call_id),
        tool: String(row.tool),
        input: JSON.parse(String(row.input)),
        decision: row.decision === null ? undefined : row.decision === 1,
        fileChange: this.fileChange(run, String(row.call_id)),
      }))
  }
  decide(session: string, approvalId: string, allow: boolean, answer?: string) {
    this.transaction(() => {
      const previous = this.db
        .prepare(
          'SELECT a.run,a.decision,a.tool,a.input,a.answer,r.status FROM chat_approvals a JOIN chat_runs r ON a.run=r.id WHERE r.session=? AND a.id=? ORDER BY r.rowid DESC LIMIT 1'
        )
        .get(session, approvalId)
      if (!previous) throw Error('审批不存在')
      if (
        allow &&
        this.db
          .prepare(
            'SELECT 1 FROM file_changes WHERE run=? AND approval_id=? AND (proposal IS NULL OR invalidated=1)'
          )
          .get(String(previous.run), approvalId)
      )
        throw Error('拟议文件变更不可验证，请拒绝并要求重新读取')
      const decision = allow ? 1 : 0
      const response =
        previous.tool === 'ask_user' && allow
          ? validateAnswer(questionSchema.parse(JSON.parse(String(previous.input))), answer)
          : null
      if (
        (previous.tool !== 'ask_user' && answer !== undefined) ||
        (!allow && answer !== undefined)
      )
        throw Error('当前审批不接受回答')
      if (previous.decision !== null) {
        if (previous.decision !== decision || previous.answer !== response)
          throw Error('审批已作出不同决定')
        return
      }
      if (previous.status !== 'awaiting') throw Error('审批状态无效')
      this.db
        .prepare(
          'UPDATE chat_approvals SET decision=?,answer=? WHERE run=? AND id=? AND decision IS NULL'
        )
        .run(decision, response, String(previous.run), approvalId)
      this.event(String(previous.run), 'approval.decided', {
        id: approvalId,
        allow,
        tool: String(previous.tool),
      })
    })
  }
  /** 已批准且已消费的回答只读、可重复取得，不发起外部操作。 */
  userAnswer(run: string, callId: string) {
    this.own(run)
    const row = this.db
      .prepare(
        "SELECT answer FROM chat_approvals WHERE run=? AND call_id=? AND tool='ask_user' AND decision=1 AND consumed=1"
      )
      .get(run, callId)
    if (typeof row?.answer !== 'string') throw Error('缺少用户的明确回答')
    return { answer: row.answer }
  }
  complete(run: ChatRun, messages: ModelMessage[]) {
    this.transaction(() => {
      this.ownAttempt(run)
      if (!['unconfigured', 'passed'].includes(this.verification(run.id).status))
        throw Error('任务验收未通过')
      if (
        this.pending(run.id).length ||
        this.hasUnknown(run.id) ||
        this.hasOrphanEffect(run.id, messages) ||
        this.db
          .prepare("SELECT 1 FROM effects WHERE run=? AND status='executing' LIMIT 1")
          .get(run.id) ||
        this.db
          .prepare(
            "SELECT 1 FROM tool_timings WHERE run=? AND attempt=? AND status='started' LIMIT 1"
          )
          .get(run.id, run.attempts) ||
        this.db
          .prepare(
            "SELECT 1 FROM model_calls WHERE run=? AND attempt=? AND status='started' LIMIT 1"
          )
          .get(run.id, run.attempts)
      )
        throw Error('存在未结束的工具、模型请求、审批、不确定工具结果或缺失检查点')
      const delta = this.db.prepare('SELECT hash FROM run_context WHERE run=?').get(run.id)
      if (delta)
        this.db
          .prepare(
            'INSERT INTO session_context(session,hash) VALUES(?,?) ON CONFLICT(session) DO UPDATE SET hash=excluded.hash'
          )
          .run(run.session, String(delta.hash))
      const serialized = JSON.stringify(messages)
      this.db
        .prepare(
          "UPDATE chat_runs SET messages=?,status='completed',owner=NULL,pid=NULL WHERE id=?"
        )
        .run(serialized, run.id)
      this.db.prepare("UPDATE run_git_reviews SET status='completed' WHERE run=?").run(run.id)
      this.event(run.id, 'run.completed', {})
      this.updateHistoryView(run.session, committedView, messages, run.id)
      this.db
        .prepare('UPDATE sessions SET messages=?,updated=? WHERE id=?')
        .run(serialized, Date.now(), run.session)
      deleteHistoryView(this.db, run.session, run.id)
    })
  }
  pause(
    run: ChatRun,
    reason?: string,
    finalCheckpoint?: ModelMessage[],
    recovery?: RecoveryObservation,
    budgetReason?: string
  ) {
    this.transaction(() => {
      this.ownAttempt(run)
      if (finalCheckpoint) {
        const parsed = messageSchema.parse(finalCheckpoint)
        this.db
          .prepare('UPDATE chat_runs SET messages=? WHERE id=?')
          .run(JSON.stringify(parsed), run.id)
      }
      this.db
        .prepare("UPDATE effects SET status='unknown' WHERE run=? AND status='executing'")
        .run(run.id)
      const state =
        reason === 'length-unsafe' ||
        this.hasUnknown(run.id) ||
        this.hasOrphanEffect(
          run.id,
          decodeMessages(
            this.db.prepare('SELECT messages FROM chat_runs WHERE id=?').get(run.id)?.messages
          )
        )
          ? 'reconcile'
          : 'paused'
      this.db
        .prepare('UPDATE chat_runs SET status=?,owner=NULL,pid=NULL WHERE id=?')
        .run(state, run.id)
      if (recovery) this.event(run.id, 'recovery.observed', recovery)
      if (state === 'reconcile')
        this.event(run.id, 'recovery.observed', {
          cause: this.hasUnknown(run.id) ? 'unknown_effect' : 'checkpoint_incomplete',
          strategy: 'reconcile',
          outcome: 'blocked',
        } satisfies RecoveryObservation)
      this.db.prepare('UPDATE run_git_reviews SET status=? WHERE run=?').run(state, run.id)
      this.event(run.id, 'run.' + state, {
        ...(reason ? { reason } : {}),
        ...(budgetReason ? { budgetReason } : {}),
      })
      if (finalCheckpoint) this.updateHistoryView(run.session, run.id, finalCheckpoint)
    })
  }
  abandon(session: string) {
    this.transaction(() => {
      const row = this.activeRow(session)
      if (!row) return
      if (row.status === 'running' && isProcessAlive(row.pid)) throw Error('任务正在运行')
      this.db
        .prepare("UPDATE effects SET status='unknown' WHERE run=? AND status='executing'")
        .run(String(row.id))
      this.db
        .prepare("UPDATE chat_runs SET status='abandoned',owner=NULL,pid=NULL WHERE id=?")
        .run(String(row.id))
      this.event(String(row.id), 'run.abandoned', {})
      deleteHistoryView(this.db, session, String(row.id))
    })
  }
  /** 仅在持有 run 所有权时写入检查点，绝不覆盖已完成 Session 历史。 */
  checkpoint(run: ChatRun, messages: ModelMessage[], callId?: string) {
    this.transaction(() => {
      this.ownAttempt(run)
      const parsed = messageSchema.parse(messages)
      this.db
        .prepare('UPDATE chat_runs SET messages=? WHERE id=?')
        .run(JSON.stringify(parsed), run.id)
      this.event(run.id, callId ? 'model.checkpoint' : 'tool.checkpoint', {
        ...(callId ? { callId } : {}),
        attempt: run.attempts,
        messages: parsed.length,
      })
      this.updateHistoryView(run.session, run.id, parsed)
    })
  }
  // 已完成副作用但没有可信消息链：不能让模型重新生成另一 toolCallId 再执行。
  private hasOrphanEffect(run: string, messages: ModelMessage[]) {
    const results = new Set<string>(),
      calls = new Set<string>()
    for (const m of messages)
      if (Array.isArray(m.content))
        for (const p of m.content) {
          if (p.type === 'tool-result') results.add(p.toolCallId)
          if (p.type === 'tool-call') calls.add(p.toolCallId)
        }
    const approvals = new Set(
      this.db
        .prepare('SELECT call_id FROM chat_approvals WHERE run=? AND decision=1 AND consumed=1')
        .all(run)
        .map((r) => String(r.call_id))
    )
    return this.db
      .prepare("SELECT call_id FROM effects WHERE run=? AND status='done'")
      .all(run)
      .some((r) => {
        const call = String(r.call_id)
        return !results.has(call) && !(calls.has(call) && approvals.has(call))
      })
  }
  /** 事件与状态变更在调用者同一事务提交，事件不记录供应商原始请求与凭据。 */
  private event(run: string, type: string, data: unknown) {
    const now = Date.now()
    this.db
      .prepare('INSERT INTO run_events(run,type,created,data) VALUES (?,?,?,?)')
      .run(run, type, now, JSON.stringify(data))
    this.db.prepare('UPDATE chat_runs SET updated=? WHERE id=?').run(now, run)
  }
  /** 插件审计只附加脱敏事件；不修改完成状态、预算、审批、结果或 ledger。 */
  auditPluginEnd(run: ChatRun, plugins: readonly { id: string; digest: string }[]) {
    if (!plugins.length) return
    this.transaction(() => {
      const row = this.db
        .prepare('SELECT status FROM chat_runs WHERE id=? AND attempts=?')
        .get(run.id, run.attempts)
      if (!row || !['completed', 'awaiting', 'paused', 'reconcile'].includes(String(row.status)))
        return
      const insert = this.db.prepare(
        'INSERT INTO run_events(run,type,created,data) VALUES (?,?,?,?)'
      )
      for (const plugin of plugins.slice(0, 8)) {
        if (
          this.db
            .prepare(
              "SELECT 1 FROM run_events WHERE run=? AND type='plugin.audit' AND json_extract(data,'$.id')=? AND json_extract(data,'$.digest')=? AND json_extract(data,'$.attempt')=?"
            )
            .get(run.id, plugin.id, plugin.digest, run.attempts)
        )
          continue
        insert.run(
          run.id,
          'plugin.audit',
          Date.now(),
          JSON.stringify({ ...plugin, attempt: run.attempts, status: String(row.status) })
        )
      }
    })
  }
  modelIntent(run: ChatRun, callId: string, calls: { id: string; tool: string; hash: string }[]) {
    this.transaction(() => {
      this.ownAttempt(run)
      this.event(run.id, 'model.response', { callId, attempt: run.attempts, calls })
    })
  }
  plan(run: string): PlanItem[] {
    const row = this.db.prepare('SELECT items FROM run_plans WHERE run=?').get(run)
    return row ? planSchema.parse(JSON.parse(String(row.items))) : []
  }
  updatePlan(run: string, items: unknown) {
    const plan = planSchema.parse(items)
    this.transaction(() => {
      this.own(run)
      this.db
        .prepare(
          'INSERT INTO run_plans(run,items) VALUES (?,?) ON CONFLICT(run) DO UPDATE SET items=excluded.items'
        )
        .run(run, JSON.stringify(plan))
      this.event(run, 'plan.updated', { items: plan })
    })
    return plan
  }
  verification(run: string): VerificationSummary {
    const items = this.db
      .prepare('SELECT * FROM run_verification WHERE run=? ORDER BY rowid')
      .all(run)
      .map((row) => ({
        condition: verificationConditionSchema.parse(JSON.parse(String(row.condition))),
        status: String(row.status) as VerificationStatus,
        attempts: Number(row.attempts),
        ...(row.evidence === null ? {} : { evidence: String(row.evidence) }),
        ...(row.checked === null ? {} : { checkedAt: Number(row.checked) }),
      }))
    const status = !items.length
      ? 'unconfigured'
      : items.every((i) => i.status === 'passed')
        ? 'passed'
        : items.some((i) => i.status === 'passed')
          ? 'partial'
          : items.some((i) => i.status === 'failed')
            ? 'failed'
            : items.some((i) => i.status === 'blocked')
              ? 'blocked'
              : 'pending'
    return { status, items }
  }
  /** 追加验收目标，不允许覆盖已声明的目标或伪造状态。 */
  declareVerification(run: string, raw: unknown) {
    const conditions = verificationConditionsSchema.parse(raw)
    return this.transaction(() => {
      this.own(run)
      const existing = this.verification(run).items
      if (
        new Set([...existing.map((i) => i.condition.id), ...conditions.map((i) => i.id)]).size > 16
      )
        throw Error('验收条件数量超限')
      for (const condition of conditions) {
        const before = existing.find((i) => i.condition.id === condition.id)
        if (before) {
          if (stableHash(before.condition) !== stableHash(condition))
            throw Error('已声明验收条件不可修改')
          continue
        }
        this.db
          .prepare('INSERT INTO run_verification(run,id,condition) VALUES(?,?,?)')
          .run(run, condition.id, JSON.stringify(condition))
      }
      this.event(run, 'verification.declared', { count: conditions.length })
      return this.verification(run)
    })
  }
  skipVerification(run: string, id: string) {
    this.transaction(() => {
      this.own(run)
      if (
        this.db
          .prepare(
            "UPDATE run_verification SET status='skipped',evidence='模型声明暂不验证；不代表通过',checked=? WHERE run=? AND id=? AND status IN ('pending','failed','blocked','skipped')"
          )
          .run(Date.now(), run, id).changes !== 1
      )
        throw Error('当前验收条件不能跳过')
      this.event(run, 'verification.checked', { id, status: 'skipped' })
    })
  }
  beginVerification(run: string, id: string, final = false) {
    return this.transaction(() => {
      this.own(run)
      const row = this.db
        .prepare('SELECT attempts,status FROM run_verification WHERE run=? AND id=?')
        .get(run, id)
      if (!row) throw Error('验收条件不存在')
      if (row.status === 'running') return false
      if (Number(row.attempts) >= (final ? 4 : 3)) {
        this.db
          .prepare(
            "UPDATE run_verification SET status='blocked',evidence='已达到验收尝试上限',checked=? WHERE run=? AND id=?"
          )
          .run(Date.now(), run, id)
        return false
      }
      this.db
        .prepare(
          "UPDATE run_verification SET attempts=attempts+1,status='running',evidence=NULL,checked=NULL WHERE run=? AND id=?"
        )
        .run(run, id)
      return true
    })
  }
  finishVerification(
    run: string,
    id: string,
    status: 'passed' | 'failed' | 'blocked',
    evidence: string
  ) {
    this.transaction(() => {
      this.own(run)
      if (
        this.db
          .prepare(
            "UPDATE run_verification SET status=?,evidence=?,checked=? WHERE run=? AND id=? AND status='running'"
          )
          .run(status, evidence, Date.now(), run, id).changes !== 1
      )
        throw Error('验收状态已变化')
      this.event(run, 'verification.checked', { id, status })
    })
  }
  /** 429 拒绝的模型单次请求：最多一次、无已有外部效果或人工审批；原运行所有权不变。 */
  claimRateLimitRetry(run: string) {
    return this.transaction(() => {
      this.own(run)
      const first = this.db.prepare('SELECT attempts FROM chat_runs WHERE id=?').get(run)
      const modelCalls = this.db.prepare('SELECT status FROM model_calls WHERE run=?').all(run)
      if (
        first?.attempts !== 1 ||
        modelCalls.length !== 1 ||
        modelCalls[0]?.status !== 'started' ||
        this.db.prepare('SELECT 1 FROM effects WHERE run=? LIMIT 1').get(run) ||
        this.db.prepare('SELECT 1 FROM chat_approvals WHERE run=? LIMIT 1').get(run) ||
        this.db.prepare('SELECT 1 FROM run_children WHERE parent=? LIMIT 1').get(run) ||
        this.db.prepare('SELECT 1 FROM background_jobs WHERE run=? LIMIT 1').get(run) ||
        this.db
          .prepare(
            "SELECT 1 FROM run_events WHERE run=? AND type IN ('recovery.retry.claimed','model.response','model.checkpoint','tool.execution.started') LIMIT 1"
          )
          .get(run)
      )
        return false
      this.event(run, 'recovery.retry.claimed', {
        cause: 'provider_rate_limit',
        strategy: 'retry',
        outcome: 'started',
      } satisfies RecoveryObservation)
      return true
    })
  }
  /** SDK call ID 仍追踪当前请求；把已实际被 429 拒绝的第一次请求单列，计量未知。 */
  beginRateLimitRetryRequest(run: string) {
    this.transaction(() => {
      this.own(run)
      const call = this.db
        .prepare("SELECT * FROM model_calls WHERE run=? AND status='started'")
        .get(run)
      if (
        !call ||
        !this.db
          .prepare("SELECT 1 FROM run_events WHERE run=? AND type='recovery.retry.claimed'")
          .get(run)
      )
        throw Error('重试未经领取')
      const inserted = this.db
        .prepare(
          "INSERT INTO model_calls(run,attempt,call_id,provider,model,started,tool_count,status,tool_manifest,tool_delta) VALUES(?,?,?,?,?,?,?,'rejected',?,?)"
        )
        .run(
          run,
          Number(call.attempt),
          'rejected-429:' + String(call.call_id),
          String(call.provider),
          String(call.model),
          Number(call.started),
          Number(call.tool_count),
          String(call.tool_manifest ?? '{}'),
          call.tool_delta === null ? null : String(call.tool_delta)
        )
      if (inserted.changes !== 1) throw Error('重复重试记录')
      this.event(run, 'recovery.retry.request', {
        cause: 'provider_rate_limit',
        strategy: 'retry',
        outcome: 'started',
      } satisfies RecoveryObservation)
    })
  }
  recordRecovery(run: string, observation: RecoveryObservation) {
    this.transaction(() => {
      this.own(run)
      this.event(run, 'recovery.observed', observation)
    })
  }
  recovery(run: string): RecoveryRecord[] {
    return this.db
      .prepare(
        "SELECT id,created,data FROM run_events WHERE run=? AND type IN ('recovery.observed','recovery.retry.claimed','recovery.retry.request') ORDER BY id DESC LIMIT 100"
      )
      .all(run)
      .reverse()
      .map((row) => ({
        ...(JSON.parse(String(row.data)) as RecoveryObservation),
        id: Number(row.id),
        createdAt: Number(row.created),
      }))
  }
  private latestDelivery(run: string): DeliveryCheck | undefined {
    const row = this.db
      .prepare(
        "SELECT data FROM run_events WHERE run=? AND type='run.delivery_checked' ORDER BY id DESC LIMIT 1"
      )
      .get(run)
    const parsed = deliveryCheckSchema.safeParse(row ? JSON.parse(String(row.data)) : undefined)
    return parsed.success ? parsed.data : undefined
  }
  listRuns(session: string): RunSummary[] {
    return this.db
      .prepare(
        'SELECT id,session,status,attempts,created,updated FROM chat_runs WHERE session=? ORDER BY rowid DESC LIMIT 100'
      )
      .all(session)
      .map((r) => ({
        id: String(r.id),
        session: String(r.session),
        status: String(r.status),
        attempts: Number(r.attempts),
        createdAt: r.created === null ? null : Number(r.created),
        updatedAt: r.updated === null ? null : Number(r.updated),
        plan: this.plan(String(r.id)),
        verification: this.verification(String(r.id)),
        delivery: this.latestDelivery(String(r.id)),
        recovery: this.recovery(String(r.id)),
        projectTests: projectTests(this, String(r.id)),
        children: this.children(String(r.id)),
      }))
  }
  /** 子会话独立保存，只读观察；不允许重新启动未知子任务。 */
  attachChild(parent: string, session: string) {
    this.transaction(() => {
      this.own(parent)
      if (
        Number(
          this.db.prepare('SELECT COUNT(*) AS n FROM run_children WHERE parent=?').get(parent)?.n
        ) >= 2
      )
        throw Error('每次任务最多委派两个子 Agent')
      this.db.prepare('INSERT INTO run_children(parent,session) VALUES (?,?)').run(parent, session)
      this.event(parent, 'child.created', { session })
    })
  }
  childCount(parent: string) {
    return Number(
      this.db.prepare('SELECT COUNT(*) AS n FROM run_children WHERE parent=?').get(parent)?.n ?? 0
    )
  }
  children(parent: string) {
    return this.db
      .prepare(
        'SELECT c.session,r.id,r.status,r.pid FROM run_children c LEFT JOIN chat_runs r ON r.session=c.session WHERE c.parent=? ORDER BY c.rowid'
      )
      .all(parent)
      .map((r) => ({
        session: String(r.session),
        id: r.id ? String(r.id) : '',
        status:
          r.status === 'running' && !isProcessAlive(r.pid)
            ? 'interrupted'
            : String(r.status ?? 'interrupted'),
      }))
  }
  createJob(run: ChatRun, name: string) {
    return this.transaction(() => {
      this.own(run.id)
      const rows = this.db
        .prepare("SELECT pid FROM background_jobs WHERE session=? AND status='running'")
        .all(run.session)
      if (rows.filter((r) => isProcessAlive(r.pid)).length >= 2)
        throw Error('每个会话最多两个后台任务')
      if (
        this.db
          .prepare("SELECT pid FROM background_jobs WHERE status='running'")
          .all()
          .filter((r) => isProcessAlive(r.pid)).length >= 4
      )
        throw Error('工作台最多四个后台任务')
      const id = randomUUID(),
        now = Date.now()
      this.db
        .prepare(
          "INSERT INTO background_jobs(id,session,run,name,status,owner,pid,created,updated) VALUES (?,?,?,?,'running',?,?,?,?)"
        )
        .run(id, run.session, run.id, name, this.owner, process.pid, now, now)
      this.event(run.id, 'job.started', { id, name })
      return id
    })
  }
  finishJob(id: string, status: 'succeeded' | 'failed' | 'interrupted', output: unknown) {
    this.transaction(() => {
      const row = this.db
        .prepare("SELECT run FROM background_jobs WHERE id=? AND owner=? AND status='running'")
        .get(id, this.owner)
      if (!row) return
      this.db
        .prepare('UPDATE background_jobs SET status=?,output=?,updated=? WHERE id=?')
        .run(status, JSON.stringify(output), Date.now(), id)
      this.event(String(row.run), 'job.' + status, { id })
    })
  }
  jobs(session: string, statuses?: readonly string[]): JobSummary[] {
    return this.transaction(() => {
      if (statuses && !statuses.length) return []
      const conditions = statuses
        ? ' AND status IN (' + statuses.map(() => '?').join(',') + ')'
        : ''
      const rows = this.db
        .prepare(
          'SELECT * FROM background_jobs WHERE session=?' +
            conditions +
            ' ORDER BY created DESC LIMIT 100'
        )
        .all(session, ...(statuses ?? []))
      return rows.map((row) => {
        const interrupted = row.status === 'running' && !isProcessAlive(row.pid)
        if (interrupted) {
          this.db
            .prepare(
              "UPDATE background_jobs SET status='interrupted',updated=? WHERE id=? AND status='running'"
            )
            .run(Date.now(), String(row.id))
          this.event(String(row.run), 'job.interrupted', { id: String(row.id) })
        }
        return {
          id: String(row.id),
          session: String(row.session),
          run: String(row.run),
          name: String(row.name),
          status: interrupted ? 'interrupted' : String(row.status),
          createdAt: Number(row.created),
          updatedAt: interrupted ? Date.now() : Number(row.updated),
          ...(row.output ? { output: JSON.parse(String(row.output)) } : {}),
        }
      })
    })
  }
  events(session: string, run: string, after = 0): RunEvent[] {
    if (!this.db.prepare('SELECT id FROM chat_runs WHERE id=? AND session=?').get(run, session))
      throw Error('运行不存在')
    return this.db
      .prepare('SELECT * FROM run_events WHERE run=? AND id>? ORDER BY id LIMIT 200')
      .all(run, after)
      .map((r) => {
        const data = JSON.parse(String(r.data))
        if (r.type === 'run.started' && data && typeof data === 'object') delete data.historyPrefix
        return {
          id: Number(r.id),
          run: String(r.run),
          type: String(r.type),
          createdAt: Number(r.created),
          data,
        }
      })
  }
  hasUnknown(run: string) {
    return !!this.db.prepare("SELECT 1 FROM effects WHERE run=? AND status='unknown'").get(run)
  }

  /** 供应商明确拒绝 HTTP 429：保留实际请求，不能虚报 Token。 */
  rejectRateLimitedModelCall(
    run: ChatRun,
    reason: 'provider_rate_limit' | 'provider_quota' = 'provider_rate_limit'
  ) {
    this.transaction(() => {
      this.ownAttempt(run)
      const call = this.db
        .prepare("SELECT call_id FROM model_calls WHERE run=? AND attempt=? AND status='started'")
        .get(run.id, run.attempts)
      if (!call) return
      this.db
        .prepare(
          "UPDATE model_calls SET status='rejected' WHERE run=? AND attempt=? AND call_id=? AND status='started'"
        )
        .run(run.id, run.attempts, call.call_id)
      this.event(run.id, 'model.rejected', {
        callId: String(call.call_id),
        attempt: run.attempts,
        reason,
      })
    })
  }
  /** 模型调用开始/结束是独立的实际用量边界；不保存 prompt 或 raw provider metadata。 */
  beginModelCall(
    run: ChatRun,
    call: {
      callId: string
      provider: string
      modelId: string
      toolCount: number
      toolChoice?: string | null
      tools?: readonly Record<string, unknown>[]
      context?: Omit<RequestContextEstimate, 'callId' | 'run' | 'attempt' | 'createdAt'>
    }
  ) {
    this.transaction(() => {
      this.ownAttempt(run)
      const manifest = Object.fromEntries(
        (call.tools ?? []).map((tool, i) => [
          typeof tool.name === 'string' ? tool.name : 'provider-tool-' + i,
          stableHash(tool),
        ])
      )
      const prior = this.db
        .prepare(
          'SELECT m.tool_manifest FROM model_calls m JOIN chat_runs r ON m.run=r.id WHERE r.session=? ORDER BY m.rowid DESC LIMIT 1'
        )
        .get(run.session)
      const previous = (
        prior?.tool_manifest ? JSON.parse(String(prior.tool_manifest)) : null
      ) as Record<string, string> | null
      const delta: ToolDelta | null = previous
        ? {
            added: Object.keys(manifest).filter((n) => !Object.hasOwn(previous, n)),
            removed: Object.keys(previous).filter((n) => !Object.hasOwn(manifest, n)),
            changed: Object.keys(manifest).filter(
              (n) => Object.hasOwn(previous, n) && previous[n] !== manifest[n]
            ),
          }
        : null
      const inserted = this.db
        .prepare(
          "INSERT OR IGNORE INTO model_calls(run,attempt,call_id,provider,model,started,tool_count,status,tool_manifest,tool_delta) VALUES(?,?,?,?,?,?,?,'started',?,?)"
        )
        .run(
          run.id,
          run.attempts,
          call.callId,
          call.provider,
          call.modelId,
          Date.now(),
          call.toolCount,
          JSON.stringify(manifest),
          delta ? JSON.stringify(delta) : null
        )
      if (inserted.changes !== 1) throw Error('重复模型调用记录')
      this.event(run.id, 'model.started', {
        callId: call.callId,
        attempt: run.attempts,
        provider: call.provider,
        model: call.modelId,
        declaredToolCount: call.toolCount,
        toolChoice: call.toolChoice ?? null,
        declaredTools: Object.keys(manifest)
          .filter((name) => /^[a-zA-Z0-9_.-]{1,128}$/.test(name))
          .slice(0, 64),
        ...(call.context
          ? {
              context: {
                ...call.context,
                callId: call.callId,
                run: run.id,
                attempt: run.attempts,
                createdAt: Date.now(),
              },
            }
          : {}),
      })
    })
  }
  finishModelCall(
    run: ChatRun,
    callId: string,
    usage: UsageMetric,
    finishReason?: string,
    diagnostics?: {
      firstEventMs: number | null
      firstTextMs: number | null
      providerFinishReason?: ProviderFinishReason
      requestedToolCount: number
      providerToolCount: number
      invalidToolCount: number
    }
  ) {
    this.transaction(() => {
      this.ownAttempt(run)
      const updated = this.db
        .prepare(
          "UPDATE model_calls SET status='completed',usage=? WHERE run=? AND attempt=? AND call_id=? AND status='started'"
        )
        .run(JSON.stringify(metricSchema.parse(usage)), run.id, run.attempts, callId)
      if (updated.changes !== 1) throw Error('模型请求记录无法确认')
      this.event(run.id, 'model.finished', {
        callId,
        attempt: run.attempts,
        durationMs: usage.durationMs,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        ...(finishReason ? { finishReason } : {}),
        ...diagnostics,
        // 即使未来其他调用方直接提供诊断，也只允许固定枚举落库。
        providerFinishReason: observedProviderFinishReason(diagnostics?.providerFinishReason),
      })
    })
  }
  /** 事件只记录本地执行边界；无输入/输出或凭据，未知结束状态不推测。 */
  startToolTiming(run: ChatRun, callId: string, tool: string) {
    this.transaction(() => {
      this.ownAttempt(run)
      this.db
        .prepare(
          "INSERT INTO tool_timings(run,attempt,call_id,tool,started,status) VALUES (?,?,?,?,?,'started')"
        )
        .run(run.id, run.attempts, callId, tool, Date.now())
      this.event(run.id, 'tool.execution.started', { callId, tool, attempt: run.attempts })
    })
  }
  finishToolTiming(
    run: ChatRun,
    callId: string,
    tool: string,
    status: 'completed' | 'failed' | 'cancelled',
    durationMs: number
  ) {
    return this.transaction(() => {
      if (
        !this.db
          .prepare(
            "SELECT 1 FROM chat_runs WHERE id=? AND owner=? AND attempts=? AND status='running'"
          )
          .get(run.id, this.owner, run.attempts)
      )
        return false
      const updated = this.db
        .prepare(
          "UPDATE tool_timings SET status=?,duration=? WHERE run=? AND attempt=? AND call_id=? AND status='started'"
        )
        .run(status, durationMs, run.id, run.attempts, callId)
      if (updated.changes !== 1) return false
      this.event(run.id, 'tool.execution.finished', {
        callId,
        tool,
        attempt: run.attempts,
        status,
        durationMs,
      })
      return true
    })
  }
  /** 持久化 Run 的实际请求数、已报告用量与活跃时长；崩溃间隔保守计入。 */
  runBudget(run: string, now = Date.now()) {
    this.own(run)
    const calls = this.db.prepare('SELECT status,usage FROM model_calls WHERE run=?').all(run)
    let tokens = 0
    let unknown = false
    for (const call of calls) {
      // 明确 HTTP 429 拒绝单独计请求，不推测其计费；除此之外未知用量不能继续。
      if (call.status === 'rejected') continue
      const usage = call.usage ? metricSchema.parse(JSON.parse(String(call.usage))) : null
      // 归一化后的 total=null 表示无法确认完整用量，即使分项已知也不能重算。
      const total =
        usage?.inputTokens != null && usage.outputTokens != null ? usage.totalTokens : null
      if (total === null) unknown = true
      else tokens += total
    }
    let elapsed = 0
    let started: number | undefined
    for (const event of this.db
      .prepare(
        "SELECT type,created FROM run_events WHERE run=? AND type IN ('run.started','run.resumed','run.awaiting','run.paused','run.reconcile','run.completed','run.abandoned') ORDER BY id"
      )
      .all(run)) {
      const time = Number(event.created)
      if (event.type === 'run.started' || event.type === 'run.resumed') started ??= time
      else if (started !== undefined) {
        elapsed += Math.max(0, time - started)
        started = undefined
      }
    }
    if (started !== undefined) elapsed += Math.max(0, now - started)
    return { calls: calls.length, tokens, unknown, elapsed }
  }
  modelCalls(session: string): CallMetric[] {
    return this.db
      .prepare(
        'SELECT m.* FROM model_calls m JOIN chat_runs r ON r.id=m.run WHERE r.session=? ORDER BY m.rowid'
      )
      .all(session)
      .map((row) => ({
        id: String(row.call_id),
        run: String(row.run),
        attempt: Number(row.attempt),
        provider: String(row.provider),
        model: String(row.model),
        startedAt: Number(row.started),
        toolCount: Number(row.tool_count),
        toolDelta: row.tool_delta ? (JSON.parse(String(row.tool_delta)) as ToolDelta) : null,
        status:
          row.status === 'completed'
            ? 'completed'
            : row.status === 'rejected'
              ? 'rejected'
              : 'started',
        usage: row.usage ? metricSchema.parse(JSON.parse(String(row.usage))) : null,
      }))
  }
  usage(session: string) {
    const calls = this.modelCalls(session)
    const latestRun = this.db
      .prepare('SELECT id FROM chat_runs WHERE session=? ORDER BY rowid DESC LIMIT 1')
      .get(session)?.id
    const snapshot = this.db
      .prepare(
        "SELECT e.data FROM run_events e JOIN chat_runs r ON r.id=e.run WHERE r.session=? AND e.type='model.started' AND json_type(e.data,'$.context')='object' ORDER BY e.id DESC LIMIT 1"
      )
      .get(session)
    const context: RequestContextEstimate | undefined = snapshot
      ? JSON.parse(String(snapshot.data)).context
      : undefined
    return {
      context,
      session: summarizeUsage(calls),
      turn: summarizeUsage(calls.filter((c) => c.run === latestRun)),
      calls: calls.slice(-100),
      toolTimings: toolTimings(this, session),
      compactions: this.db
        .prepare(
          'SELECT id,created,detail FROM context_changes WHERE session=? ORDER BY id DESC LIMIT 50'
        )
        .all(session)
        .map((r) => ({
          id: Number(r.id),
          createdAt: Number(r.created),
          ...(JSON.parse(String(r.detail)) as ContextChange),
        })),
    }
  }
  private archiveContextInTransaction(session: string, value: unknown): string | undefined {
    const body = JSON.stringify(value)
    if (!body || Buffer.byteLength(body) > archiveEntryBytes) return undefined
    const id = stableHash(value)
    const prior = this.db
      .prepare('SELECT content FROM context_archives WHERE session=? AND id=?')
      .get(session, id)
    if (prior) {
      if (prior.content !== body) throw Error('归档内容校验失败')
      return id
    }
    const used = Number(
      this.db
        .prepare(
          'SELECT COALESCE(SUM(length(CAST(content AS BLOB))),0) AS bytes FROM context_archives WHERE session=?'
        )
        .get(session)?.bytes
    )
    if (used + Buffer.byteLength(body) > archiveSessionBytes) return undefined
    this.db
      .prepare('INSERT INTO context_archives(session,id,content) VALUES(?,?,?)')
      .run(session, id, body)
    return id
  }
  archiveContext(session: string, value: unknown) {
    return this.transaction(() => {
      const id = this.archiveContextInTransaction(session, value)
      if (!id) throw Error('归档数据超出安全上限')
      return id
    })
  }
  /** 当前执行尝试必须持有 Run，归档只能来自其已落地的唯一真实工具调用与结果。 */
  archiveToolOutputs(
    run: ChatRun,
    candidates: readonly { callId: string; tool: string; output: unknown }[]
  ) {
    return this.transaction(() => {
      this.ownAttempt(run)
      const row = this.db.prepare('SELECT session,messages FROM chat_runs WHERE id=?').get(run.id)
      if (!row || row.session !== run.session) throw Error('归档会话不匹配')
      if (candidates.length > 32) throw Error('归档候选超出安全上限')
      const candidateCounts = new Map<string, number>()
      for (const item of candidates)
        candidateCounts.set(item.callId, (candidateCounts.get(item.callId) ?? 0) + 1)
      const raw = decodeMessages(row.messages)
      const calls = new Map<string, { index: number; tool: string }[]>()
      const results = new Map<string, { index: number; tool: string; output: unknown }[]>()
      const wanted = new Set(candidates.map((item) => item.callId))
      for (let index = 0; index < raw.length; index++) {
        const message = raw[index]
        if (!Array.isArray(message.content)) continue
        for (const part of message.content) {
          if (part.type === 'tool-call' && wanted.has(part.toolCallId)) {
            const entries = calls.get(part.toolCallId) ?? []
            entries.push({
              index: message.role === 'assistant' && !part.providerExecuted ? index : -1,
              tool: part.toolName,
            })
            calls.set(part.toolCallId, entries)
          }
          if (part.type === 'tool-result' && wanted.has(part.toolCallId)) {
            const entries = results.get(part.toolCallId) ?? []
            entries.push({
              index: message.role === 'tool' ? index : -1,
              tool: part.toolName,
              output: part.output,
            })
            results.set(part.toolCallId, entries)
          }
        }
      }
      const archived = new Map<string, string>()
      const boundary = this.deliveryUserIndex(run.id)
      for (const { callId, tool, output } of candidates) {
        if (candidateCounts.get(callId) !== 1) continue
        if (!/^[a-zA-Z0-9_.:-]{1,200}$/.test(callId) || !/^[a-zA-Z0-9_.-]{1,128}$/.test(tool))
          continue
        const pairedCalls = calls.get(callId),
          pairedResults = results.get(callId)
        if (pairedCalls?.length !== 1 || pairedResults?.length !== 1) continue
        const call = pairedCalls[0],
          result = pairedResults[0]
        if (
          call.index < 0 ||
          result.index <= call.index ||
          call.tool !== tool ||
          result.tool !== tool
        )
          continue
        if (!eligibleArchiveOutput(tool, output)) continue
        const value = output as { type?: string; value?: { truncated?: unknown } }
        if (!value || (value.type !== 'text' && value.type !== 'json')) continue
        const body = JSON.stringify(output),
          id = stableHash(output)
        if (stableHash(result.output) !== id || Buffer.byteLength(body) > archiveEntryBytes)
          continue
        const recorded = this.db
          .prepare(
            "SELECT 1 FROM run_events e JOIN chat_runs r ON r.id=e.run WHERE r.session=? AND e.type='context.archived' AND json_extract(e.data,'$.id')=? AND json_extract(e.data,'$.callId')=? AND json_extract(e.data,'$.tool')=? LIMIT 1"
          )
          .get(run.session, id, callId, tool)
        if (recorded) {
          const existing = this.db
            .prepare('SELECT content FROM context_archives WHERE session=? AND id=?')
            .get(run.session, id)
          if (existing?.content === body) archived.set(callId, id)
          continue
        }
        // 导入/分支和未完成工具不能冒充本轮来源；再次恢复也需要原有实际执行证据。
        if (call.index <= boundary) continue
        const timings = this.db
          .prepare('SELECT tool,status FROM tool_timings WHERE run=? AND call_id=?')
          .all(run.id, callId)
        if (timings.length !== 1 || timings[0].tool !== tool || timings[0].status !== 'completed')
          continue
        const effect = this.db
          .prepare('SELECT tool,status FROM effects WHERE run=? AND call_id=?')
          .get(run.id, callId)
        if (effect && (effect.tool !== tool || effect.status !== 'done')) continue
        if (!this.archiveContextInTransaction(run.session, output)) continue
        this.event(run.id, 'context.archived', {
          id,
          callId,
          tool,
          bytes: Buffer.byteLength(body),
          contentType: value.type,
          upstreamTruncated:
            value.value?.truncated === true
              ? 'yes'
              : value.value?.truncated === false
                ? 'no'
                : 'unknown',
          attempt: run.attempts,
        })
        archived.set(callId, id)
      }
      return archived
    })
  }
  readContextArchive(session: string, id: string, offset = 0, query?: string) {
    const row = this.db
      .prepare('SELECT content FROM context_archives WHERE session=? AND id=?')
      .get(session, id)
    if (!row) throw Error('当前会话无此归档')
    const content = String(row.content)
    if (createHash('sha256').update(content).digest('hex') !== id) throw Error('归档内容校验失败')
    if (
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset > content.length ||
      (offset > 0 &&
        offset < content.length &&
        /[\uDC00-\uDFFF]/.test(content[offset]) &&
        /[\uD800-\uDBFF]/.test(content[offset - 1]))
    )
      throw Error('无效归档读取位置')
    if (
      query !== undefined &&
      (!query.length || query.length > 200 || /[\uD800-\uDFFF]/u.test(query))
    )
      throw Error('无效归档查询')
    const start = query === undefined ? offset : content.indexOf(query, offset)
    if (start === -1)
      return {
        id,
        offset,
        text: '',
        nextOffset: null,
        totalChars: content.length,
        totalBytes: Buffer.byteLength(content),
        matched: false,
      }
    const text = utf8Prefix(content.slice(start), archiveReadBytes)
    return {
      id,
      offset: start,
      text,
      nextOffset: start + text.length < content.length ? start + text.length : null,
      totalChars: content.length,
      totalBytes: Buffer.byteLength(content),
      ...(query === undefined ? {} : { matched: true }),
    }
  }
  contextSnapshot(session: string) {
    const row = this.db
      .prepare('SELECT source_count,source_hash,messages FROM context_snapshots WHERE session=?')
      .get(session)
    return row
      ? {
          sourceCount: Number(row.source_count),
          sourceHash: String(row.source_hash),
          messages: decodeMessages(row.messages),
        }
      : null
  }
  recordContextChange(session: string, change: ContextChange) {
    this.db
      .prepare('INSERT INTO context_changes(session,created,detail) VALUES(?,?,?)')
      .run(session, Date.now(), JSON.stringify(change))
  }
  /** 只读检查，禁止压缩触发后台任务恢复或修改执行账本。 */
  assertContextCompactable(session: string) {
    if (this.session(session).archived) throw Error('归档会话不能压缩')
    if (
      this.activeRow(session) ||
      this.db
        .prepare(
          "SELECT 1 FROM background_jobs WHERE session=? AND status IN ('running','interrupted') LIMIT 1"
        )
        .get(session) ||
      this.db
        .prepare(
          "SELECT 1 FROM effects e JOIN chat_runs r ON r.id=e.run WHERE r.session=? AND e.status IN ('unknown','executing') LIMIT 1"
        )
        .get(session)
    )
      throw Error('请先核实并完成/放弃当前任务及不确定操作')
  }
  /** 同会话已完成旧轮的权威边界和内容配对；分支/导入的未带 Run 证明历史不入选。 */
  coldTextCandidates(session: string, raw: ModelMessage[], limit: number, excluded: number[] = []) {
    const recent = raw.findLastIndex(actualUser)
    if (recent < 2 || limit < 1 || limit > 32) return []
    const rows = this.db
      .prepare(`
      SELECT r.id, b.after_user AS user_index, b.after_message AS answer_index,
        json_extract(e.data,'$.userMessageIndex') AS event_user,
        json_extract(e.data,'$.userMessageHash') AS user_hash,
        json_extract(r.messages,'$[' || b.after_user || ']') AS original_user,
        json_extract(r.messages,'$[' || b.after_message || ']') AS original_answer
      FROM chat_runs r
      JOIN history_run_bounds b ON b.run=r.id
      JOIN run_events e ON e.run=r.id AND e.type='run.started'
      WHERE r.session=? AND r.status='completed' AND r.attempts=1
        AND b.after_message=b.after_user+1 AND b.after_message<?
        AND json_array_length(r.messages)=b.after_message+1
        AND json_extract(e.data,'$.userMessageIndex')=b.after_user
        AND b.after_message NOT IN (SELECT value FROM json_each(?))
        AND EXISTS(SELECT 1 FROM model_calls m WHERE m.run=r.id AND m.status='completed')
        AND NOT EXISTS(SELECT 1 FROM run_events x WHERE x.run=r.id
          AND (x.type LIKE 'web.%' OR x.type LIKE 'verification.%' OR x.type IN ('run.completion_repair','run.auto_continued')))
        AND NOT EXISTS(SELECT 1 FROM tool_timings t WHERE t.run=r.id)
        AND NOT EXISTS(SELECT 1 FROM chat_approvals a WHERE a.run=r.id)
        AND NOT EXISTS(SELECT 1 FROM effects f WHERE f.run=r.id)
        AND NOT EXISTS(SELECT 1 FROM run_verification v WHERE v.run=r.id)
        AND NOT EXISTS(SELECT 1 FROM artifacts a WHERE a.origin_run=r.id)
        AND NOT EXISTS(SELECT 1 FROM background_jobs j WHERE j.run=r.id)
        AND NOT EXISTS(SELECT 1 FROM run_children c WHERE c.parent=r.id)
        AND length(json_extract(r.messages,'$[' || b.after_message || '].content')) >= 1600
      ORDER BY b.after_message LIMIT ?
    `)
      .all(session, recent, JSON.stringify(excluded), limit * 2)
    const indexes: number[] = [],
      seen = new Set<number>(),
      duplicate = new Set<number>()
    for (const row of rows) {
      const userIndex = Number(row.user_index),
        index = Number(row.answer_index)
      const user = raw[userIndex],
        answer = raw[index]
      if (
        !user ||
        !answer ||
        user.role !== 'user' ||
        answer.role !== 'assistant' ||
        Object.keys(user).some((key) => !['role', 'content'].includes(key))
      )
        continue
      const userText =
        typeof user.content === 'string'
          ? user.content
          : user.content.length === 1 &&
              user.content[0].type === 'text' &&
              Object.keys(user.content[0]).every((key) => ['type', 'text'].includes(key))
            ? user.content[0].text
            : undefined
      if (
        userText === undefined ||
        row.user_hash !== stableHash([session, String(row.id), userIndex, userText]) ||
        typeof row.original_user !== 'string' ||
        typeof row.original_answer !== 'string' ||
        stableHash(JSON.parse(row.original_user)) !== stableHash(user) ||
        stableHash(JSON.parse(row.original_answer)) !== stableHash(answer)
      )
        continue
      if (seen.has(index)) duplicate.add(index)
      else {
        seen.add(index)
        indexes.push(index)
      }
    }
    return indexes.filter((index) => !duplicate.has(index)).slice(0, limit)
  }
  hasContextArchive(session: string, value: unknown) {
    return !!this.db
      .prepare('SELECT 1 FROM context_archives WHERE session=? AND id=? AND content=?')
      .get(session, stableHash(value), JSON.stringify(value))
  }
  saveContextSnapshot(
    session: string,
    raw: ModelMessage[],
    messages: ModelMessage[],
    change: ContextChange,
    archives: unknown[] = [],
    version: 'safe-v1' | 'safe-v2' = 'safe-v1'
  ) {
    this.transaction(() =>
      this.saveContextSnapshotInTransaction(session, raw, messages, change, archives, version)
    )
  }
  clearContextSnapshot(session: string, raw: ModelMessage[], change: ContextChange) {
    this.transaction(() => {
      this.assertContextCompactable(session)
      if (stableHash(this.history(session)) !== stableHash(raw))
        throw Error('会话历史已经更新，撤销未提交')
      const snapshot = this.contextSnapshot(session)
      if (
        !snapshot ||
        snapshot.sourceCount > raw.length ||
        !['safe-v1:', 'safe-v2:'].some(
          (v) => snapshot.sourceHash === v + stableHash(raw.slice(0, snapshot.sourceCount))
        )
      )
        throw Error('投影来源校验失败，撤销未提交')
      this.db.prepare('DELETE FROM context_snapshots WHERE session=?').run(session)
      this.recordContextChange(session, change)
    })
  }
  private saveContextSnapshotInTransaction(
    session: string,
    raw: ModelMessage[],
    messages: ModelMessage[],
    change: ContextChange,
    archives: unknown[],
    version: 'safe-v1' | 'safe-v2'
  ) {
    this.assertContextCompactable(session)
    if (stableHash(this.history(session)) !== stableHash(raw))
      throw Error('会话历史已经更新，压缩未提交')
    for (const archive of archives)
      if (!this.archiveContextInTransaction(session, archive)) throw Error('归档数据超出安全上限')
    this.db
      .prepare(
        'INSERT INTO context_snapshots(session,source_count,source_hash,messages) VALUES(?,?,?,?) ON CONFLICT(session) DO UPDATE SET source_count=excluded.source_count,source_hash=excluded.source_hash,messages=excluded.messages'
      )
      .run(
        session,
        raw.length,
        version + ':' + stableHash(raw),
        JSON.stringify(messageSchema.parse(messages))
      )
    this.recordContextChange(session, change)
  }

  private fileChangeView(row: Record<string, unknown>): FileChange {
    const proposal =
      row.proposal === null ? null : (JSON.parse(String(row.proposal)) as FileChangeProposal)
    const status: FileChange['status'] =
      row.applied === 1 && row.effect_status === 'done' && proposal
        ? proposal.changed
          ? 'applied'
          : 'no-change'
        : row.effect_status === 'unknown' || row.effect_status === 'executing'
          ? 'uncertain'
          : row.decision === 0
            ? 'rejected'
            : row.invalidated === 1
              ? 'stale'
              : proposal === null
                ? 'unavailable'
                : row.run_status === 'abandoned'
                  ? 'abandoned'
                  : row.decision === 1
                    ? 'approved'
                    : 'proposed'
    return {
      run: String(row.run),
      approvalId: String(row.approval_id),
      callId: String(row.call_id),
      proposal,
      status,
    }
  }
  private fileChange(run: string, call: string) {
    const row = this.db
      .prepare(`SELECT f.*,a.decision,r.status AS run_status,e.status AS effect_status
      FROM file_changes f JOIN chat_approvals a ON a.run=f.run AND a.id=f.approval_id
      JOIN chat_runs r ON r.id=f.run LEFT JOIN effects e ON e.run=f.run AND e.call_id=f.call_id
      WHERE f.run=? AND f.call_id=?`)
      .get(run, call)
    return row ? this.fileChangeView(row) : undefined
  }
  unavailableFileCalls(session: string) {
    return new Set(
      this.db
        .prepare(
          'SELECT f.call_id FROM file_changes f JOIN chat_runs r ON r.id=f.run WHERE r.session=? AND f.proposal IS NULL'
        )
        .all(session)
        .map((row) => String(row.call_id))
    )
  }
  fileChangeCount(session: string) {
    return Number(
      this.db
        .prepare(
          'SELECT count(*) AS n FROM file_changes f JOIN chat_runs r ON r.id=f.run WHERE r.session=?'
        )
        .get(session)?.n ?? 0
    )
  }
  fileChanges(session: string): FileChange[] {
    this.session(session)
    return this.db
      .prepare(`SELECT f.*,a.decision,r.status AS run_status,e.status AS effect_status
      FROM file_changes f JOIN chat_approvals a ON a.run=f.run AND a.id=f.approval_id
      JOIN chat_runs r ON r.id=f.run LEFT JOIN effects e ON e.run=f.run AND e.call_id=f.call_id
      WHERE r.session=? ORDER BY f.rowid DESC LIMIT 100`)
      .all(session)
      .map((row) => this.fileChangeView(row))
  }
  /** 已有确定结果只能原样复用；不能因磁盘内容已变更就执行第二次。 */
  cachedFileEffect(run: string, call: string, tool: string, input: unknown) {
    this.own(run)
    const row = this.db
      .prepare(
        "SELECT output FROM effects WHERE run=? AND call_id=? AND input_hash=? AND status='done'"
      )
      .get(run, call, inputHash(tool, input))
    return row ? { output: JSON.parse(String(row.output)) as unknown } : null
  }
  /** 同一审批、相同输入和版本必须全部匹配。失效标记先提交，再由执行入口拒绝。 */
  verifyFileApproval(
    run: string,
    call: string,
    tool: string,
    input: unknown,
    proposal: FileChangeProposal | null
  ): boolean {
    return this.transaction(() => {
      this.own(run)
      const row = this.db
        .prepare(`SELECT f.*,a.decision,a.consumed,a.tool,a.input
        FROM file_changes f JOIN chat_approvals a ON a.run=f.run AND a.id=f.approval_id
        WHERE f.run=? AND f.call_id=?`)
        .get(run, call)
      if (!row || row.invalidated === 1 || row.applied === 1) return false
      const expected =
        row.proposal === null ? null : (JSON.parse(String(row.proposal)) as FileChangeProposal)
      const hash = inputHash(tool, input)
      const valid =
        row.decision === 1 &&
        row.consumed === 1 &&
        row.tool === tool &&
        hash === row.input_hash &&
        hash === inputHash(tool, JSON.parse(String(row.input))) &&
        !!proposal &&
        !!expected &&
        stableHash(proposal) === stableHash(expected)
      if (!valid) {
        this.db
          .prepare('UPDATE file_changes SET invalidated=1 WHERE run=? AND call_id=?')
          .run(run, call)
        this.event(run, 'file.stale', { callId: call })
      }
      return valid
    })
  }
  // 副作用不依赖 SDK callback：实际执行前事务性记账。已成功的同一调用只能复用结果。
  claimEffect(
    run: string,
    call: string,
    tool: string,
    input: unknown
  ): { kind: 'execute' } | { kind: 'cached'; output: unknown } | { kind: 'blocked' } {
    return this.transaction(() => {
      this.own(run)
      const hash = inputHash(tool, input),
        row = this.db.prepare('SELECT * FROM effects WHERE run=? AND call_id=?').get(run, call)
      if (row) {
        if (row.input_hash === hash && row.status === 'done')
          return { kind: 'cached', output: JSON.parse(String(row.output)) }
        this.db
          .prepare("UPDATE effects SET status='unknown' WHERE run=? AND call_id=?")
          .run(run, call)
        return { kind: 'blocked' }
      }
      if (this.hasUnknown(run)) return { kind: 'blocked' }
      this.db
        .prepare(
          "INSERT INTO effects(run,call_id,tool,input_hash,status) VALUES (?,?,?,?,'executing')"
        )
        .run(run, call, tool, hash)
      this.event(run, 'tool.claimed', { callId: call, tool, inputHash: hash })
      return { kind: 'execute' }
    })
  }
  finishEffect(run: string, call: string, output: unknown, nativeFile = false) {
    const serialized = JSON.stringify(output)
    if (serialized === undefined) throw Error('工具结果无法序列化')
    this.transaction(() => {
      this.own(run)
      if (
        this.db
          .prepare(
            "UPDATE effects SET status='done',output=? WHERE run=? AND call_id=? AND status='executing'"
          )
          .run(serialized, run, call).changes !== 1
      )
        throw Error('工具执行状态已变化')
      if (nativeFile) {
        const change = this.fileChange(run, call)?.proposal
        const result = output as { path?: unknown; sha256?: unknown; changed?: unknown } | null
        if (
          !change ||
          !result ||
          result.path !== change.path ||
          result.sha256 !== change.afterSha ||
          (change.operation === 'replace' && result.changed !== change.changed) ||
          this.db
            .prepare(
              'UPDATE file_changes SET applied=1 WHERE run=? AND call_id=? AND invalidated=0 AND applied=0'
            )
            .run(run, call).changes !== 1
        )
          throw Error('文件执行结果与批准的拟议版本不一致')
        this.event(run, change.changed ? 'file.applied' : 'file.no-change', { callId: call })
      }
      this.event(run, 'tool.completed', { callId: call })
    })
  }
  uncertainEffect(run: string, call: string) {
    this.db
      .prepare(
        "UPDATE effects SET status='unknown' WHERE run=? AND call_id=? AND status='executing'"
      )
      .run(run, call)
  }
}
export function openStore(env: NodeJS.ProcessEnv = process.env) {
  return new AppStore(join(env.AGENT_DATA_DIR || '.workbench/v8', 'workbench.sqlite'))
}
