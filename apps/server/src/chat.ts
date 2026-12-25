import { compactSession } from '@agent-workbench/core/agent/context-snapshot'
import type { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { createUIMessageStreamResponse, toUIMessageStream, type ModelMessage, type TextStreamPart, type ToolSet } from 'ai'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { streamChat,contextForTurn,type Environment } from '@agent-workbench/core/agent/chat'
import { contextBudget } from '@agent-workbench/core/agent/context'
import {loadProfiles,profileEnvironment,publicProfile,type ModelProfile} from '@agent-workbench/core/config/index'
import { createModel } from '@agent-workbench/core/providers/index'
import { AppStore, openStore } from '@agent-workbench/core/storage/index'
import { sessionScope } from '@agent-workbench/core/storage/scope'

const idSchema=z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const inputSchema=z.discriminatedUnion('action',[
  z.object({action:z.literal('send'),text:z.string().trim().min(1).max(32_000)}).strict(),
  z.object({action:z.literal('resume')}).strict()
])

// 历史只从可信 SQLite 读取；不下发供应商元数据、密钥或推理内容。
export function visibleHistory(messages:ModelMessage[]){
  return messages.flatMap(message=>{
    if(typeof message.content==='string')return message.role==='user'||message.role==='assistant'?[{role:message.role==='user'&&message.content.startsWith('[Workbench 当前运行上下文数据')?'context':message.role,text:message.content}]:[]
    return message.content.flatMap(part=>{
      if(part.type==='text')return [{role:message.role,text:part.text}]
      if(part.type==='tool-call')return [{role:'tool',text:'调用 '+part.toolName,input:part.input,callId:part.toolCallId}]
      if(part.type==='tool-result')return [{role:'tool',text:'结果 '+part.toolName,output:part.output,callId:part.toolCallId}]
      if(part.type==='tool-approval-response')return [{role:'tool',text:part.approved?'已批准工具':'已拒绝工具'}]
      return []
    })
  })
}

export async function mountChat(app:Hono,store:AppStore=openStore()){
  const catalog=loadProfiles()
  const defaultProfile=catalog.profiles.find(p=>p.id===(process.env.AGENT_PROFILE||catalog.defaultId)&&p.available)
  if(!defaultProfile)throw Error('没有可用的模型配置')
  let first:Environment|undefined=await openEnvironment(profileEnvironment(process.env,defaultProfile))
  const toolTypes=Object.fromEntries(Object.entries(first.tools).map(([name,t])=>[name,t.type]))
  const harnessInfo={preset:first.harness?.preset.id??'general',workspace:first.workspace,...first.harness?.extensions.info()}
  const profiles=new Map<string,{profile:ModelProfile;env:NodeJS.ProcessEnv;scope:string;budget:number}>()
  for(const profile of catalog.profiles.filter(p=>p.available)){
   const env=profileEnvironment(process.env,profile)
   profiles.set(profile.id,{profile,env,scope:await sessionScope(profile.config,first.tools,env,first.harness?.scope),budget:contextBudget(env.AGENT_CONTEXT_CHARS)})
  }
  const environments=new Map<string,Promise<Environment>>()
  let closing=false
  const starting=new Map<string,Promise<void>>(),running=new Map<string,AbortController>(),settling=new Map<string,Promise<void>>()
  function profileFor(id:string){
   idSchema.parse(id)
   const row=store.db.prepare('SELECT scope,profile FROM sessions WHERE id=?').get(id)
   if(!row)throw Error('会话不存在')
   const candidates=row.profile?[profiles.get(String(row.profile))]:[profiles.get(defaultProfile!.id),...profiles.values()]
   return candidates.find(p=>p?.scope===row.scope)
  }
  async function environment(id:string,profile:NonNullable<ReturnType<typeof profileFor>>){
    if(!environments.has(id)){
      if(environments.size>=32){
       const idle=[...environments.keys()].find(key=>!running.has(key)&&!starting.has(key)&&!store.jobs(key).some(job=>job.status==='running'))
       if(!idle)throw Error('本次服务会话数已达上限')
       const old=environments.get(idle)!;environments.delete(idle);await (await old).close()
      }
      const env=profile.profile.id===defaultProfile!.id?first:undefined
      if(env)first=undefined
      environments.set(id,(env?Promise.resolve(env):openEnvironment(profile.env)).catch(error=>{environments.delete(id);throw error}))
    }
    return await environments.get(id)!
  }
  function check(id:string){if(!profileFor(id))throw Error('会话配置已变化，仅允许读取');return id}
  function detail(id:string,readOnly=false){
    const state=readOnly?{status:'readonly' as const}:store.state(id),row=store.activeRow(id)
    const messages=row?JSON.parse(String(row.messages)) as ModelMessage[]:store.history(id)
    const resumeTools=row&&!readOnly?store.db.prepare('SELECT id,call_id,tool,input,decision FROM chat_approvals WHERE run=? AND decision IS NOT NULL').all(String(row.id)).map(a=>({id:String(a.id),toolCallId:String(a.call_id),tool:String(a.tool),input:JSON.parse(String(a.input)),decision:a.decision===1,dynamic:toolTypes[String(a.tool)]==='dynamic'})):[]
    const runs=store.listRuns(id),entry=profileFor(id);return {id,model:entry?publicProfile(entry.profile):undefined,state,readOnly,resumeTools,history:visibleHistory(messages),usage:store.usage(id),runs,plan:runs[0]?.plan??[],jobs:store.jobs(id)}
  }
  app.get('/api/models',c=>c.json({defaultProfile:defaultProfile!.id,profiles:catalog.profiles.map(publicProfile)}))
  app.get('/api/sessions',c=>c.json({sessions:store.listSessionOverview(profiles.get(defaultProfile!.id)!.scope).map(s=>{const entry=profileFor(s.id);return {...s,compatible:!!entry,title:detail(s.id,!entry).history.find(m=>m.role==='user')?.text.slice(0,70)}}),model:{provider:defaultProfile!.config.provider,id:defaultProfile!.config.model},defaultProfile:defaultProfile!.id,profiles:catalog.profiles.map(publicProfile),harness:harnessInfo}))
  app.post('/api/sessions',async c=>{
   const body=z.object({profile:idSchema.optional()}).strict().parse(await c.req.json())
   const selected=profiles.get(body.profile??defaultProfile!.id)
   if(!selected)throw Error('模型配置不可用')
   const id=randomUUID();store.ensureSession(id,selected.scope,selected.profile.explicit?selected.profile.id:undefined);return c.json(detail(id),201)
  })
  app.get('/api/sessions/:id',c=>{const id=idSchema.parse(c.req.param('id'));return c.json(detail(id,!profileFor(id)))})
  app.get('/api/sessions/:id/jobs',c=>{const id=idSchema.parse(c.req.param('id'));profileFor(id);return c.json(store.jobs(id))})
  app.post('/api/sessions/:id/jobs/:job/cancel',async c=>{
   const id=check(c.req.param('id')),job=z.uuid().parse(c.req.param('job'));z.object({}).strict().parse(await c.req.json())
   const env=await environments.get(id)
   if(!env?.jobs)throw Error('当前进程没有后台任务')
   await env.jobs.cancel(store,id,job);return c.json(detail(id))
  })
  app.get('/api/legacy-tasks',c=>c.json(store.legacyTasks()))
  app.get('/api/sessions/:id/runs',c=>c.json(store.listRuns(check(c.req.param('id')))))
  app.get('/api/sessions/:id/runs/:run/events',c=>c.json(store.events(check(c.req.param('id')),idSchema.parse(c.req.param('run')),z.coerce.number().int().min(0).parse(c.req.query('after')??0))))
  app.get('/api/sessions/:id/usage',c=>c.json(store.usage(check(c.req.param('id')))))
  app.post('/api/sessions/:id/compact',async c=>{const id=check(c.req.param('id'));z.object({}).strict().parse(await c.req.json());return c.json({change:compactSession(store,id,profileFor(id)!.budget,'manual'),...detail(id)})})
  app.post('/api/sessions/:id/approval',async c=>{
    const id=check(c.req.param('id')),body=z.object({id:z.string().min(1).max(500),allow:z.boolean()}).strict().parse(await c.req.json())
    store.decide(id,body.id,body.allow);return c.json(detail(id))
  })
  app.post('/api/sessions/:id/abandon',c=>{const id=check(c.req.param('id'));store.abandon(id);return c.json(detail(id))})
  app.post('/api/sessions/:id/stop',c=>{const id=check(c.req.param('id'));running.get(id)?.abort();return c.json(detail(id))})
  app.post('/api/sessions/:id/chat',async c=>{
    const id=check(c.req.param('id')),body=inputSchema.parse(await c.req.json())
    if(closing)return c.json({error:'服务正在关闭'},503)
    if(running.has(id)||starting.has(id))return c.json({error:'当前会话正在执行'},409)
    if(starting.size+running.size>=4)return c.json({error:'服务并发运行数已达上限'},429)
    let ready!:()=>void
    starting.set(id,new Promise<void>(resolve=>{ready=resolve}))
    try{
    const profile=profileFor(id)!;const env=await environment(id,profile)
    if(await sessionScope(profile.profile.config,env.tools,profile.env,env.harness?.scope)!==profile.scope)return c.json({error:'执行环境配置已变化'},409)
    if(closing)return c.json({error:'服务正在关闭'},503)
    const run=body.action==='send'?store.start(id,body.text,env.sandboxId,await contextForTurn(store,id,env)):store.claim(id,env.sandboxId)
    if(run.status!=='running')return c.json({error:'请检查待审批或待核实状态'},409)
    const abort=new AbortController()
    running.set(id,abort)
    let detached=false
    const stream=new ReadableStream<TextStreamPart<ToolSet>>({
      start(controller){
        // 客户端断开只停止传输，不中止 SQLite 检查点或已批准工具的记录。
        const emit=(part:TextStreamPart<ToolSet>)=>{if(!detached)try{controller.enqueue(part)}catch{detached=true}}
        const settled=streamChat(store,run,createModel(profile.profile.config),env,profile.budget,emit,abort.signal).then(result=>{
          if(result.message)emit({type:'error',error:Error(result.message)})
        }).catch(()=>emit({type:'error',error:Error('运行失败，请检查会话状态')})).finally(()=>{
          running.delete(id);settling.delete(id)
          if(!detached)try{controller.close()}catch{ /* 已断开 */ }
        });settling.set(id,settled)
      },
      cancel(){detached=true}
    })
    return createUIMessageStreamResponse({stream:toUIMessageStream({stream,tools:env.tools,sendReasoning:false,sendSources:false,onError:()=> '运行中断，请查看会话状态'}),keepAliveMs:15000,headers:{'cache-control':'no-store'}})
    }finally{starting.delete(id);ready()}
  })
  return {async close(){
    closing=true
    await Promise.allSettled(starting.values())
    for(const controller of running.values())controller.abort()
    await Promise.allSettled(settling.values())
    await Promise.allSettled([...environments.values()].map(async e=>(await e).close()))
    await first?.close()
    store.close()
  }}
}
