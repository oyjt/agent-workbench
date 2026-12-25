import { randomUUID } from 'node:crypto'
import { AppStore, inputHash, openStore } from '@agent-workbench/core/storage/index'
import type { ApprovalRequest } from '@agent-workbench/core/storage/index'

export type TaskPlan={steps:string[]}
export type TaskApproval=ApprovalRequest&{key:string;task:string;token:string;decision?:boolean;consumed:boolean}
function parseApproval(row:Record<string,unknown>):TaskApproval{
  return {key:String(row.key),task:String(row.task),token:String(row.token),id:String(row.approval_id),toolCallId:String(row.call_id),tool:String(row.tool),input:JSON.parse(String(row.input)),decision:row.decision===null?undefined:row.decision===1,consumed:row.consumed===1}
}
function pidAlive(pid:number){try{process.kill(pid,0);return true}catch(e){return (e as NodeJS.ErrnoException).code!=='ESRCH'}}
export class TaskStore{
  readonly store:AppStore
  constructor(store:AppStore){
    this.store=store
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,goal TEXT NOT NULL,scope TEXT NOT NULL,run_id TEXT,status TEXT NOT NULL,plan TEXT,progress INTEGER NOT NULL DEFAULT 0,pause_requested INTEGER NOT NULL DEFAULT 0,result TEXT,created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS task_approvals(key TEXT PRIMARY KEY,task TEXT NOT NULL REFERENCES tasks(id),token TEXT NOT NULL UNIQUE,approval_id TEXT NOT NULL,call_id TEXT NOT NULL,tool TEXT NOT NULL,input TEXT NOT NULL,decision INTEGER,consumed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS task_artifacts(task TEXT NOT NULL REFERENCES tasks(id),call_id TEXT NOT NULL,input_hash TEXT NOT NULL,text TEXT NOT NULL,PRIMARY KEY(task,call_id));
      CREATE TABLE IF NOT EXISTS world_owner(id INTEGER PRIMARY KEY CHECK(id=1),pid INTEGER NOT NULL,token TEXT NOT NULL);
    `)
  }
  close(){this.store.close()}
  get db(){return this.store.db}
  acquire(){return this.store.transaction(()=>{
    const row=this.db.prepare('SELECT * FROM world_owner WHERE id=1').get()
    if(row&&pidAlive(Number(row.pid)))throw Error('已有本地 Workflow worker 正在运行')
    const token=randomUUID()
    this.db.prepare('INSERT OR REPLACE INTO world_owner(id,pid,token) VALUES (1,?,?)').run(process.pid,token)
    return token
  })}
  release(token:string){this.db.prepare('DELETE FROM world_owner WHERE id=1 AND token=?').run(token)}
  create(goal:string,scope:string){const id=randomUUID();this.db.prepare("INSERT INTO tasks(id,goal,scope,status,created) VALUES (?,?,?,'starting',?)").run(id,goal,scope,Date.now());return id}
  bind(id:string,run:string){this.store.transaction(()=>{
    const row=this.raw(id);if(row.run_id&&row.run_id!==run)throw Error('任务已绑定其他执行')
    this.db.prepare("UPDATE tasks SET run_id=?,status=CASE WHEN status='starting' THEN 'running' ELSE status END WHERE id=?").run(run,id)
  })}
  raw(id:string){const row=this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id);if(!row)throw Error('任务不存在');return row}
  detail(id:string){
    const row=this.raw(id)
    return {id,goal:String(row.goal),runId:row.run_id?String(row.run_id):null,status:String(row.status),pauseRequested:row.pause_requested===1,plan:row.plan?JSON.parse(String(row.plan)) as TaskPlan:null,progress:Number(row.progress),result:row.result?JSON.parse(String(row.result)) as string[]:null,
      approvals:this.db.prepare('SELECT * FROM task_approvals WHERE task=? AND consumed=0 ORDER BY rowid').all(id).map(r=>{const {token:_,...a}=parseApproval(r);return a}),
      artifacts:this.db.prepare('SELECT text FROM task_artifacts WHERE task=? ORDER BY rowid').all(id).map(r=>String(r.text))}
  }
  list(){return this.db.prepare('SELECT id FROM tasks ORDER BY created DESC LIMIT 100').all().map(r=>this.detail(String(r.id)))}
  pause(id:string){this.db.prepare("UPDATE tasks SET pause_requested=1 WHERE id=? AND status IN ('starting','running')").run(id)}
  shouldPause(id:string){return this.raw(id).pause_requested===1}
  clearPause(id:string){this.db.prepare('UPDATE tasks SET pause_requested=0 WHERE id=?').run(id)}
  setPlan(id:string,plan:TaskPlan){this.db.prepare('UPDATE tasks SET plan=? WHERE id=?').run(JSON.stringify(plan),id)}
  progress(id:string,n:number,result:string[]){this.db.prepare('UPDATE tasks SET progress=?,result=? WHERE id=?').run(n,JSON.stringify(result),id)}
  status(id:string,status:string){this.db.prepare('UPDATE tasks SET status=? WHERE id=?').run(status,id)}
  request(id:string,key:string,token:string,a:ApprovalRequest){this.store.transaction(()=>{
    this.db.prepare('INSERT OR IGNORE INTO task_approvals(key,task,token,approval_id,call_id,tool,input) VALUES (?,?,?,?,?,?,?)').run(key,id,token,a.id,a.toolCallId,a.tool,JSON.stringify(a.input))
    const row=this.db.prepare('SELECT * FROM task_approvals WHERE key=?').get(key)!
    if(row.task!==id||row.token!==token||row.approval_id!==a.id||row.call_id!==a.toolCallId||row.tool!==a.tool||inputHash(a.tool,JSON.parse(String(row.input)))!==inputHash(a.tool,a.input))throw Error('审批请求不一致')
  })}
  decide(id:string,key:string,allow:boolean){return this.store.transaction(()=>{
    const row=this.db.prepare('SELECT * FROM task_approvals WHERE key=? AND task=?').get(key,id)
    if(!row)throw Error('审批不存在')
    if(row.decision!==null){if(row.decision!==Number(allow))throw Error('审批已作出不同决定');return}
    if(['completed','failed','cancelled','canceled'].includes(String(this.raw(id).status)))throw Error('任务已结束')
    this.db.prepare('UPDATE task_approvals SET decision=? WHERE key=?').run(Number(allow),key)
  })}
  decided(){return this.db.prepare("SELECT a.* FROM task_approvals a JOIN tasks t ON t.id=a.task WHERE a.decision IS NOT NULL AND a.consumed=0 AND t.status NOT IN ('failed','cancelled','canceled','completed')").all().map(parseApproval)}
  consume(key:string,decision:boolean){this.store.transaction(()=>{
    const row=this.db.prepare('SELECT decision FROM task_approvals WHERE key=?').get(key)
    if(!row||row.decision!==Number(decision))throw Error('审批决定未持久化或不一致')
    this.db.prepare('UPDATE task_approvals SET consumed=1 WHERE key=?').run(key)
  })}
  // SQLite 产物与幂等键同一事务提交，无跨库副作用窗口。
  record(id:string,call:string,text:string){return this.store.transaction(()=>{
    const hash=inputHash('record_result',{text}),status=this.raw(id).status
    if(['cancelled','canceled','failed'].includes(String(status)))throw Error('任务已终止')
    this.db.prepare('INSERT OR IGNORE INTO task_artifacts(task,call_id,input_hash,text) VALUES (?,?,?,?)').run(id,call,hash,text)
    const row=this.db.prepare('SELECT * FROM task_artifacts WHERE task=? AND call_id=?').get(id,call)!
    if(row.input_hash!==hash)throw Error('副作用标识冲突')
    return {recorded:true,text:String(row.text)}
  })}
}
export function openTasks(){return new TaskStore(openStore())}
