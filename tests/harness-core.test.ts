import {describe,it,expect} from 'vitest'
import {MockLanguageModelV4} from 'ai/test'
import {simulateReadableStream,type ModelMessage,type LanguageModelUsage} from 'ai'
import { AppStore } from '../src/storage/index.ts'
import { stableInstructions,contextDelta,orderedTools } from '../src/agent/prompt.ts'
import { createBasicAgent } from '../src/agent/index.ts'
import { normalizeUsage,summarizeUsage } from '../src/agent/metrics.ts'
import { compactSession,restoreContext } from '../src/agent/context-snapshot.ts'
import { streamChat,type Environment } from '../src/agent/chat.ts'
import { builtinTools } from '../src/tools/builtin.ts'

const usage={inputTokens:{total:100,noCache:20,cacheRead:70,cacheWrite:10},outputTokens:{total:12,text:10,reasoning:2}}
const stop={unified:'stop' as const,raw:'stop'}
const streamModel=()=>new MockLanguageModelV4({doStream:async()=>({stream:simulateReadableStream({chunks:[{type:'text-start',id:'text'},{type:'text-delta',id:'text',delta:'结果已完成'},{type:'text-end',id:'text'},{type:'finish',finishReason:stop,usage}]})})})
const env:Environment={tools:builtinTools,policy:{},sandbox:undefined,sandboxId:undefined,fileCount:undefined,close:async()=>{}}
describe('缓存感知核心',()=>{
 it('静态 prompt、工具排序和动态上下文增量确定',()=>{
  expect(stableInstructions([{id:'b',order:2,text:'B'},{id:'a',order:1,text:'A'}])).toEqual(stableInstructions([{id:'a',order:1,text:'A'},{id:'b',order:2,text:'B'}]))
  expect(Object.keys(orderedTools({z:builtinTools.sum,a:builtinTools.current_time}))).toEqual(['a','z'])
  const first=contextDelta(undefined,[{id:'cwd',text:'/work'}]);expect(first.message).toBeDefined()
  expect(contextDelta(first.hash,[{id:'cwd',text:'/work'}]).message).toBeUndefined()
  expect(contextDelta(first.hash,[]).message).toBeDefined()
  expect(stableInstructions([],true)).toMatchObject({role:'system',providerOptions:{anthropic:{cacheControl:{type:'ephemeral'}}}})
 })
 it('同一模型真实 SDK 生成调用拥有稳定 prompt prefix',async()=>{
  const model=new MockLanguageModelV4({doGenerate:async()=>({content:[{type:'text',text:'ok'}],finishReason:stop,usage,warnings:[]})})
  const agent=createBasicAgent(model)
  const first=await agent.generate({prompt:'第一轮'})
  await agent.generate({messages:[{role:'user',content:'第一轮'},...first.responseMessages,{role:'user',content:'第二轮'}]})
  const [a,b]=model.doGenerateCalls
  expect(a?.tools).toEqual(b?.tools)
  expect(a?.prompt[0]).toEqual(b?.prompt[0])
  expect(JSON.stringify(b?.prompt)).toContain('第一轮')
 })
 it('实际 streaming callback 按模型调用累计，未报字段不伪造',async()=>{
  const store=new AppStore()
  try{
   store.ensureSession('s','scope')
   const run=store.start('s','请回复')
   expect((await streamChat(store,run,streamModel(),env,64_000,()=>{})).status).toBe('completed')
   const actual=store.usage('s')
   expect(actual.session.calls).toBe(1);expect(actual.session.totals.inputTokens).toBe(100);expect(actual.session.totals.cacheReadTokens).toBe(70)
   expect(actual.session.cacheHitRate).toBe(.7)
   const missing:LanguageModelUsage={inputTokens:undefined,outputTokens:undefined,totalTokens:undefined,inputTokenDetails:{cacheReadTokens:undefined,cacheWriteTokens:undefined,noCacheTokens:undefined},outputTokenDetails:{textTokens:undefined,reasoningTokens:undefined}}
   const metric=normalizeUsage(missing)
   expect(metric.inputTokens).toBeNull();expect(metric.cacheReadTokens).toBeNull()
   const incomplete=summarizeUsage([{id:'x',run:'r',attempt:1,provider:'p',model:'m',startedAt:0,toolCount:0,status:'completed',usage:metric}])
   expect(incomplete.cacheHitRate).toBeNull();expect(incomplete.totals.totalTokens).toBeNull()
  }finally{store.close()}
 })
 it('手工压缩保留原始历史、跨调用稳定快照、归档会话隔离',()=>{
  const store=new AppStore()
  try{
   store.ensureSession('s','scope');store.ensureSession('other','scope')
   const first=store.start('s','用户约束：不要修改文件')
   const raw:ModelMessage[]=[...first.messages,{role:'assistant',content:'较长工作输出'.repeat(4000)}]
   store.complete(first,raw)
   const result=compactSession(store,'s',4000,'manual')
   expect(result?.afterChars).toBeLessThan(result!.beforeChars)
   expect(store.history('s')).toEqual(raw)
   const snapshot=store.contextSnapshot('s')!
   expect(JSON.stringify(snapshot.messages)).toContain('不要修改文件')
   const next=store.start('s','继续执行')
   expect(restoreContext(store,'s',next.messages).slice(0,snapshot.messages.length)).toEqual(snapshot.messages)
   const id=store.archiveContext('s','secret test text')
   expect(store.readContextArchive('s',id).text).toContain('secret test text')
   expect(()=>store.readContextArchive('other',id)).toThrow('当前会话')
   expect(()=>compactSession(store,'s',4000,'manual')).toThrow('任务')
  }finally{store.close()}
 })
})
