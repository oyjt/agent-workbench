import { it, expect } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { createModel } from '../src/providers/index.ts'
import { AgentRuntime, type RunEvent } from '../src/runtime/index.ts'
import { RunStore } from '../src/storage/store.ts'
import { createTools } from '../src/harness/tools.ts'
import { createApp } from '../src/web/app.ts'
import type { Workflow } from '../src/runtime/workflow.ts'

it('实际 OpenAI 兼容 HTTP 流：Web 工作流、审批、工具结果注入和会话持久状态', async () => {
  const requests: unknown[] = []
  const server = createServer(async (req, res) => {
    const parts: Buffer[] = []
    for await (const chunk of req) parts.push(Buffer.from(chunk))
    requests.push(JSON.parse(Buffer.concat(parts).toString()))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const [delta, reason] of [[{ role: 'assistant' }, null], [{ content: '报告：61' }, null], [{}, 'stop']] as const) {
      res.write('data: '+JSON.stringify({ id:'mock', object:'chat.completion.chunk', created:1, model:'mock', choices:[{index:0,delta,finish_reason:reason}] })+'\n\n')
    }
    res.end('data: [DONE]\n\n')
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  const workflow: Workflow = { id:'report',title:'报告',steps:[
    {id:'calculate',title:'计算',kind:'tool',tool:'sum',input:{numbers:[27,34]}},
    {id:'report',title:'总结',kind:'model',prompt:'结果 {{steps.calculate}}'},
  ] }
  const runtime = new AgentRuntime(createModel({ provider:'compatible',model:'mock',baseURL:`http://127.0.0.1:${port}/v1`,apiKey:'fake' }),createTools({sum:'ask'}),{store:new RunStore(),session:'s',scope:'scope',workflows:[workflow]})
  try {
    const app = createApp(runtime,3000)
    const headers = { host:'127.0.0.1:3000', origin:'http://127.0.0.1:3000', 'Content-Type':'application/json' }
    const response = await app.request('/api/chat',{method:'POST',headers,body:JSON.stringify({input:'计算并报告',mode:'workflow',workflowId:'report'})})
    expect(response.status).toBe(200)
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    const events: RunEvent[] = []
    let rest=''
    while (true) {
      const { done,value }=await reader.read()
      if (done) break
      rest += value
      const lines = rest.split('\n')
      rest = lines.pop() ?? ''
      for (const line of lines) {
        if (!line) continue
        const event = JSON.parse(line) as RunEvent
        events.push(event)
        if (event.type === 'approval') {
          const body = JSON.stringify({id:event.request.id,allow:true})
          expect((await app.request('/api/approval',{method:'POST',headers:{...headers,origin:'https://evil.example'},body})).status).toBe(403)
          expect((await app.request('/api/approval',{method:'POST',headers,body})).status).toBe(200)
          expect((await app.request('/api/approval',{method:'POST',headers,body})).status).toBe(409)
        }
      }
    }
    expect(events.at(-1)?.type).toBe('done')
    expect(requests).toHaveLength(1)
    expect(JSON.stringify(requests[0])).toContain('结果 61')
    const state = await (await app.request('/api/state',{headers})).json() as { status:string; plan:{index:number}; messages:{text:string}[] }
    expect(state.status).toBe('idle')
    expect(state.plan.index).toBe(2)
    expect(state.messages.at(-1)?.text).toBe('报告：61')
  } finally {
    runtime.close()
    server.closeAllConnections()
    await new Promise<void>(resolve=>server.close(()=>resolve()))
  }
}, 20_000)
