import { z } from 'zod'
import type { LanguageModelUsage, LanguageModelCallEndEvent } from 'ai'
const count=z.number().finite().nonnegative().nullable()
export const metricSchema=z.object({
 inputTokens:count,outputTokens:count,cachedInputTokens:count,cacheReadTokens:count,cacheWriteTokens:count,nonCachedInputTokens:count,
 reasoningTokens:count,totalTokens:count,ttftMs:count,durationMs:count,estimatedCostUsd:count,contextWindowTokens:count,
})
export type UsageMetric=z.infer<typeof metricSchema>
const numeric=(v:number|undefined):number|null=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null
const priceSchema=z.object({input:z.number().finite().nonnegative(),output:z.number().finite().nonnegative(),cacheRead:z.number().finite().nonnegative().optional(),cacheWrite:z.number().finite().nonnegative().optional()}).strict()
export type TokenPrices=z.infer<typeof priceSchema>
export function metricConfig(env:NodeJS.ProcessEnv=process.env){
 return {window:env.AGENT_CONTEXT_WINDOW?z.coerce.number().int().min(1024).max(10_000_000).parse(env.AGENT_CONTEXT_WINDOW):null,
 trigger:env.AGENT_CONTEXT_TRIGGER?z.coerce.number().min(.5).max(.95).parse(env.AGENT_CONTEXT_TRIGGER):.8,
 prices:env.AGENT_TOKEN_PRICES?priceSchema.parse(JSON.parse(env.AGENT_TOKEN_PRICES)):undefined}
}
export function normalizeUsage(usage:LanguageModelUsage,performance?:Pick<LanguageModelCallEndEvent['performance'],'responseTimeMs'|'timeToFirstOutputMs'>,window:number|null=null,prices?:TokenPrices):UsageMetric{
 const input=numeric(usage.inputTokens),output=numeric(usage.outputTokens),read=numeric(usage.inputTokenDetails?.cacheReadTokens),write=numeric(usage.inputTokenDetails?.cacheWriteTokens),uncached=numeric(usage.inputTokenDetails?.noCacheTokens)
 // 缺失的 cache/read/write 不能擅自按 0 算费用。只有提供无缓存 token 总数且计数可核对时估算。
 let cost:number|null=null
 if(prices&&input!==null&&output!==null&&uncached!==null&&read!==null&&write!==null&&uncached+read+write===input&&(read===0||prices.cacheRead!==undefined)&&(write===0||prices.cacheWrite!==undefined)){
  cost=(uncached*prices.input+read*(prices.cacheRead??0)+write*(prices.cacheWrite??0)+output*prices.output)/1_000_000
 }
 return {inputTokens:input,outputTokens:output,cachedInputTokens:read,cacheReadTokens:read,cacheWriteTokens:write,nonCachedInputTokens:uncached,reasoningTokens:numeric(usage.outputTokenDetails?.reasoningTokens),totalTokens:numeric(usage.totalTokens),ttftMs:numeric(performance?.timeToFirstOutputMs),durationMs:numeric(performance?.responseTimeMs),estimatedCostUsd:cost,contextWindowTokens:window}
}
export type ToolDelta={added:string[];removed:string[];changed:string[]}
export interface CallMetric {toolDelta?:ToolDelta|null;id:string;run:string;attempt:number;provider:string;model:string;startedAt:number;toolCount:number;status:'started'|'completed';usage:UsageMetric|null}
const totalsKeys=['inputTokens','outputTokens','cachedInputTokens','cacheReadTokens','cacheWriteTokens','nonCachedInputTokens','reasoningTokens','totalTokens','estimatedCostUsd'] as const
export function summarizeUsage(calls:readonly CallMetric[]){
 const completed=calls.filter(c=>c.status==='completed'&&c.usage)
 const totals=Object.fromEntries(totalsKeys.map(key=>{
  const values=completed.map(c=>c.usage![key])
  return [key,completed.length&&completed.length===calls.length&&values.every(v=>v!==null)?values.reduce<number>((a,b)=>a+(b??0),0):null]
 })) as Record<typeof totalsKeys[number],number|null>
 const knownTotals=Object.fromEntries(totalsKeys.map(key=>[key,completed.map(c=>c.usage![key]).filter((v):v is number=>v!==null).reduce((a,b)=>a+b,0)]))
 const coverage=Object.fromEntries(totalsKeys.map(key=>[key,completed.filter(c=>c.usage![key]!==null).length]))
 const last=completed.at(-1)?.usage??null
 return {calls:calls.length,completed:completed.length,totals,knownTotals,coverage,cacheHitRate:totals.inputTokens&&totals.cacheReadTokens!==null?totals.cacheReadTokens/totals.inputTokens:null,contextWindowUsage:last?.inputTokens!=null&&last.contextWindowTokens?last.inputTokens/last.contextWindowTokens:null,last}
}
