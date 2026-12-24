import { expect, it } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { generateText, streamText, Output, ToolLoopAgent, tool, isStepCount, splitMessages, validateModelMessages, simulateReadableStream, type ModelMessage } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { createOpenAI } from '@ai-sdk/openai'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { DefaultChatTransport, readUIMessageStream } from 'ai/ui'
import { z } from 'zod'
const usage={inputTokens:{total:3,noCache:3,cacheRead:undefined,cacheWrite:undefined},outputTokens:{total:2,text:2,reasoning:undefined}}
const stop={unified:'stop' as const,raw:'stop'}
const calls={unified:'tool-calls' as const,raw:'tool_calls'}
function response(text:string){return {content:[{type:'text' as const,text}],finishReason:stop,usage,warnings:[]}}
function answer(text='你好'){return new MockLanguageModelV4({doGenerate:async()=>response(text),doStream:async()=>({stream:simulateReadableStream({chunks:[
  {type:'text-start',id:'t'}, {type:'text-delta',id:'t',delta:text},{type:'text-end',id:'t'}, {type:'finish',finishReason:stop,usage},
]})})})}
it('实际本地 HTTP：OpenAI Chat、Anthropic Messages、兼容 Base URL 与流式输出，不经 Gateway',async()=>{
  const requests:{path:string;key:string|undefined}[]=[]
  const server=createServer(async(req,res)=>{
    const chunks:Buffer[]=[];for await(const c of req)chunks.push(Buffer.from(c))
    const body=JSON.parse(Buffer.concat(chunks).toString())
    requests.push({path:req.url!,key:req.headers.authorization??String(req.headers['x-api-key'])})
    if(req.url?.endsWith('/messages')){
      res.setHeader('Content-Type','application/json')
      res.end(JSON.stringify({id:'msg_test',type:'message',role:'assistant',model:'mock',content:[{type:'text',text:'Anthropic OK'}],stop_reason:'end_turn',stop_sequence:null,usage:{input_tokens:1,output_tokens:1}}))
    }else if(body.stream){
      res.setHeader('Content-Type','text/event-stream')
      for(const [delta,finish] of [[{role:'assistant'},null],[{content:'流式 OK'},null],[{},'stop']]){
        res.write('data: '+JSON.stringify({id:'mock',object:'chat.completion.chunk',created:1,model:'mock',choices:[{index:0,delta,finish_reason:finish}]})+'\n\n')
      }
      res.end('data: [DONE]\n\n')
    }else{
      res.setHeader('Content-Type','application/json')
      res.end(JSON.stringify({id:'mock',object:'chat.completion',created:1,model:'mock',choices:[{index:0,message:{role:'assistant',content:'OpenAI OK'},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}))
    }
  }).listen(0,'127.0.0.1');await once(server,'listening')
  const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  try{
    expect((await generateText({model:createOpenAI({baseURL:url,apiKey:'dummy'}).chat('mock'),prompt:'hi',maxRetries:0})).text).toBe('OpenAI OK')
    expect((await generateText({model:createAnthropic({baseURL:url,apiKey:'dummy'})('mock'),prompt:'hi',maxRetries:0})).text).toBe('Anthropic OK')
    const model=createOpenAICompatible({name:'local',baseURL:url,apiKey:'dummy'})('mock')
    expect(await streamText({model,prompt:'hi',maxRetries:0}).text).toBe('流式 OK')
    expect(requests.map(r=>r.path)).toEqual(['/v1/chat/completions','/v1/messages','/v1/chat/completions'])
    expect(requests.every(r=>r.key?.includes('dummy'))).toBe(true)
  }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()))}
})
it('Output.object 真实 schema 校验，ToolLoopAgent 自动执行工具并限制步数',async()=>{
  const structured=await generateText({model:answer('{"steps":["核验","总结"]}'),prompt:'计划',output:Output.object({schema:z.object({steps:z.array(z.string()).min(1)})})})
  expect(structured.output.steps).toEqual(['核验','总结'])
  const model=new MockLanguageModelV4({doGenerate:[{content:[{type:'tool-call',toolCallId:'c1',toolName:'sum',input:'{"a":27,"b":34}'}],finishReason:calls,usage,warnings:[]},response('61')]})
  const agent=new ToolLoopAgent({model,tools:{sum:tool({inputSchema:z.object({a:z.number(),b:z.number()}),execute:async({a,b})=>a+b})},stopWhen:isStepCount(2)})
  const result=await agent.generate({prompt:'27+34'})
  expect(result.text).toBe('61');expect(result.steps).toHaveLength(2)
  expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain('61')
})
it('SDK 审批暂停、拒绝和批准；重复提交相同批准记录会再次执行（需应用防重放）',async()=>{
  let effects=0
  const model=new MockLanguageModelV4({doGenerate:[{content:[{type:'tool-call',toolCallId:'effect-1',toolName:'change',input:'{}'}],finishReason:calls,usage,warnings:[]},response('denied'),response('approved'),response('replay')]})
  const agent=new ToolLoopAgent({model,tools:{change:tool({inputSchema:z.object({}),execute:async()=>({count:++effects})})},toolApproval:{change:'user-approval'},stopWhen:isStepCount(2)})
  const start:ModelMessage[]=[{role:'user',content:'execute'}]
  const first=await agent.generate({messages:start})
  expect(effects).toBe(0)
  const request=first.content.find(p=>p.type==='tool-approval-request')
  if(!request)throw Error('missing approval request')
  const messages=(approved:boolean):ModelMessage[]=>[...start,...first.responseMessages,{role:'tool',content:[{type:'tool-approval-response',approvalId:request.approvalId,approved}]}]
  await agent.generate({messages:messages(false)});expect(effects).toBe(0)
  await agent.generate({messages:messages(true)});expect(effects).toBe(1)
  await agent.generate({messages:messages(true)});expect(effects).toBe(2)
})
it('官方 compaction 保留当前轮次工具链且经过 validateModelMessages',()=>{
  const messages:ModelMessage[]=[
    {role:'user',content:'旧问题'},{role:'assistant',content:'旧回答'},
    {role:'user',content:'计算'},{role:'assistant',content:[{type:'tool-call',toolCallId:'c',toolName:'sum',input:{a:1,b:2}}]},
    {role:'tool',content:[{type:'tool-result',toolCallId:'c',toolName:'sum',output:{type:'text',value:'3'}}]},
  ]
  const {recent,older}=splitMessages({messages,keepRecentExchanges:1,keepCurrentTurn:true})
  expect(older.length).toBeGreaterThan(0)
  expect(recent.map(m=>m.role)).toEqual(['user','assistant','tool'])
  expect(validateModelMessages({messages:recent}).valid).toBe(true)
})
it('原生 JS 可使用 ai/ui 的 DefaultChatTransport 与 readUIMessageStream，不需要 React',async()=>{
  const transport=new DefaultChatTransport({api:'http://localhost/api/chat',fetch:async()=>streamText({model:answer('纯 JS'),prompt:'hi'}).toUIMessageStreamResponse()})
  const stream=await transport.sendMessages({chatId:'audit',messages:[{id:'user',role:'user',parts:[{type:'text',text:'hi'}]}],trigger:'submit-message',messageId:undefined,abortSignal:undefined})
  let final=''
  for await(const message of readUIMessageStream({stream})){
    final=message.parts.filter(p=>p.type==='text').map(p=>p.text).join('')
  }
  expect(final).toBe('纯 JS')
})
