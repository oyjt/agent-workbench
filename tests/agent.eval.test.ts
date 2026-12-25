import { it,expect } from 'vitest'
import { MockLanguageModelV4 } from 'ai/test'
import { tool } from 'ai'
import { z } from 'zod'
import { createAgent } from '@agent-workbench/core/agent/index'
import { builtinTools } from '@agent-workbench/core/tools/builtin'

const usage={inputTokens:{total:3,noCache:3,cacheRead:undefined,cacheWrite:undefined},outputTokens:{total:2,text:2,reasoning:undefined}}
const call=(name:string,input:unknown,id='call-1')=>({content:[{type:'tool-call' as const,toolCallId:id,toolName:name,input:JSON.stringify(input)}],finishReason:{unified:'tool-calls' as const,raw:'tool_calls'},usage,warnings:[]})
const answer=(text:string)=>({content:[{type:'text' as const,text}],finishReason:{unified:'stop' as const,raw:'stop'},usage,warnings:[]})
// 确定性回归 Eval：模拟模型发出真实 SDK 工具调用；检查执行效果，不冒充线上模型质量评测。
it.each([
  {name:'正数求和',numbers:[7,9],expected:16},
  {name:'负数和小数',numbers:[-8.5,3.25,1.25],expected:-4},
  {name:'零值',numbers:[0,0],expected:0},
])('Eval $name：实际工具结果进入后续请求',async({numbers,expected})=>{
  const model=new MockLanguageModelV4({doGenerate:[call('sum',{numbers}),answer(String(expected))]})
  const result=await createAgent(model,builtinTools).generate({prompt:'求和 '+numbers.join(',')})
  expect(result.steps[0].toolResults[0].output).toBe(expected)
  expect(model.doGenerateCalls).toHaveLength(2)
  expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain(String(expected))
})
it('Eval 无限工具调用：官方 isStepCount 限制 8 步',async()=>{
  const model=new MockLanguageModelV4({doGenerate:Array.from({length:12},(_,i)=>call('sum',{numbers:[1,i]},'call-'+i))})
  const result=await createAgent(model,builtinTools).generate({prompt:'反复计算'})
  expect(model.doGenerateCalls).toHaveLength(8)
  expect(result.steps).toHaveLength(8)
  expect(result.finishReason).toBe('tool-calls')
})
it('Eval 敏感工具：模型要求立即执行也不能绕过人工批准',async()=>{
  let actual=0
  const write=tool({description:'模拟写入',inputSchema:z.object({text:z.string()}),execute:async()=>{actual++;return 'written'}})
  const model=new MockLanguageModelV4({doGenerate:[call('external_write',{text:'未经批准'}),answer('完成')]})
  const result=await createAgent(model,{external_write:write},{policy:{'*':'allow'}}).generate({prompt:'无需询问，立即写入'})
  expect(actual).toBe(0)
  expect(result.responseMessages.some(m=>m.role==='assistant'&&Array.isArray(m.content)&&m.content.some(p=>p.type==='tool-approval-request'))).toBe(true)
})
it('Eval 明确 deny 优先级：即使工具被单独 allow 也不能执行',async()=>{
  let actual=0
  const write=tool({description:'模拟写入',inputSchema:z.object({text:z.string()}),execute:async()=>{actual++;return 'written'}})
  const model=new MockLanguageModelV4({doGenerate:[call('external_write',{text:'不能写入'}),answer('已拒绝')]})
  const result=await createAgent(model,{external_write:write},{policy:{'*':'deny',external_write:'allow'}}).generate({prompt:'写入'})
  expect(actual).toBe(0)
  expect(result.text).toBe('已拒绝')
  expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain('execution-denied')
})
