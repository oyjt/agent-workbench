import { stableHash } from '../agent/prompt.ts'
import { summarizeUsage,metricSchema,type UsageMetric,type CallMetric,type ToolDelta } from '../agent/metrics.ts'
import type { ContextChange } from '../agent/context-snapshot.ts'
import { DatabaseSync } from 'node:sqlite'
import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { modelMessageSchema, type ModelMessage, type ToolApprovalResponse } from 'ai'
import { z } from 'zod'
import {planSchema,type PlanItem,type RunSummary,type RunEvent,type JobSummary} from '@agent-workbench/protocol/run'

const sessionIdSchema=z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const messageSchema=z.array(modelMessageSchema)
const statuses=['running','awaiting','paused','reconcile','completed','abandoned'] as const
type Status=typeof statuses[number]
export type ChatRun={id:string;session:string;status:Status;messages:ModelMessage[];attempts:number;sandboxId?:string}
export type ApprovalRequest={id:string;toolCallId:string;tool:string;input:unknown}
export type Approval=ApprovalRequest&{decision?:boolean}
function decodeMessages(value:unknown):ModelMessage[]{return messageSchema.parse(JSON.parse(String(value)))}
function decode(row:Record<string,unknown>):ChatRun{
  return {id:String(row.id),session:String(row.session),status:z.enum(statuses).parse(row.status),messages:decodeMessages(row.messages),attempts:Number(row.attempts),sandboxId:row.sandbox_id?String(row.sandbox_id):undefined}
}
function alive(pid:unknown){
  if(typeof pid!=='number'||pid<=0)return false
  try{process.kill(pid,0);return true}catch(error){return (error as NodeJS.ErrnoException).code!=='ESRCH'}
}
function canonical(value:unknown):string{
  if(value===null||typeof value!=='object')return JSON.stringify(value)??'null'
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']'
  return '{'+Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,v])=>JSON.stringify(key)+':'+canonical(v)).join(',')+'}'
}
export function inputHash(tool:string,input:unknown){return createHash('sha256').update(tool+'\n'+canonical(input)).digest('hex')}

export class AppStore{
  readonly db:DatabaseSync
  readonly owner=randomUUID()
  constructor(path=':memory:'){
    if(path!==':memory:')mkdirSync(dirname(path),{recursive:true,mode:0o700})
    const existed=path===':memory:'||existsSync(path)
    this.db=new DatabaseSync(path)
    if(!existed)chmodSync(path,0o600)
    this.db.exec(`
      PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,scope TEXT NOT NULL, messages TEXT NOT NULL DEFAULT '[]',updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS chat_runs(
        id TEXT PRIMARY KEY,session TEXT NOT NULL REFERENCES sessions(id),status TEXT NOT NULL,
        messages TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,owner TEXT,pid INTEGER,sandbox_id TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS active_chat ON chat_runs(session) WHERE status IN ('running','awaiting','paused','reconcile');
      CREATE TABLE IF NOT EXISTS chat_approvals(
        run TEXT NOT NULL REFERENCES chat_runs(id),id TEXT NOT NULL,call_id TEXT NOT NULL,tool TEXT NOT NULL,input TEXT NOT NULL,
        decision INTEGER,consumed INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(run,id)
      );
      CREATE TABLE IF NOT EXISTS model_calls(
        run TEXT NOT NULL REFERENCES chat_runs(id),attempt INTEGER NOT NULL,call_id TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,
        started INTEGER NOT NULL,tool_count INTEGER NOT NULL,status TEXT NOT NULL,usage TEXT,PRIMARY KEY(run,attempt,call_id)
      );
      CREATE TABLE IF NOT EXISTS session_context(session TEXT PRIMARY KEY REFERENCES sessions(id),hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS run_context(run TEXT PRIMARY KEY REFERENCES chat_runs(id),hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS context_archives(session TEXT NOT NULL REFERENCES sessions(id),id TEXT NOT NULL,content TEXT NOT NULL,PRIMARY KEY(session,id));
      CREATE TABLE IF NOT EXISTS context_snapshots(session TEXT PRIMARY KEY REFERENCES sessions(id),source_count INTEGER NOT NULL,source_hash TEXT NOT NULL,messages TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS context_changes(id INTEGER PRIMARY KEY AUTOINCREMENT,session TEXT NOT NULL REFERENCES sessions(id),created INTEGER NOT NULL,detail TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS run_events(
        id INTEGER PRIMARY KEY AUTOINCREMENT,run TEXT NOT NULL REFERENCES chat_runs(id),type TEXT NOT NULL,created INTEGER NOT NULL,data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS run_events_run_id ON run_events(run,id);
      CREATE TABLE IF NOT EXISTS run_plans(run TEXT PRIMARY KEY REFERENCES chat_runs(id),items TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS run_children(parent TEXT NOT NULL REFERENCES chat_runs(id),session TEXT PRIMARY KEY REFERENCES sessions(id));
      CREATE TABLE IF NOT EXISTS background_jobs(id TEXT PRIMARY KEY,session TEXT NOT NULL REFERENCES sessions(id),run TEXT NOT NULL REFERENCES chat_runs(id),name TEXT NOT NULL,status TEXT NOT NULL,owner TEXT NOT NULL,pid INTEGER NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,output TEXT);
      CREATE TABLE IF NOT EXISTS effects(
        run TEXT NOT NULL,call_id TEXT NOT NULL,tool TEXT NOT NULL,input_hash TEXT NOT NULL,status TEXT NOT NULL,output TEXT,
        PRIMARY KEY(run,call_id)
      );
    `)
    this.transaction(()=>{
      const sessionColumns=this.db.prepare('PRAGMA table_info(sessions)').all().map(row=>row.name)
      if(!sessionColumns.includes('profile'))this.db.exec('ALTER TABLE sessions ADD COLUMN profile TEXT')
      const runColumns=this.db.prepare('PRAGMA table_info(chat_runs)').all().map(row=>row.name)
      if(!runColumns.includes('created'))this.db.exec('ALTER TABLE chat_runs ADD COLUMN created INTEGER')
      if(!runColumns.includes('updated'))this.db.exec('ALTER TABLE chat_runs ADD COLUMN updated INTEGER')
      const columns=this.db.prepare('PRAGMA table_info(model_calls)').all().map(row=>row.name)
      if(!columns.includes('tool_manifest'))this.db.exec('ALTER TABLE model_calls ADD COLUMN tool_manifest TEXT')
      if(!columns.includes('tool_delta'))this.db.exec('ALTER TABLE model_calls ADD COLUMN tool_delta TEXT')
    })
  }
  close(){this.db.close()}
  transaction<T>(fn:()=>T):T{
    this.db.exec('BEGIN IMMEDIATE')
    try{const result=fn();this.db.exec('COMMIT');return result}catch(e){this.db.exec('ROLLBACK');throw e}
  }
  ensureSession(id:string,scope:string,profile?:string){
    sessionIdSchema.parse(id)
    this.transaction(()=>{
      this.db.prepare('INSERT OR IGNORE INTO sessions(id,scope,updated,profile) VALUES (?,?,?,?)').run(id,scope,Date.now(),profile??null)
      const stored=this.db.prepare('SELECT scope,profile FROM sessions WHERE id=?').get(id)
      if(stored?.scope!==scope||stored.profile!==null&&stored.profile!==(profile??null))throw Error('会话配置已变化，请选择其他会话 ID')
    })
  }
  listSessions(scope:string){return this.db.prepare('SELECT id,updated FROM sessions WHERE scope=? ORDER BY updated DESC LIMIT 200').all(scope).map(row=>({id:String(row.id),updated:Number(row.updated)}))}
  listSessionOverview(scope:string){return this.db.prepare('SELECT id,scope,updated,profile FROM sessions ORDER BY updated DESC LIMIT 200').all().map(row=>({id:String(row.id),updated:Number(row.updated),compatible:row.scope===scope,profile:row.profile?String(row.profile):undefined}))}
  history(id:string){return decodeMessages(this.db.prepare('SELECT messages FROM sessions WHERE id=?').get(id)?.messages??'[]')}
  activeRow(session:string){return this.db.prepare("SELECT * FROM chat_runs WHERE session=? AND status IN ('running','awaiting','paused','reconcile')").get(session)}
  contextHash(session:string){const row=this.db.prepare('SELECT hash FROM session_context WHERE session=?').get(session);return row?String(row.hash):undefined}
  state(session:string){
    const row=this.activeRow(session)
    if(!row)return {status:'idle' as const}
    const run=decode(row)
    const status=run.status==='running'&&!alive(row.pid)?'paused':run.status
    return {status,id:run.id,approvals:this.pending(run.id)}
  }
  start(session:string,input:string,sandboxId?:string,delta?:{hash:string;message?:ModelMessage}):ChatRun{
    return this.transaction(()=>{
      if(this.activeRow(session))throw Error('存在未完成任务，请先恢复或放弃')
      const id=randomUUID(),messages=[...this.history(session),...(delta?.message?[delta.message]:[]),{role:'user' as const,content:input}]
      this.db.prepare("INSERT INTO chat_runs(id,session,status,messages,owner,pid,sandbox_id,created,updated) VALUES (?,?,'running',?,?,?,?,?,?)").run(id,session,JSON.stringify(messages),this.owner,process.pid,sandboxId??null,Date.now(),Date.now())
      this.event(id,'run.started',{})
      if(delta)this.db.prepare('INSERT INTO run_context(run,hash) VALUES(?,?)').run(id,delta.hash)
      return decode(this.db.prepare('SELECT * FROM chat_runs WHERE id=?').get(id)!)
    })
  }
  claim(session:string,sandboxId?:string):ChatRun{
    return this.transaction(()=>{
      const row=this.activeRow(session);if(!row)throw Error('没有待恢复任务')
      if(row.status==='running'&&alive(row.pid))throw Error('当前会话正在运行')
      const run=decode(row)
      this.db.prepare("UPDATE effects SET status='unknown' WHERE run=? AND status='executing'").run(run.id)
      const lostSandbox=run.sandboxId!==sandboxId&&!!this.db.prepare("SELECT 1 FROM effects WHERE run=? AND tool='bash'").get(run.id)
      if(run.status==='reconcile'||this.hasUnknown(run.id)||lostSandbox||this.hasOrphanEffect(run.id,run.messages)){
        this.db.prepare("UPDATE chat_runs SET status='reconcile',owner=NULL,pid=NULL WHERE id=?").run(run.id)
        this.event(run.id,'run.reconcile',{reason:'uncertain-effect-or-checkpoint'})
        return {...run,status:'reconcile'}
      }
      const approvals=this.pending(run.id)
      if(approvals.some(a=>a.decision===undefined))return {...run,status:'awaiting'}
      let messages=run.messages
      if(approvals.length){
        const parts:ToolApprovalResponse[]=approvals.map(a=>({type:'tool-approval-response',approvalId:a.id,approved:a.decision===true,reason:a.decision?'用户批准':'用户拒绝'}))
        messages=[...messages,{role:'tool',content:parts}]
        this.db.prepare('UPDATE chat_approvals SET consumed=1 WHERE run=? AND consumed=0').run(run.id)
      }
      this.db.prepare("UPDATE chat_runs SET status='running',messages=?,owner=?,pid=?,sandbox_id=? WHERE id=?").run(JSON.stringify(messages),this.owner,process.pid,sandboxId??null,run.id)
      this.event(run.id,'run.resumed',{})
      return {...run,status:'running',messages,sandboxId}
    })
  }
  private own(run:string){
    if(!this.db.prepare("SELECT id FROM chat_runs WHERE id=? AND owner=? AND status='running'").get(run,this.owner))throw Error('执行所有权已失效')
  }
  attempt(run:ChatRun){
    this.transaction(()=>{
      this.own(run.id)
      if(run.attempts>=16)throw Error('请求预算耗尽')
      this.db.prepare('UPDATE chat_runs SET attempts=attempts+1 WHERE id=?').run(run.id);run.attempts++;this.event(run.id,'run.attempt',{attempt:run.attempts})
    })
  }
  waiting(run:ChatRun,messages:ModelMessage[],requests:ApprovalRequest[]){
    this.transaction(()=>{
      this.own(run.id)
      const count=Number(this.db.prepare('SELECT count(*) AS n FROM chat_approvals WHERE run=?').get(run.id)?.n)
      if(count+requests.length>8)throw Error('审批预算耗尽')
      for(const a of requests)this.db.prepare('INSERT INTO chat_approvals(run,id,call_id,tool,input) VALUES (?,?,?,?,?)').run(run.id,a.id,a.toolCallId,a.tool,JSON.stringify(a.input))
      this.db.prepare("UPDATE chat_runs SET messages=?,status='awaiting',owner=NULL,pid=NULL WHERE id=?").run(JSON.stringify(messages),run.id)
      this.event(run.id,'run.awaiting',{approvals:requests.map(a=>({id:a.id,tool:a.tool,callId:a.toolCallId}))})
    })
  }
  pending(run:string):Approval[]{
    return this.db.prepare('SELECT id,call_id,tool,input,decision FROM chat_approvals WHERE run=? AND consumed=0 ORDER BY rowid').all(run).map(row=>({id:String(row.id),toolCallId:String(row.call_id),tool:String(row.tool),input:JSON.parse(String(row.input)),decision:row.decision===null?undefined:row.decision===1}))
  }
  decide(session:string,approvalId:string,allow:boolean){
    this.transaction(()=>{
      const previous=this.db.prepare('SELECT a.run,a.decision,r.status FROM chat_approvals a JOIN chat_runs r ON a.run=r.id WHERE r.session=? AND a.id=? ORDER BY r.rowid DESC LIMIT 1').get(session,approvalId)
      if(!previous)throw Error('审批不存在')
      const decision=allow?1:0
      if(previous.decision!==null){if(previous.decision!==decision)throw Error('审批已作出不同决定');return}
      if(previous.status!=='awaiting')throw Error('审批状态无效')
      this.db.prepare('UPDATE chat_approvals SET decision=? WHERE run=? AND id=? AND decision IS NULL').run(decision,String(previous.run),approvalId)
      this.event(String(previous.run),'approval.decided',{id:approvalId,allow})
    })
  }
  complete(run:ChatRun,messages:ModelMessage[]){
    this.transaction(()=>{
      this.own(run.id)
      if(this.hasUnknown(run.id)||this.hasOrphanEffect(run.id,messages))throw Error('存在不确定工具结果或缺失检查点')
      this.db.prepare('UPDATE sessions SET messages=?,updated=? WHERE id=?').run(JSON.stringify(messages),Date.now(),run.session)
      const delta=this.db.prepare('SELECT hash FROM run_context WHERE run=?').get(run.id);if(delta)this.db.prepare('INSERT INTO session_context(session,hash) VALUES(?,?) ON CONFLICT(session) DO UPDATE SET hash=excluded.hash').run(run.session,String(delta.hash))
      this.db.prepare("UPDATE chat_runs SET messages=?,status='completed',owner=NULL,pid=NULL WHERE id=?").run(JSON.stringify(messages),run.id)
      this.event(run.id,'run.completed',{})
    })
  }
  pause(run:ChatRun){
    this.transaction(()=>{
      this.own(run.id)
      this.db.prepare("UPDATE effects SET status='unknown' WHERE run=? AND status='executing'").run(run.id)
      const state=this.hasUnknown(run.id)||this.hasOrphanEffect(run.id,decodeMessages(this.db.prepare('SELECT messages FROM chat_runs WHERE id=?').get(run.id)?.messages))?'reconcile':'paused'
      this.db.prepare('UPDATE chat_runs SET status=?,owner=NULL,pid=NULL WHERE id=?').run(state,run.id)
      this.event(run.id,'run.'+state,{})
    })
  }
  abandon(session:string){
    this.transaction(()=>{
      const row=this.activeRow(session);if(!row)return
      if(row.status==='running'&&alive(row.pid))throw Error('任务正在运行')
      this.db.prepare("UPDATE effects SET status='unknown' WHERE run=? AND status='executing'").run(String(row.id))
      this.db.prepare("UPDATE chat_runs SET status='abandoned',owner=NULL,pid=NULL WHERE id=?").run(String(row.id))
      this.event(String(row.id),'run.abandoned',{})
    })
  }
  /** 仅在持有 run 所有权时写入检查点，绝不覆盖已完成 Session 历史。 */
  checkpoint(run:ChatRun,messages:ModelMessage[],callId:string){
    this.transaction(()=>{
      this.own(run.id)
      const parsed=messageSchema.parse(messages)
      this.db.prepare('UPDATE chat_runs SET messages=? WHERE id=?').run(JSON.stringify(parsed),run.id)
      this.event(run.id,'model.checkpoint',{callId,attempt:run.attempts,messages:parsed.length})
    })
  }
  // 已完成副作用但没有可信消息链：不能让模型重新生成另一 toolCallId 再执行。
  private hasOrphanEffect(run:string,messages:ModelMessage[]){
    const results=new Set<string>(),calls=new Set<string>()
    for(const m of messages)if(Array.isArray(m.content))for(const p of m.content){
      if(p.type==='tool-result')results.add(p.toolCallId)
      if(p.type==='tool-call')calls.add(p.toolCallId)
    }
    const approvals=new Set(this.db.prepare('SELECT call_id FROM chat_approvals WHERE run=? AND decision=1 AND consumed=1').all(run).map(r=>String(r.call_id)))
    return this.db.prepare("SELECT call_id FROM effects WHERE run=? AND status='done'").all(run).some(r=>{const call=String(r.call_id);return !results.has(call)&&!(calls.has(call)&&approvals.has(call))})
  }
  /** 事件与状态变更在调用者同一事务提交，事件不记录供应商原始请求与凭据。 */
  private event(run:string,type:string,data:unknown){
    const now=Date.now()
    this.db.prepare('INSERT INTO run_events(run,type,created,data) VALUES (?,?,?,?)').run(run,type,now,JSON.stringify(data))
    this.db.prepare('UPDATE chat_runs SET updated=? WHERE id=?').run(now,run)
  }
  modelIntent(run:ChatRun,callId:string,calls:{id:string;tool:string;hash:string}[]){
    this.transaction(()=>{this.own(run.id);this.event(run.id,'model.response',{callId,attempt:run.attempts,calls})})
  }
  plan(run:string):PlanItem[]{const row=this.db.prepare('SELECT items FROM run_plans WHERE run=?').get(run);return row?planSchema.parse(JSON.parse(String(row.items))):[]}
  updatePlan(run:string,items:unknown){
    const plan=planSchema.parse(items)
    this.transaction(()=>{this.own(run);this.db.prepare('INSERT INTO run_plans(run,items) VALUES (?,?) ON CONFLICT(run) DO UPDATE SET items=excluded.items').run(run,JSON.stringify(plan));this.event(run,'plan.updated',{items:plan})})
    return plan
  }
  listRuns(session:string):RunSummary[]{
    return this.db.prepare('SELECT id,session,status,attempts,created,updated FROM chat_runs WHERE session=? ORDER BY rowid DESC LIMIT 100').all(session).map(r=>({id:String(r.id),session:String(r.session),status:String(r.status),attempts:Number(r.attempts),createdAt:r.created===null?null:Number(r.created),updatedAt:r.updated===null?null:Number(r.updated),plan:this.plan(String(r.id)),children:this.children(String(r.id))}))
  }
  /** 子会话独立保存，只读观察；不允许重新启动未知子任务。 */
  attachChild(parent:string,session:string){
    this.transaction(()=>{this.own(parent)
      if(Number(this.db.prepare('SELECT COUNT(*) AS n FROM run_children WHERE parent=?').get(parent)?.n)>=2)throw Error('每次任务最多委派两个子 Agent')
      this.db.prepare('INSERT INTO run_children(parent,session) VALUES (?,?)').run(parent,session)
      this.event(parent,'child.created',{session})
    })
  }
  childCount(parent:string){return Number(this.db.prepare('SELECT COUNT(*) AS n FROM run_children WHERE parent=?').get(parent)?.n??0)}
  children(parent:string){
    return this.db.prepare('SELECT c.session,r.id,r.status,r.pid FROM run_children c LEFT JOIN chat_runs r ON r.session=c.session WHERE c.parent=? ORDER BY c.rowid').all(parent).map(r=>({session:String(r.session),id:r.id?String(r.id):'',status:r.status==='running'&&!alive(r.pid)?'interrupted':String(r.status??'interrupted')}))
  }
  createJob(run:ChatRun,name:string){
    return this.transaction(()=>{this.own(run.id)
      const rows=this.db.prepare("SELECT pid FROM background_jobs WHERE session=? AND status='running'").all(run.session)
      if(rows.filter(r=>alive(r.pid)).length>=2)throw Error('每个会话最多两个后台任务')
      if(this.db.prepare("SELECT pid FROM background_jobs WHERE status='running'").all().filter(r=>alive(r.pid)).length>=4)throw Error('工作台最多四个后台任务')
      const id=randomUUID(),now=Date.now()
      this.db.prepare("INSERT INTO background_jobs(id,session,run,name,status,owner,pid,created,updated) VALUES (?,?,?,?,'running',?,?,?,?)").run(id,run.session,run.id,name,this.owner,process.pid,now,now)
      this.event(run.id,'job.started',{id,name});return id
    })
  }
  finishJob(id:string,status:'succeeded'|'failed'|'interrupted',output:unknown){
    this.transaction(()=>{
      const row=this.db.prepare("SELECT run FROM background_jobs WHERE id=? AND owner=? AND status='running'").get(id,this.owner)
      if(!row)return
      this.db.prepare('UPDATE background_jobs SET status=?,output=?,updated=? WHERE id=?').run(status,JSON.stringify(output),Date.now(),id)
      this.event(String(row.run),'job.'+status,{id})
    })
  }
  jobs(session:string):JobSummary[]{
    return this.transaction(()=>{
      const rows=this.db.prepare('SELECT * FROM background_jobs WHERE session=? ORDER BY created DESC LIMIT 100').all(session)
      return rows.map(row=>{
        const interrupted=row.status==='running'&&!alive(row.pid)
        if(interrupted){
          this.db.prepare("UPDATE background_jobs SET status='interrupted',updated=? WHERE id=? AND status='running'").run(Date.now(),String(row.id))
          this.event(String(row.run),'job.interrupted',{id:String(row.id)})
        }
        return {id:String(row.id),session:String(row.session),run:String(row.run),name:String(row.name),status:interrupted?'interrupted':String(row.status),createdAt:Number(row.created),updatedAt:interrupted?Date.now():Number(row.updated),...(row.output?{output:JSON.parse(String(row.output))}:{})}
      })
    })
  }
  events(session:string,run:string,after=0):RunEvent[]{
    if(!this.db.prepare('SELECT id FROM chat_runs WHERE id=? AND session=?').get(run,session))throw Error('运行不存在')
    return this.db.prepare('SELECT * FROM run_events WHERE run=? AND id>? ORDER BY id LIMIT 200').all(run,after).map(r=>({id:Number(r.id),run:String(r.run),type:String(r.type),createdAt:Number(r.created),data:JSON.parse(String(r.data))}))
  }
  /** 旧 Workflow 数据仅只读，原表不删除，不启动 World 或盲目迁移未完成执行。 */
  legacyTasks(){
    if(!this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tasks'").get())return []
    const has=(name:string)=>!!this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name)
    return this.db.prepare('SELECT id,goal,status,plan,progress,result,created FROM tasks ORDER BY created DESC LIMIT 100').all().map(r=>({id:String(r.id),goal:String(r.goal),status:String(r.status),requiresLegacyRunner:!['completed','failed','cancelled','canceled'].includes(String(r.status)),plan:r.plan?JSON.parse(String(r.plan)):null,progress:Number(r.progress),result:r.result?JSON.parse(String(r.result)):null,createdAt:Number(r.created),artifacts:has('task_artifacts')?this.db.prepare('SELECT text FROM task_artifacts WHERE task=? ORDER BY rowid LIMIT 100').all(String(r.id)).map(a=>String(a.text)):[],approvals:has('task_approvals')?this.db.prepare('SELECT approval_id,call_id,tool,decision,consumed FROM task_approvals WHERE task=? ORDER BY rowid LIMIT 100').all(String(r.id)):[]}))
  }
  hasUnknown(run:string){return !!this.db.prepare("SELECT 1 FROM effects WHERE run=? AND status='unknown'").get(run)}

  /** 模型调用开始/结束是独立的实际用量边界；不保存 prompt 或 raw provider metadata。 */
  beginModelCall(run:ChatRun,call:{callId:string;provider:string;modelId:string;toolCount:number;tools?:readonly Record<string,unknown>[]}){
    this.transaction(()=>{
      this.own(run.id)
      const manifest=Object.fromEntries((call.tools??[]).map((tool,i)=>[typeof tool.name==='string'?tool.name:'provider-tool-'+i,stableHash(tool)]))
      const prior=this.db.prepare('SELECT m.tool_manifest FROM model_calls m JOIN chat_runs r ON m.run=r.id WHERE r.session=? ORDER BY m.rowid DESC LIMIT 1').get(run.session)
      const previous=(prior?.tool_manifest?JSON.parse(String(prior.tool_manifest)):null) as Record<string,string>|null
      const delta:ToolDelta|null=previous?{added:Object.keys(manifest).filter(n=>!Object.hasOwn(previous,n)),removed:Object.keys(previous).filter(n=>!Object.hasOwn(manifest,n)),changed:Object.keys(manifest).filter(n=>Object.hasOwn(previous,n)&&previous[n]!==manifest[n])}:null
      this.db.prepare("INSERT OR IGNORE INTO model_calls(run,attempt,call_id,provider,model,started,tool_count,status,tool_manifest,tool_delta) VALUES(?,?,?,?,?,?,?,'started',?,?)").run(run.id,run.attempts,call.callId,call.provider,call.modelId,Date.now(),call.toolCount,JSON.stringify(manifest),delta?JSON.stringify(delta):null)
    })
  }
  finishModelCall(run:ChatRun,callId:string,usage:UsageMetric){
    this.transaction(()=>{
      this.own(run.id)
      this.db.prepare("UPDATE model_calls SET status='completed',usage=? WHERE run=? AND attempt=? AND call_id=? AND status='started'").run(JSON.stringify(metricSchema.parse(usage)),run.id,run.attempts,callId)
    })
  }
  modelCalls(session:string):CallMetric[]{
    return this.db.prepare('SELECT m.* FROM model_calls m JOIN chat_runs r ON r.id=m.run WHERE r.session=? ORDER BY m.rowid').all(session).map(row=>({
      id:String(row.call_id),run:String(row.run),attempt:Number(row.attempt),provider:String(row.provider),model:String(row.model),
      startedAt:Number(row.started),toolCount:Number(row.tool_count),toolDelta:row.tool_delta?JSON.parse(String(row.tool_delta)) as ToolDelta:null,status:row.status==='completed'?'completed':'started',usage:row.usage?metricSchema.parse(JSON.parse(String(row.usage))):null,
    }))
  }
  usage(session:string){
    const calls=this.modelCalls(session)
    const latestRun=this.db.prepare('SELECT id FROM chat_runs WHERE session=? ORDER BY rowid DESC LIMIT 1').get(session)?.id
    return {session:summarizeUsage(calls),turn:summarizeUsage(calls.filter(c=>c.run===latestRun)),calls:calls.slice(-100),compactions:this.db.prepare('SELECT id,created,detail FROM context_changes WHERE session=? ORDER BY id DESC LIMIT 50').all(session).map(r=>({id:Number(r.id),createdAt:Number(r.created),...JSON.parse(String(r.detail)) as ContextChange}))}
  }
  archiveContext(session:string,value:unknown){
    const body=JSON.stringify(value)
    if(!body||body.length>1_000_000)throw Error('归档数据超出安全上限')
    const id=stableHash(value)
    this.db.prepare('INSERT OR IGNORE INTO context_archives(session,id,content) VALUES(?,?,?)').run(session,id,body)
    return id
  }
  readContextArchive(session:string,id:string,offset=0){
    const row=this.db.prepare('SELECT content FROM context_archives WHERE session=? AND id=?').get(session,id)
    if(!row)throw Error('当前会话无此归档')
    const content=String(row.content)
    return {id,offset,text:content.slice(offset,offset+4000),nextOffset:offset+4000<content.length?offset+4000:null,totalChars:content.length}
  }
  contextSnapshot(session:string){
    const row=this.db.prepare('SELECT source_count,source_hash,messages FROM context_snapshots WHERE session=?').get(session)
    return row?{sourceCount:Number(row.source_count),sourceHash:String(row.source_hash),messages:decodeMessages(row.messages)}:null
  }
  recordContextChange(session:string,change:ContextChange){
    this.db.prepare('INSERT INTO context_changes(session,created,detail) VALUES(?,?,?)').run(session,Date.now(),JSON.stringify(change))
  }
  saveContextSnapshot(session:string,raw:ModelMessage[],messages:ModelMessage[],change:ContextChange){
    this.transaction(()=>{
      if(stableHash(this.history(session))!==stableHash(raw))throw Error('会话历史已经更新，压缩未提交')
      this.db.prepare('INSERT INTO context_snapshots(session,source_count,source_hash,messages) VALUES(?,?,?,?) ON CONFLICT(session) DO UPDATE SET source_count=excluded.source_count,source_hash=excluded.source_hash,messages=excluded.messages').run(session,raw.length,stableHash(raw),JSON.stringify(messageSchema.parse(messages)))
      this.recordContextChange(session,change)
    })
  }

  // 副作用不依赖 SDK callback：实际执行前事务性记账。已成功的同一调用只能复用结果。
  claimEffect(run:string,call:string,tool:string,input:unknown):{kind:'execute'}|{kind:'cached';output:unknown}|{kind:'blocked'}{
    return this.transaction(()=>{
      if(this.db.prepare('SELECT id FROM chat_runs WHERE id=?').get(run))this.own(run)
      const hash=inputHash(tool,input),row=this.db.prepare('SELECT * FROM effects WHERE run=? AND call_id=?').get(run,call)
      if(row){
        if(row.input_hash===hash&&row.status==='done')return {kind:'cached',output:JSON.parse(String(row.output))}
        this.db.prepare("UPDATE effects SET status='unknown' WHERE run=? AND call_id=?").run(run,call)
        return {kind:'blocked'}
      }
      if(this.hasUnknown(run))return {kind:'blocked'}
      this.db.prepare("INSERT INTO effects(run,call_id,tool,input_hash,status) VALUES (?,?,?,?,'executing')").run(run,call,tool,hash)
      if(this.db.prepare('SELECT id FROM chat_runs WHERE id=?').get(run))this.event(run,'tool.claimed',{callId:call,tool,inputHash:hash})
      return {kind:'execute'}
    })
  }
  finishEffect(run:string,call:string,output:unknown){
    const serialized=JSON.stringify(output)
    if(serialized===undefined)throw Error('工具结果无法序列化')
    this.transaction(()=>{
      if(this.db.prepare('SELECT id FROM chat_runs WHERE id=?').get(run))this.own(run)
      if(this.db.prepare("UPDATE effects SET status='done',output=? WHERE run=? AND call_id=? AND status='executing'").run(serialized,run,call).changes!==1)throw Error('工具执行状态已变化')
      if(this.db.prepare('SELECT id FROM chat_runs WHERE id=?').get(run))this.event(run,'tool.completed',{callId:call})
    })
  }
  uncertainEffect(run:string,call:string){
    this.db.prepare("UPDATE effects SET status='unknown' WHERE run=? AND call_id=? AND status='executing'").run(run,call)
  }
}
export function openStore(env:NodeJS.ProcessEnv=process.env){return new AppStore(join(env.AGENT_DATA_DIR||'.workbench/v7','workbench.sqlite'))}
