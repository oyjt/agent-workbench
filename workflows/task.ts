import { WorkflowAgent } from '@ai-sdk/workflow'
import { createHook, getWorkflowMetadata } from 'workflow'
import { generateText, Output, tool, isStepCount, type ModelMessage, type ToolApprovalResponse } from 'ai'
import { z } from 'zod'
import { createModel } from '@agent-workbench/core/providers/index'
import { loadConfig } from '@agent-workbench/core/config/index'
import { inputHash } from '@agent-workbench/core/storage/index'
import { readPolicy } from '@agent-workbench/core/policy/index'
import { openTasks, type TaskPlan } from '@agent-workbench/server/legacy/store'

const planSchema=z.object({steps:z.array(z.string().min(1).max(1000)).min(1).max(5)})
async function model(){
  'use step'
  return createModel(loadConfig())
}
async function verify(id:string){
  'use step'
  const {apiKey:_,...config}=loadConfig(),tasks=openTasks()
  try{
    if(tasks.raw(id).scope!==inputHash('provider',config))throw Error('任务模型配置已改变')
    return readPolicy(process.env.AGENT_PERMISSIONS)
  }finally{tasks.close()}
}
async function shouldPause(id:string){
  'use step'
  const tasks=openTasks();try{return tasks.shouldPause(id)}finally{tasks.close()}
}
async function clearPause(id:string){
  'use step'
  const tasks=openTasks();try{tasks.clearPause(id)}finally{tasks.close()}
}
async function planTask(id:string,goal:string):Promise<TaskPlan>{
  'use step'
  const {output}=await generateText({model:createModel(loadConfig()),prompt:'将目标分解为 1–5 个可以顺序执行的步骤。不要执行工具。目标：'+goal,output:Output.object({schema:planSchema}),maxRetries:0,abortSignal:AbortSignal.timeout(90_000)})
  const tasks=openTasks();try{tasks.setPlan(id,output)}finally{tasks.close()}
  return output
}
planTask.maxRetries=1
async function bind(id:string,run:string){
  'use step'
  const tasks=openTasks();try{tasks.bind(id,run)}finally{tasks.close()}
}
async function progress(id:string,n:number,result:string[]){
  'use step'
  const tasks=openTasks();try{tasks.progress(id,n,result)}finally{tasks.close()}
}
async function request(id:string,key:string,token:string,approval:{id:string;toolCallId:string;tool:string;input:unknown}){
  'use step'
  const tasks=openTasks();try{tasks.request(id,key,token,approval)}finally{tasks.close()}
}
async function consume(key:string,decision:boolean){
  'use step'
  const tasks=openTasks();try{tasks.consume(key,decision)}finally{tasks.close()}
}
async function record({id,call,text}:{id:string;call:string;text:string}){
  'use step'
  const policy=readPolicy(process.env.AGENT_PERMISSIONS)
  if(policy['*']==='deny'||policy.record_result==='deny')throw Error('当前权限拒绝记录产物')
  const tasks=openTasks();try{return tasks.record(id,call,text)}finally{tasks.close()}
}
record.maxRetries=0
export async function runTask(id:string,goal:string){
  'use workflow'
  await bind(id,getWorkflowMetadata().workflowRunId)
  await verify(id)
  const plan=await planTask(id,goal),results:string[]=[]
  for(const [index,step] of plan.steps.entries()){
    if(await shouldPause(id)){
      const key=id+':pause:'+index,token='workbench:'+key
      await request(id,key,token,{id:key,toolCallId:key,tool:'pause',input:{step}})
      using hook=createHook<boolean>({token})
      const approved=await hook
      await consume(key,approved)
      if(!approved)throw Error('用户拒绝继续任务')
      await clearPause(id)
    }
    const policy=await verify(id)
    const agent=new WorkflowAgent({model, maxRetries:0, stopWhen:isStepCount(6),toolCallConcurrency:1,toolApproval:({toolCall})=>{
      const name=toolCall.toolName
      if(policy['*']==='deny'||policy[name]==='deny')return 'denied'
      return name==='record_result'||policy['*']==='ask'||policy[name]==='ask'?'user-approval':'not-applicable'
    }, tools:{
      sum:tool({description:'计算两个数字之和',inputSchema:z.object({a:z.number(),b:z.number()}),execute:async({a,b})=>a+b}),
      record_result:tool({description:'将任务产物持久化到当前任务（需要人工审批）',inputSchema:z.object({text:z.string().min(1).max(8000)}),needsApproval:true,execute:async({text},options)=>record({id,call:index+':'+options.toolCallId,text})})
    }})
    let messages:ModelMessage[]=[{role:'user',content:'目标：'+goal+'\n已完成步骤：'+JSON.stringify(results)+'\n当前步骤：'+step}]
    for(let iteration=0;iteration<8;iteration++){
      await verify(id)
      const result=await agent.generate({messages})
      messages=[...messages,...result.responseMessages]
      const pending=result.responseMessages.flatMap(m=>m.role==='assistant'&&Array.isArray(m.content)?m.content.filter(p=>p.type==='tool-approval-request'):[])
      if(!pending.length){results.push(result.text);break}
      if(iteration===7)throw Error('审批预算耗尽')
      const decisions:ToolApprovalResponse[]=[]
      for(const a of pending){
        const call=messages.flatMap(m=>m.role==='assistant'&&Array.isArray(m.content)?m.content.filter(p=>p.type==='tool-call'):[]).find(p=>p.toolCallId===a.toolCallId)
        if(!call)throw Error('审批缺少工具调用')
        const key=id+':'+index+':'+iteration+':'+a.approvalId,token='workbench:'+key
        await request(id,key,token,{id:a.approvalId,toolCallId:a.toolCallId,tool:call.toolName,input:call.input})
        using hook=createHook<boolean>({token})
        const approved=await hook
        await consume(key,approved)
        decisions.push({type:'tool-approval-response',approvalId:a.approvalId,approved})
      }
      messages=[...messages,{role:'tool',content:decisions}]
    }
    await progress(id,index+1,results)
  }
  return results
}
