import type { LanguageModel, TextStreamPart, ToolSet } from 'ai'
import type { AppStore, ChatRun, ApprovalRequest } from '../storage/index.ts'
import type { openEnvironment } from './environment.ts'
import { guardedTools } from '../tools/effect-guard.ts'
import { ContextLimitError } from './context.ts'
import { createAgent } from './index.ts'

export type Environment=Awaited<ReturnType<typeof openEnvironment>>
export type ChatResult={status:'completed'|'awaiting'|'paused'|'reconcile';message?:string}

// 每次调用由官方 ToolLoopAgent 完成；应用仅存储可信历史、人工批准及故障状态。
export async function streamChat(store:AppStore,run:ChatRun,model:LanguageModel,env:Environment,budget:number,emit:(part:TextStreamPart<ToolSet>)=>void,signal?:AbortSignal):Promise<ChatResult>{
  if(run.status==='reconcile')return {status:'reconcile',message:'工具结果或虚拟状态不确定，请人工核实后放弃任务。'}
  if(run.status==='awaiting')return {status:'awaiting'}
  const abort=new AbortController()
  const active=AbortSignal.any([abort.signal,AbortSignal.timeout(180_000),...(signal?[signal]:[])])
  try{
    store.attempt(run)
    const tools=guardedTools(env.tools,store,run.id,env.policy,abort)
    const agent=createAgent(model,tools,{policy:env.policy,budget})
    const result=await agent.stream({messages:run.messages,abortSignal:active,experimental_sandbox:env.sandbox})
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
