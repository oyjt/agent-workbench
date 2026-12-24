import { splitMessages, validateModelMessages, type ModelMessage } from 'ai'
import { z } from 'zod'
export const contextBudget = (value?:string) => value===undefined?64_000:z.coerce.number().int().min(4096).max(1_000_000).parse(value)
export class ContextLimitError extends Error{
  constructor(){super('当前轮次超出上下文预算，请缩短任务或调整 AGENT_CONTEXT_CHARS 后恢复。')}
}
// 官方 helper 按原子交换拆分，保留当前轮次和工具/审批链。字符数是近似预算，不是 token 数。
export function compactContext(messages:ModelMessage[],budget:number){
  const count=(value:readonly ModelMessage[])=>JSON.stringify(value).length
  if(count(messages)<=budget)return messages
  const split=splitMessages({messages,maxRecentTokens:budget,countTokens:count,keepCurrentTurn:true})
  // SDK 保证原子交换；额外丢弃最前面无用户起始的旧答复，兼容要求 user 开头的供应商。
  const firstUser=split.recent.findIndex(message=>message.role==='user')
  const recent=firstUser>0?split.recent.slice(firstUser):split.recent
  const kept=[...split.system,...split.custom,...recent]
  if(count(kept)>budget)throw new ContextLimitError()
  if(!validateModelMessages({messages:kept,previousMessages:messages}).valid)throw Error('上下文工具协议链无效')
  return kept
}
