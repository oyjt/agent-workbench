import {tool,type LanguageModel,type TextStreamPart,type ToolSet} from 'ai'
import {z} from 'zod'
import type { AppStore, ChatRun, ApprovalRequest } from '../storage/index.ts'
import type { openEnvironment } from './environment.ts'
import { guardedTools } from '../tools/effect-guard.ts'
import { ContextLimitError,compactContext,contextChars } from './context.ts'
import { prepareContext,contextChange } from './context-snapshot.ts'
import { metricConfig,normalizeUsage } from './metrics.ts'
import { createAgent } from './index.ts'

export type Environment=Awaited<ReturnType<typeof openEnvironment>>
export type ChatResult={status:'completed'|'awaiting'|'paused'|'reconcile';message?:string}
export function contextArchiveTool(store:AppStore,session:string){
 return tool({description:'只读取当前会话已归档的历史或工具输出；不执行原工具。输入归档 ID 和字符 offset。',inputSchema:z.object({id:z.string().regex(/^[a-f0-9]{64}$/),offset:z.int().min(0).max(1_000_000).default(0)}).strict(),execute:({id,offset})=>store.readContextArchive(session,id,offset)})
}
// 每次调用由官方 ToolLoopAgent 完成；SQLite 保留完整历史，投影仅用于请求。
export async function streamChat(store:AppStore,run:ChatRun,model:LanguageModel,env:Environment,budget:number,emit:(part:TextStreamPart<ToolSet>)=>void,signal?:AbortSignal):Promise<ChatResult>{
 if(run.status==='reconcile')return {status:'reconcile',message:'工具结果或虚拟状态不确定，请人工核实后放弃任务。'}
 if(run.status==='awaiting')return {status:'awaiting'}
 const abort=new AbortController()
 const active=AbortSignal.any([abort.signal,AbortSignal.timeout(180_000),...(signal?[signal]:[])])
 try{
  store.attempt(run)
  const config=metricConfig()
  let lastInput=store.usage(run.session).session.last?.inputTokens??null
  const overWindow=()=>lastInput!==null&&config.window!==null&&lastInput>=config.window*config.trigger
  const tools=guardedTools({...env.tools,read_context:contextArchiveTool(store,run.session)},store,run.id,env.policy,abort)
  const initial=prepareContext(store,run,budget,overWindow())
  let lastCompactAt=-1
  const agent=createAgent(model,tools,{policy:env.policy,
   prepareStep:({messages,stepNumber})=>{
    const over=contextChars(messages)>budget
    const pressure=overWindow()&&lastCompactAt<stepNumber-2
    if(!over&&!pressure)return {}
    const compacted=compactContext(messages,budget,value=>store.archiveContext(run.session,value),pressure)
    if(compacted!==messages){lastCompactAt=stepNumber;store.recordContextChange(run.session,contextChange(messages,compacted,'step'));return {messages:compacted}}
    return {}
   },
   onLanguageModelCallStart:event=>store.beginModelCall(run,{callId:event.callId,provider:event.provider,modelId:event.modelId,toolCount:event.tools?.length??0}),
   onLanguageModelCallEnd:event=>{
    const usage=normalizeUsage(event.usage,event.performance,config.window,config.prices)
    store.finishModelCall(run,event.callId,usage);lastInput=usage.inputTokens
   },
  })
  const result=await agent.stream({messages:initial,abortSignal:active,experimental_sandbox:env.sandbox})
  const requests:ApprovalRequest[]=[]
  for await(const part of result.stream){
   if(part.type==='tool-approval-request'&&!part.isAutomatic)requests.push({id:part.approvalId,toolCallId:part.toolCall.toolCallId,tool:part.toolCall.toolName,input:part.toolCall.input})
   if(part.type==='error')throw part.error instanceof ContextLimitError?part.error:Error('模型运行中断')
   if(part.type==='abort')throw Error('模型运行中断')
   emit(part)
  }
  active.throwIfAborted()
  const messages=[...run.messages,...await result.responseMessages]
  if(requests.length){store.waiting(run,messages,requests);return {status:'awaiting'}}
  if(await result.finishReason!=='stop')throw Error('执行预算或模型未正常结束')
  store.complete(run,messages)
  return {status:'completed'}
 }catch(error){
  store.pause(run)
  if(store.hasUnknown(run.id))return {status:'reconcile',message:'外部工具结果不确定，不会自动重试，请人工核实后放弃。'}
  return {status:'paused',message:error instanceof ContextLimitError?error.message:active.aborted?'运行已取消或超时，可恢复或放弃。':'运行已暂停，请检查模型、配置或执行预算，再恢复或放弃。'}
 }
}
