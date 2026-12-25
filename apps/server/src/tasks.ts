import { Hono } from 'hono'
import { createWorld } from '@workflow/world-local'
import { setWorld } from 'workflow/runtime'
import { start, getRun, resumeHook } from 'workflow/api'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { z } from 'zod'
import { openTasks, type TaskStore } from './legacy/store.ts'
import { loadConfig } from '@agent-workbench/core/config/index'
import { inputHash } from '@agent-workbench/core/storage/index'

export function providerScope(){const {apiKey:_,...config}=loadConfig();return inputHash('provider',config)}
export async function createTaskService(port:number){
  const tasks=openTasks(),owner=tasks.acquire()
  const dataDir=join(process.env.AGENT_DATA_DIR||'.workbench/v7','world')
  mkdirSync(dataDir,{recursive:true,mode:0o700})
  const world=createWorld({dataDir,baseUrl:'http://127.0.0.1:'+port})
  setWorld(world)
  const flow=await import(new URL('../../../.well-known/workflow/v1/flow.mjs',import.meta.url).href)
  const app=new Hono()
  app.post('/.well-known/workflow/v1/flow',c=>flow.POST(c.req.raw))
  app.on('HEAD','/.well-known/workflow/v1/flow',c=>flow.HEAD(c.req.raw))
  // 本地服务仅信任同源请求，避免第三方网页间接操作本地任务。
  app.use('*',async(c,next)=>{
    const host=c.req.header('host'),origin=c.req.header('origin')
    if(!['127.0.0.1:'+port,'localhost:'+port].includes(host??'')||(origin&&origin!=='http://'+host))return c.text('禁止跨源请求',403)
    if(!['GET','HEAD'].includes(c.req.method)&&!c.req.header('content-type')?.startsWith('application/json'))return c.text('需要 JSON 请求',415)
    await next()
  })
  app.get('/health',c=>c.json({ok:true}))
  async function refresh(id:string){
    const row=tasks.raw(id)
    if(row.run_id){
      const status=String(await getRun(String(row.run_id)).status)
      if(['completed','failed','canceled','cancelled'].includes(status))tasks.status(id,status)
    }
    return tasks.detail(id)
  }
  async function launch(goal:string){
    const id=tasks.create(goal,providerScope())
    try{const run=await start({workflowId:'workflow//./workflows/task//runTask'},[id,goal],{world});tasks.bind(id,run.runId);return tasks.detail(id)}
    catch{ // start 响应丢失时工作流仍可能运行，禁止自动重发。
      return tasks.detail(id)
    }
  }
  app.post('/api/tasks',async c=>{const {goal}=z.object({goal:z.string().trim().min(1).max(8000)}).parse(await c.req.json());return c.json(await launch(goal),201)})
  app.get('/api/tasks',async c=>c.json(await Promise.all(tasks.list().map(t=>refresh(t.id)))))
  app.get('/api/tasks/:id',async c=>c.json(await refresh(c.req.param('id'))))
  app.post('/api/tasks/:id/approval',async c=>{
    const {key,allow}=z.object({key:z.string().max(500),allow:z.boolean()}).parse(await c.req.json())
    const id=c.req.param('id');await refresh(id);tasks.decide(id,key,allow)
    return c.json(tasks.detail(id))
  })
  app.post('/api/tasks/:id/pause',async c=>{
    const id=c.req.param('id');await refresh(id);tasks.pause(id);return c.json(tasks.detail(id))
  })
  app.post('/api/tasks/:id/resume',async c=>{
    const id=c.req.param('id'),task=await refresh(id)
    const a=task.approvals.find(a=>a.tool==='pause')
    if(a)tasks.decide(id,a.key,true)
    else tasks.clearPause(id)
    return c.json(tasks.detail(id))
  })
  app.post('/api/tasks/:id/cancel',async c=>{
    const id=c.req.param('id'),task=tasks.detail(id)
    if(!task.runId)throw Error('尚未确认执行 ID')
    await getRun(task.runId).cancel();tasks.status(id,'cancelled');return c.json(tasks.detail(id))
  })
  app.post('/api/tasks/:id/retry',async c=>{
    const task=await refresh(c.req.param('id'))
    if(task.status!=='failed'||task.artifacts.length)throw Error('仅允许重试无已提交产物的失败任务')
    return c.json(await launch(task.goal),201)
  })
  app.onError((_e,c)=>c.json({error:'请求失败或状态不允许该操作'},400))
  let timer:ReturnType<typeof setInterval>|undefined, tick:Promise<void>|undefined
  const deliver=()=>{if(!tick)tick=dispatchDecisions(tasks).finally(()=>{tick=undefined});return tick}
  return {app,tasks,world,async run(){await world.start?.();timer=setInterval(()=>void deliver(),300);await deliver()},async close(){if(timer)clearInterval(timer);await tick;await world.close?.();tasks.release(owner);tasks.close()}}
}
// 决定先在应用库提交。hook 投递可能失败或响应丢失；只有 workflow 消费确认才停止重试。
export async function dispatchDecisions(tasks:TaskStore){
  for(const a of tasks.decided()){
    try{await resumeHook(a.token,a.decision!)}catch{ /* hook 可能尚未创建或已消费，等待持久确认 */ }
  }
}
