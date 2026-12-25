import { it,expect } from 'vitest'
import { spawn,type ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import { createServer as netServer,type AddressInfo } from 'node:net'
import { mkdtemp,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { AppStore } from '@agent-workbench/core/storage/index'
import { TaskStore } from '@agent-workbench/server/legacy/store'

const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms))
async function wait<T>(read:()=>Promise<T>,test:(v:T)=>boolean,ms=25000){
  const end=Date.now()+ms;let last:unknown
  while(Date.now()<end){try{const value=await read();if(test(value))return value;last=value}catch(e){last=e}await delay(150)}
  throw Error('超时：'+JSON.stringify(last))
}
it('正式任务：结构化计划、真实 WorkflowAgent、两次 SIGKILL 恢复审批，SQLite 产物不重复',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'aw-task-'))
  const net=netServer().listen(0,'127.0.0.1');await once(net,'listening');const port=(net.address() as AddressInfo).port;await new Promise<void>(r=>net.close(()=>r()))
  let rejectPlan=true
  const provider=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk)
    const body=JSON.parse(Buffer.concat(chunks).toString())
    const msg=body.messages??[],hasTool=msg.some((m:{role:string})=>m.role==='tool')
    const planning=!body.tools?.length
    if(planning&&rejectPlan&&JSON.stringify(msg).includes('重试验证')){
      res.writeHead(400,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:'mock plan failure',type:'invalid_request_error'}}));return
    }
    if(planning&&JSON.stringify(msg).includes('暂停验证'))await delay(800)
    const toolCall={id:'call-record',type:'function',function:{name:'record_result',arguments:JSON.stringify({text:'durable-note'})}}
    const message=planning?{role:'assistant',content:JSON.stringify({steps:['记录任务产物']})}:hasTool?{role:'assistant',content:'done'}:{role:'assistant',content:null,tool_calls:[toolCall]}
    const finish=planning||hasTool?'stop':'tool_calls'
    if(body.stream){
      res.writeHead(200,{'content-type':'text/event-stream'})
      for(const [delta,reason] of [[{role:'assistant'},null],[message.tool_calls?{tool_calls:[{index:0,...toolCall}]}:{content:message.content},null],[{},finish]])res.write('data: '+JSON.stringify({id:'mock',object:'chat.completion.chunk',created:1,model:'mock',choices:[{index:0,delta,finish_reason:reason}]})+'\n\n')
      res.end('data: [DONE]\n\n')
    }else{
      res.writeHead(200,{'content-type':'application/json'})
      res.end(JSON.stringify({id:'mock',object:'chat.completion',created:1,model:'mock',choices:[{index:0,message,finish_reason:finish}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}))
    }
  }).listen(0,'127.0.0.1');await once(provider,'listening')
  const env={...process.env,AGENT_DATA_DIR:dir,AGENT_PORT:String(port),AGENT_PROVIDER:'compatible',AGENT_MODEL:'mock',AGENT_API_KEY:'dummy',AGENT_BASE_URL:'http://127.0.0.1:'+(provider.address() as AddressInfo).port+'/v1',WORKFLOW_TARGET_WORLD:'local',WORKFLOW_LOCAL_DATA_DIR:join(dir,'world'),WORKFLOW_TOOL_APPROVAL_SECRET:'test-secret-long-enough'}
  let child:ChildProcess|undefined,logs=''
  async function boot(noDispatch=false){
    logs='';child=spawn(process.execPath,['tests/fixtures/task-worker.ts'],{env:{...env,NO_DISPATCH:noDispatch?'1':'0'},stdio:['ignore','pipe','pipe']})
    child.stdout?.on('data',c=>logs+=String(c));child.stderr?.on('data',c=>logs+=String(c));await wait(async()=>logs,v=>v.includes('READY'))
  }
  async function kill(){if(child&&child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill('SIGKILL');await done}child=undefined}
  async function req(path:string,data?:unknown){const r=await fetch('http://127.0.0.1:'+port+path,data===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});if(!r.ok)throw Error(await r.text());return await r.json() as ReturnType<TaskStore['detail']>}
  try{
    for(const afterDelivery of [false,true]){
      await boot(true)
      const task=await req('/api/tasks',{goal:'保存一个产物'})
      const path='/api/tasks/'+task.id
      const pending=await wait(()=>req(path),t=>t.approvals.length===1)
      const key=pending.approvals[0].key
      expect(pending.approvals[0].tool).toBe('record_result');expect(pending.artifacts).toEqual([])
      await req(path+'/approval',{key,allow:true})
      if(afterDelivery){
        await delay(800)
        const exit=once(child!,'exit')
        await req('/test/deliver',{}).catch(()=>{})
        await exit;child=undefined
      }else await kill()
      await boot()
      const done=await wait(()=>req(path),t=>t.status==='completed')
      expect(done.plan?.steps).toEqual(['记录任务产物']);expect(done.progress).toBe(1);expect(done.artifacts).toEqual(['durable-note']);expect(done.approvals).toEqual([])
      await req(path+'/approval',{key,allow:true})
      expect((await req(path)).artifacts).toEqual(['durable-note'])
      await kill()
    }
    await boot()
    const paused=await req('/api/tasks',{goal:'暂停验证'})
    const path='/api/tasks/'+paused.id
    await req(path+'/pause',{})
    const step=await wait(()=>req(path),t=>t.approvals.some(a=>a.tool==='pause'))
    expect(step.progress).toBe(0)
    await req(path+'/resume',{})
    await wait(()=>req(path),t=>t.approvals.some(a=>a.tool==='record_result'))
    await req(path+'/cancel',{})
    const cancelled=await wait(()=>req(path),t=>['cancelled','canceled'].includes(t.status))
    expect(cancelled.artifacts).toEqual([])
    // 真实产品 retry：失败任务保留原记录，只有无已提交产物时显式启动新执行。
    const failed=await req('/api/tasks',{goal:'重试验证'})
    await wait(()=>req('/api/tasks/'+failed.id),t=>t.status==='failed',35000)
    rejectPlan=false
    const retried=await req('/api/tasks/'+failed.id+'/retry',{})
    expect(retried.id).not.toBe(failed.id)
    const retriedPath='/api/tasks/'+retried.id
    const retryApproval=await wait(()=>req(retriedPath),t=>t.approvals.some(a=>a.tool==='record_result'))
    await req(retriedPath+'/approval',{key:retryApproval.approvals[0].key,allow:true})
    expect((await wait(()=>req(retriedPath),t=>t.status==='completed')).artifacts).toEqual(['durable-note'])
    // 实际 CLI 入口访问同一个本地 worker，而非另建 World。
    const cli=spawn(process.execPath,['apps/cli/src/tasks.ts','status',retried.id],{env,stdio:['ignore','pipe','pipe']})
    let stdout='';cli.stdout?.on('data',chunk=>stdout+=String(chunk))
    expect((await once(cli,'exit'))[0]).toBe(0)
    expect(JSON.parse(stdout).status).toBe('completed')
  }catch(e){console.error(logs);throw e}
  finally{await kill();provider.closeAllConnections();await new Promise<void>(r=>provider.close(()=>r()));await rm(dir,{force:true,recursive:true})}
},120000)
it('本地 World 拒绝并发 owner，SQLite 产物幂等键拒绝不同参数',()=>{
  const tasks=new TaskStore(new AppStore()),owner=tasks.acquire();expect(()=>tasks.acquire()).toThrow('已有')
  const id=tasks.create('test','scope')
  expect(tasks.record(id,'call','a')).toEqual({recorded:true,text:'a'})
  expect(tasks.record(id,'call','a')).toEqual({recorded:true,text:'a'})
  expect(()=>tasks.record(id,'call','b')).toThrow('冲突')
  expect(tasks.detail(id).artifacts).toEqual(['a'])
  tasks.release(owner);tasks.close()
})
