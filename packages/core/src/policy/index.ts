import { z } from 'zod'
import type { ToolSet } from 'ai'
export type Permission='allow'|'ask'|'deny'
export type Policy=Record<string,Permission>
const safeTools=new Set(['current_time','load_skill','read_context','search_tools','update_plan','list_files','read_file','search_files','git_status','git_diff','read_project_rules','job_status'])
const schema=z.record(z.string().regex(/^(?:\*|[A-Za-z0-9_-]{1,64})$/),z.enum(['allow','ask','deny']))
export function readPolicy(value?:string):Policy {
  return value?schema.parse(JSON.parse(value)):{}
}

// 默认仅内置无副作用工具可自动运行；配置只能收紧不能放宽敏感工具审批。
export function permission(name:string,tools:ToolSet,policy:Policy):Permission{
  if(!Object.hasOwn(tools,name))return 'deny'
  const decisions=[safeTools.has(name)?'allow':'ask',policy['*'],Object.hasOwn(policy,name)?policy[name]:undefined]
  return decisions.includes('deny')?'deny':decisions.includes('ask')?'ask':'allow'
}
export function toolApproval(name:string,tools:ToolSet,policy:Policy){
  const value=permission(name,tools,policy)
  return value==='deny'?'denied' as const:value==='ask'?'user-approval' as const:'not-applicable' as const
}
