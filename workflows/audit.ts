import { sleep, createHook } from 'workflow'
import { appendFileSync } from 'node:fs'

async function append(path:string, text:string) {
  'use step'
  appendFileSync(path,text+'\n')
  return text
}
append.maxRetries=0
export async function auditRecovery(path:string, token:string) {
  'use workflow'
  await append(path,'first')
  const hook=createHook<string>({token})
  const input=await hook
  await sleep('1s')
  await append(path,input)
  return input
}

async function interrupted(path:string) {
  'use step'
  appendFileSync(path,'effect\n')
  await new Promise(resolve=>setTimeout(resolve,30_000))
  return 'done'
}
interrupted.maxRetries=0
export async function auditInterrupted(path:string) {
  'use workflow'
  return await interrupted(path)
}
async function retryOnce(path:string) {
  'use step'
  const {existsSync}=await import('node:fs')
  const before=existsSync(path)
  appendFileSync(path,'attempt\n')
  if(!before)throw Error('first attempt')
  return 'retried'
}
retryOnce.maxRetries=1
export async function auditRetry(path:string) {
  'use workflow'
  return await retryOnce(path)
}

import { WorkflowAgent } from '@ai-sdk/workflow'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
async function auditModel() {
  'use step'
  return createOpenAICompatible({name:'audit-local',baseURL:process.env.AUDIT_PROVIDER_URL!,apiKey:'dummy'})('mock')
}
export async function auditWorkflowAgent(prompt:string) {
  'use workflow'
  const agent=new WorkflowAgent({model:auditModel,maxRetries:0})
  const result=await agent.generate({prompt})
  return result.text
}
