import { it,expect } from 'vitest'
import { spawn,type ChildProcess } from 'node:child_process'
import { createServer,type AddressInfo } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { mkdtemp,readFile,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'

const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))
async function eventually<T>(fn:()=>Promise<T>,check:(v:T)=>boolean,ms=15000){
  const end=Date.now()+ms
  let last:unknown
  while(Date.now()<end){try{const value=await fn();if(check(value))return value;last=value}catch(error){last=error}await delay(100)}
  throw Error('等待超时：'+String(last))
}
it('Workflow Local World 真实进程恢复 hook、持久化 SQLite、重试与取消；中断副作用验证',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'aw-workflow-audit-'))
  const net=createServer().listen(0,'127.0.0.1');await once(net,'listening');const port=(net.address() as AddressInfo).port;await new Promise<void>(resolve=>net.close(()=>resolve()))
  const base=`http://127.0.0.1:${port}`
  let providerCalls=0
  const provider=createHttpServer(async(req,res)=>{
    const chunks:Buffer[]=[];for await(const part of req)chunks.push(Buffer.from(part))
    providerCalls++
    const body=JSON.parse(Buffer.concat(chunks).toString())
    if(body.stream){
      res.writeHead(200,{'Content-Type':'text/event-stream'})
      for(const [delta,finish] of [[{role:'assistant'},null],[{content:'direct WorkflowAgent OK'},null],[{},'stop']]){
        res.write('data: '+JSON.stringify({id:'mock',object:'chat.completion.chunk',created:1,model:'mock',choices:[{index:0,delta,finish_reason:finish}]})+'\n\n')
      }
      res.end('data: [DONE]\n\n')
    }else{
      res.writeHead(200,{'Content-Type':'application/json'})
      res.end(JSON.stringify({id:'mock',object:'chat.completion',created:1,model:'mock',choices:[{index:0,message:{role:'assistant',content:'direct WorkflowAgent OK'},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}))
    }
  }).listen(0,'127.0.0.1')
  await once(provider,'listening')
  const providerURL=`http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`
  let child:ChildProcess|undefined;let logs=''
  async function boot(){
    child=spawn(process.execPath,['tests/fixtures/workflow-server.mjs'],{env:{...process.env,PORT:String(port),AUDIT_WORLD:join(dir,'world'),AUDIT_PROVIDER_URL:providerURL,WORKFLOW_TARGET_WORLD:'local',WORKFLOW_LOCAL_DATA_DIR:join(dir,'world')},stdio:['ignore','pipe','pipe']})
    logs='';child.stdout?.on('data',c=>logs+=String(c));child.stderr?.on('data',c=>logs+=String(c))
    await eventually(async()=>logs,v=>v.includes('READY'),60000)
  }
  async function kill(){if(child&&child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill('SIGKILL');await done}child=undefined}
  async function req(path:string,data?:unknown){
    const response=await fetch(base+path,data===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)})
    if(!response.ok)throw Error('HTTP '+response.status+' '+await response.text())
    return await response.json() as {id?:string;status?:string;ok?:boolean;result?:string}
  }
  const lines=async(file:string)=>(await readFile(file,'utf8')).trim().split('\n')
  try{
    await boot()
    const direct=await req('/start',{kind:'agent',path:'直接模型测试'})
    await eventually(()=>req('/status/'+direct.id),v=>v.status==='completed',20000)
    expect((await req('/result/'+direct.id)).result).toBe('direct WorkflowAgent OK')
    expect(providerCalls).toBe(1)
    const marker=join(dir,'effect.txt'),token=randomUUID()
    const {id}=await req('/start',{path:marker,token})
    expect(id).toBeTruthy()
    await eventually(()=>lines(marker),v=>v.includes('first'))
    await delay(700)
    await kill()
    await boot()
    await eventually(()=>req('/resume',{token,text:'resumed'}),v=>v.ok===true)
    await eventually(()=>req('/status/'+id),v=>v.status==='completed',20000)
    expect(await lines(marker)).toEqual(['first','resumed'])
    expect((await readFile(join(dir,'world/world.db'))).subarray(0,15).toString()).toBe('SQLite format 3')
    const retry=join(dir,'retry.txt')
    const r=await req('/start',{kind:'retry',path:retry})
    await eventually(()=>req('/status/'+r.id),v=>v.status==='completed',20000)
    expect(await lines(retry)).toEqual(['attempt','attempt'])
    const cancel=join(dir,'cancel.txt'),cancelToken=randomUUID()
    const c=await req('/start',{path:cancel,token:cancelToken})
    await eventually(()=>lines(cancel),v=>v.includes('first'))
    await req('/cancel/'+c.id)
    await eventually(()=>req('/status/'+c.id),v=>v.status==='cancelled'||v.status==='canceled')
    const crash=join(dir,'crash.txt')
    const x=await req('/start',{kind:'interrupt',path:crash})
    await eventually(()=>lines(crash),v=>v.includes('effect'))
    await kill()
    await boot()
    const status=await eventually(async()=>({state:(await req('/status/'+x.id)).status,lines:await lines(crash)}),v=>v.state==='failed'||v.state==='completed'||v.lines.length>1,15000)
    // 审计真实副作用未知窗口：保存可复现的 SDK 行为，不能把 maxRetries=0 当作任意外部操作的 exactly-once 保证。
    console.log('interrupted maxRetries=0:',JSON.stringify(status))
    expect(status).toEqual({state:'failed',lines:['effect']})
  }catch(error){console.error(logs);throw error}
  finally{await kill();provider.closeAllConnections();await new Promise<void>(resolve=>provider.close(()=>resolve()));await rm(dir,{recursive:true,force:true})}
},180000)
