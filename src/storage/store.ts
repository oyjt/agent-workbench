import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, existsSync, chmodSync } from 'node:fs'
import { dirname } from 'node:path'
import { modelMessageSchema, type ModelMessage } from 'ai'
import { z } from 'zod'
import type { ApprovalRequest } from '../harness/tools.ts'

import { modeSchema, planSchema, stepMessage, type Mode, type Plan } from '../runtime/planner.ts'
import { workflowSchema, workflowStateSchema, type Workflow, type WorkflowState } from '../runtime/workflow.ts'
export type { Mode } from '../runtime/planner.ts'
type Phase = 'planning' | 'model' | 'tools' | 'workflow'
export interface Checkpoint {
  id: string
  session: string
  mode: Mode
  step: number
  attempts: number
  phase: Phase
  messages: ModelMessage[]
  plan?: Plan
  planIndex: number
  workflow?: WorkflowState
}
export interface ToolRecord extends ApprovalRequest {
  status: 'pending' | 'executing' | 'done' | 'unknown'
  output?: { ok: boolean; text: string }
}

const sessionSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const runSchema = z.object({
  id: z.uuid(), session: z.string(), mode: modeSchema,
  step: z.number().int().min(0), attempts: z.number().int().min(0),
  phase: z.enum(['planning', 'model', 'tools', 'workflow']), messages: z.string(),
  workflow: z.string().nullable(), plan: z.string().nullable(), plan_index: z.number().int().min(0),
  status: z.enum(['running', 'paused', 'completed', 'cancelled']),
  pid: z.number().int().nullable(),
})

function decode(row: unknown): Checkpoint {
  const parsed = runSchema.parse(row)
  const messages = z.array(modelMessageSchema).parse(JSON.parse(parsed.messages))
  return { ...parsed, messages, plan: parsed.plan ? planSchema.parse(JSON.parse(parsed.plan)) : undefined, planIndex: parsed.plan_index, workflow: parsed.workflow ? workflowStateSchema.parse(JSON.parse(parsed.workflow)) : undefined }
}

function alive(pid: number | null) {
  if (pid === null) return false
  try { process.kill(pid, 0); return true } catch (error) {
    // 无权限探测也按存活处理，避免抢占正在执行的任务。
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

export class RunStore {
  readonly db: DatabaseSync
  readonly owner = randomUUID()
  constructor(path = ':memory:') {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const existed = path === ':memory:' || existsSync(path)
    this.db = new DatabaseSync(path)
    if (!existed) chmodSync(path, 0o600)
    this.db.exec(`
      PRAGMA foreign_keys=ON;
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, messages TEXT NOT NULL DEFAULT '[]'
      );
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id),
        mode TEXT NOT NULL, phase TEXT NOT NULL DEFAULT 'model', step INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0, messages TEXT NOT NULL,
        status TEXT NOT NULL, owner TEXT, pid INTEGER, plan TEXT, plan_index INTEGER NOT NULL DEFAULT 0, workflow TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS active_run ON runs(session) WHERE status IN ('running','paused');
      CREATE TABLE IF NOT EXISTS tool_calls (
        run TEXT NOT NULL REFERENCES runs(id), step INTEGER NOT NULL, position INTEGER NOT NULL,
        id TEXT NOT NULL, tool TEXT NOT NULL, input TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending', output TEXT,
        PRIMARY KEY(run,id)
      );
      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY, run TEXT NOT NULL, call_id TEXT NOT NULL,
        decision TEXT NOT NULL, created_at INTEGER NOT NULL,
        FOREIGN KEY(run,call_id) REFERENCES tool_calls(run,id)
      );
    `)
    // 小版本按需增列，兼容本次重构后的 v0.4 数据库。
    this.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(runs)').all().map(row => row.name)
      if (!columns.includes('plan')) this.db.exec('ALTER TABLE runs ADD COLUMN plan TEXT')
      if (!columns.includes('plan_index')) this.db.exec('ALTER TABLE runs ADD COLUMN plan_index INTEGER NOT NULL DEFAULT 0')
      if (!columns.includes('workflow')) this.db.exec('ALTER TABLE runs ADD COLUMN workflow TEXT')
    })
  }

  close() { this.db.close() }
  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); this.db.exec('COMMIT'); return result }
    catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  ensureSession(id: string, scope: string) {
    sessionSchema.parse(id)
    this.transaction(() => {
      this.db.prepare('INSERT OR IGNORE INTO sessions(id,scope) VALUES (?,?)').run(id, scope)
      const row = this.db.prepare('SELECT scope FROM sessions WHERE id=?').get(id)
      if (row?.scope !== scope) throw Error('会话配置不同，请选择其他会话 ID')
    })
  }

  history(session: string): ModelMessage[] {
    const row = this.db.prepare('SELECT messages FROM sessions WHERE id=?').get(session)
    return z.array(modelMessageSchema).parse(JSON.parse(String(row?.messages ?? '[]')))
  }

  active(session: string) {
    const row = this.db.prepare("SELECT * FROM runs WHERE session=? AND status IN ('running','paused')").get(session)
    return row ? runSchema.parse(row) : undefined
  }

  state(session: string) {
    const row = this.active(session)
    const last = row ?? this.db.prepare("SELECT * FROM runs WHERE session=? ORDER BY rowid DESC LIMIT 1").get(session)
    const parsed = last ? runSchema.parse(last) : undefined
    const plan = parsed?.plan ? planSchema.parse(JSON.parse(parsed.plan)) : undefined
    return {
      ...(row ? { id: row.id, status: row.status === 'running' && alive(row.pid) ? 'running' : 'paused' } : { status: 'idle' }),
      plan: plan && parsed ? { steps: plan.steps.map(s => s.title), index: parsed.plan_index, status: parsed.status } : undefined,
      ...(parsed?.workflow ? { workflow: workflowStateSchema.parse(JSON.parse(parsed.workflow)).definition.title } : {}),
    }
  }

  start(session: string, input: string, mode: Mode, workflow?: Workflow): Checkpoint {
    return this.transaction(() => {
      if (this.active(session)) throw Error('存在未完成任务，请先恢复或放弃')
      const id = randomUUID()
      const messages: ModelMessage[] = [...this.history(session), { role: 'user', content: input }]
      if ((mode === 'workflow') !== !!workflow) throw Error('必须明确选择工作流')
      const state = workflow ? workflowStateSchema.parse({ definition: workflowSchema.parse(workflow), input, outputs: {} }) : undefined
      const plan = state ? planSchema.parse({ steps: state.definition.steps.map(step => ({ title: step.title, instruction: step.kind === 'tool' ? '执行工具 ' + step.tool : '执行固定模型步骤' })) }) : undefined
      this.db.prepare("INSERT INTO runs(id,session,mode,phase,messages,status,owner,pid,plan,workflow) VALUES (?,?,?,?,?,'running',?,?,?,?)")
        .run(id, session, mode, state ? 'workflow' : mode === 'plan-execute' ? 'planning' : 'model', JSON.stringify(messages), this.owner, process.pid, plan ? JSON.stringify(plan) : null, state ? JSON.stringify(state) : null)
      return decode(this.db.prepare('SELECT * FROM runs WHERE id=?').get(id))
    })
  }

  claim(session: string): Checkpoint {
    return this.transaction(() => {
      const row = this.active(session)
      if (!row) throw Error('没有可恢复任务')
      if (row.status === 'running' && alive(row.pid)) throw Error('任务正在其他进程运行')
      // 已进入工具执行但没有持久化结果时，绝不推测它没有执行。
      this.db.prepare("UPDATE tool_calls SET status='unknown' WHERE run=? AND status='executing'").run(row.id)
      this.db.prepare("UPDATE approvals SET decision='expired' WHERE run=? AND decision='pending'").run(row.id)
      this.db.prepare("UPDATE runs SET status='running',owner=?,pid=? WHERE id=?").run(this.owner, process.pid, row.id)
      return decode(this.db.prepare('SELECT * FROM runs WHERE id=?').get(row.id))
    })
  }

  abandon(session: string) {
    this.transaction(() => {
      const row = this.active(session)
      if (!row) return
      if (row.status === 'running' && alive(row.pid)) throw Error('任务正在运行，不能放弃')
      this.db.prepare("UPDATE tool_calls SET status='unknown' WHERE run=? AND status='executing'").run(row.id)
      this.db.prepare("UPDATE approvals SET decision='expired' WHERE run=? AND decision='pending'").run(row.id)
      this.db.prepare("UPDATE runs SET status='cancelled',owner=NULL,pid=NULL WHERE id=?").run(row.id)
    })
  }

  private assertOwner(id: string) {
    if (!this.db.prepare("SELECT id FROM runs WHERE id=? AND owner=? AND status='running'").get(id, this.owner)) throw Error('运行所有权已失效')
  }

  beforeModel(run: Checkpoint) {
    this.transaction(() => {
      this.assertOwner(run.id)
      if (run.attempts >= (run.mode === 'plan-execute' ? 24 : 16) || run.step >= (run.mode === 'plan-execute' ? 16 : 8)) throw Error('超出模型调用预算')
      this.db.prepare('UPDATE runs SET attempts=attempts+1 WHERE id=?').run(run.id)
      run.attempts++
    })
  }


  savePlan(run: Checkpoint, value: Plan) {
    this.transaction(() => {
      this.assertOwner(run.id)
      if (run.phase !== 'planning') throw Error('规划状态无效')
      const plan = planSchema.parse(value)
      const messages = [...run.messages, stepMessage(plan, 0)]
      this.db.prepare("UPDATE runs SET plan=?,plan_index=0,phase='model',messages=? WHERE id=?").run(JSON.stringify(plan), JSON.stringify(messages), run.id)
      run.plan = plan
      run.planIndex = 0
      run.phase = 'model'
      run.messages = messages
    })
  }

  nextPlanStep(run: Checkpoint, messages: ModelMessage[]) {
    this.transaction(() => {
      this.assertOwner(run.id)
      if (!run.plan || run.planIndex + 1 >= run.plan.steps.length) throw Error('没有下一步')
      const index = run.planIndex + 1
      const next = [...messages, stepMessage(run.plan, index)]
      this.db.prepare('UPDATE runs SET plan_index=?,step=step+1,messages=? WHERE id=?').run(index, JSON.stringify(next), run.id)
      run.planIndex = index
      run.step++
      run.messages = next
    })
  }


  beginWorkflowModel(run: Checkpoint, message: ModelMessage) {
    this.transaction(() => {
      this.assertOwner(run.id)
      if (!run.workflow || run.phase !== 'workflow') throw Error('工作流状态无效')
      const messages = [...run.messages, message]
      this.db.prepare("UPDATE runs SET messages=?,phase='model' WHERE id=?").run(JSON.stringify(messages), run.id)
      run.messages = messages
      run.phase = 'model'
    })
  }

  advanceWorkflow(run: Checkpoint, messages: ModelMessage[], result: string): boolean {
    return this.transaction(() => {
      this.assertOwner(run.id)
      if (!run.workflow) throw Error('工作流状态无效')
      const current = run.workflow.definition.steps[run.planIndex]
      if (!current) throw Error('工作流步骤不存在')
      if (current.kind === 'tool' && (run.phase !== 'tools' || this.calls(run).some(c => c.status !== 'done' || !c.output?.ok))) throw Error('工作流工具未完成')
      const state: WorkflowState = { ...run.workflow, outputs: { ...run.workflow.outputs, [current.id]: result.slice(0, 16000) } }
      const index = run.planIndex + 1
      const completed = index === state.definition.steps.length
      const serialized = JSON.stringify(messages)
      if (completed) {
        this.db.prepare('UPDATE sessions SET messages=? WHERE id=?').run(serialized, run.session)
        this.db.prepare("UPDATE runs SET messages=?,workflow=?,plan_index=?,status='completed',owner=NULL,pid=NULL WHERE id=?").run(serialized, JSON.stringify(state), index, run.id)
      } else {
        this.db.prepare("UPDATE runs SET messages=?,workflow=?,plan_index=?,step=step+1,phase='workflow' WHERE id=?").run(serialized, JSON.stringify(state), index, run.id)
      }
      run.workflow = state
      run.messages = messages
      run.planIndex = index
      run.step++
      run.phase = 'workflow'
      return completed
    })
  }

  afterModel(run: Checkpoint, messages: ModelMessage[], calls: ApprovalRequest[]) {
    this.transaction(() => {
      this.assertOwner(run.id)
      if ((run.mode !== 'workflow' && run.step >= (run.mode === 'plan-execute' ? 15 : 7)) || this.callCount(run.id) + calls.length > 16) throw Error('工具调用预算耗尽')
      for (const [position, call] of calls.entries()) {
        this.db.prepare('INSERT INTO tool_calls(run,step,position,id,tool,input) VALUES (?,?,?,?,?,?)')
          .run(run.id, run.step, position, call.id, call.tool, JSON.stringify(call.input))
      }
      this.db.prepare("UPDATE runs SET messages=?,phase='tools' WHERE id=?").run(JSON.stringify(messages), run.id)
      run.messages = messages
      run.phase = 'tools'
    })
  }

  callCount(id: string): number {
    return Number(this.db.prepare('SELECT count(*) AS count FROM tool_calls WHERE run=?').get(id)?.count)
  }

  calls(run: Checkpoint): ToolRecord[] {
    return this.db.prepare('SELECT id,tool,input,status,output FROM tool_calls WHERE run=? AND step=? ORDER BY position')
      .all(run.id, run.step).map(row => ({
        id: String(row.id), tool: String(row.tool), input: JSON.parse(String(row.input)),
        status: row.status as ToolRecord['status'],
        output: row.output ? JSON.parse(String(row.output)) : undefined,
      }))
  }

  requestApproval(run: Checkpoint, call: ToolRecord): string {
    return this.transaction(() => {
      this.assertOwner(run.id)
      const id = randomUUID()
      this.db.prepare("INSERT INTO approvals VALUES (?,?,?,'pending',?)").run(id, run.id, call.id, Date.now())
      return id
    })
  }

  decision(run: Checkpoint, approval: string, approved: boolean) {
    this.transaction(() => {
      this.assertOwner(run.id)
      this.db.prepare("UPDATE approvals SET decision=? WHERE id=? AND run=? AND decision='pending'").run(approved ? 'approved' : 'denied', approval, run.id)
    })
  }

  denied(run: Checkpoint, call: ToolRecord) {
    return !!this.db.prepare("SELECT id FROM approvals WHERE run=? AND call_id=? AND decision='denied'").get(run.id, call.id)
  }

  beforeTool(run: Checkpoint, call: ToolRecord) {
    this.transaction(() => {
      this.assertOwner(run.id)
      if (this.db.prepare("UPDATE tool_calls SET status='executing' WHERE run=? AND id=? AND status='pending'").run(run.id, call.id).changes !== 1) throw Error('工具状态已变化')
    })
  }

  afterTool(run: Checkpoint, call: ToolRecord, output: { ok: boolean; text: string; uncertain?: boolean }) {
    this.transaction(() => {
      this.assertOwner(run.id)
      const status = output.uncertain ? 'unknown' : 'done'
      if (this.db.prepare("UPDATE tool_calls SET status=?,output=? WHERE run=? AND id=? AND status IN ('pending','executing')").run(status, JSON.stringify(output), run.id, call.id).changes !== 1) throw Error('工具状态已变化')
    })
  }

  afterTools(run: Checkpoint, messages: ModelMessage[]) {
    this.transaction(() => {
      this.assertOwner(run.id)
      if (this.calls(run).some(c => c.status !== 'done')) throw Error('工具执行状态不确定')
      this.db.prepare("UPDATE runs SET messages=?,phase='model',step=step+1 WHERE id=?").run(JSON.stringify(messages), run.id)
      run.messages = messages
      run.phase = 'model'
      run.step++
    })
  }

  complete(run: Checkpoint, messages: ModelMessage[]) {
    this.transaction(() => {
      this.assertOwner(run.id)
      this.db.prepare('UPDATE sessions SET messages=? WHERE id=?').run(JSON.stringify(messages), run.session)
      this.db.prepare("UPDATE runs SET messages=?,plan_index=?,status='completed',owner=NULL,pid=NULL WHERE id=?").run(JSON.stringify(messages), run.plan?.steps.length ?? run.planIndex, run.id)
      if (run.plan) run.planIndex = run.plan.steps.length
    })
  }

  pause(run: Checkpoint) {
    this.transaction(() => {
      this.assertOwner(run.id)
      this.db.prepare("UPDATE tool_calls SET status='unknown' WHERE run=? AND status='executing'").run(run.id)
      this.db.prepare("UPDATE approvals SET decision='expired' WHERE run=? AND decision='pending'").run(run.id)
      this.db.prepare("UPDATE runs SET status='paused',owner=NULL,pid=NULL WHERE id=?").run(run.id)
    })
  }
}
