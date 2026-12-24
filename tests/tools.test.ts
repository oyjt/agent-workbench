import { expect, it } from 'vitest'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { AgentRuntime, type RunEvent } from '../src/runtime/index.ts'
import { createTools, ToolRegistry } from '../src/harness/tools.ts'
import { ApprovalBroker } from '../src/harness/approval.ts'
import { z } from 'zod'
const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 3, text: 3, reasoning: undefined },
}
function mockToolLoop() {
  let round = 0
  return new MockLanguageModelV3({
    doStream: async () => {
      const first = round++ === 0
      return { stream: first ? simulateReadableStream({ chunks: [
        { type: 'tool-call', toolCallId: 'sum-1', toolName: 'sum', input: '{"numbers":[27,34]}' },
        { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
      ] }) : simulateReadableStream({ chunks: [
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: '计算已完成' },
        { type: 'text-end', id: 't' },
        { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
      ] }) }
    },
  })
}

it('工具调用通过真实 SDK 流并将实际结果传回模型', async () => {
  const model = mockToolLoop()
  const runtime = new AgentRuntime(model, createTools({}))
  const events: RunEvent[] = []
  await runtime.run('计算 27+34', e => events.push(e))
  expect(events.at(-1)?.type).toBe('done')
  expect(events).toContainEqual({ type: 'tool-end', id: 'sum-1', tool: 'sum', ok: true })
  expect(model.doStreamCalls).toHaveLength(2)
  expect(JSON.stringify(model.doStreamCalls[1].prompt)).toContain('"value":"61"')
  expect(runtime.messages).toHaveLength(4)
})

it('拒绝审批不执行函数，允许时才执行，deny 优先', async () => {
  let count = 0
  const registry = new ToolRegistry({ '*': 'allow', blocked: 'deny' })
  for (const name of ['change', 'blocked']) registry.register(name, { description: '变更', schema: z.object({}).strict(), permission: 'ask', execute: () => ++count })
  const signal = new AbortController().signal
  expect(registry.permission('blocked')).toBe('deny')
  expect(Object.keys(registry.definitions())).toEqual(['change'])
  const call = { id: 'call', tool: 'change', input: {} }
  expect((await registry.execute(call, undefined, signal)).ok).toBe(false)
  expect((await registry.execute(call, async () => false, signal)).ok).toBe(false)
  expect(count).toBe(0)
  expect((await registry.execute(call, async () => true, signal)).ok).toBe(true)
  expect(count).toBe(1)
})

it('模型不能绕过严格参数校验', async () => {
  const result = await createTools({}).execute({ id: 'a', tool: 'sum', input: { numbers: ['1', 2] } }, undefined, new AbortController().signal)
  expect(result.ok).toBe(false)
})

it('审批令牌单次有效，取消后失效', async () => {
  const broker = new ApprovalBroker()
  let id = ''
  const controller = new AbortController()
  const approve = broker.request(r => { id = r.id })
  const first = approve({ id: 'model-id', tool: 'sum', input: {} }, controller.signal)
  expect(id).not.toBe('model-id')
  expect(broker.respond(id, true)).toBe(true)
  expect(await first).toBe(true)
  expect(broker.respond(id, true)).toBe(false)
  const second = approve({ id: 'model-id', tool: 'sum', input: {} }, controller.signal)
  controller.abort()
  expect(await second).toBe(false)
  expect(broker.respond(id, true)).toBe(false)
})

it('运行模式 direct 不暴露工具', async () => {
  const model = mockToolLoop()
  const runtime = new AgentRuntime(model, createTools({}))
  await runtime.run('直接回答', () => {}, { mode: 'direct' })
  expect(model.doStreamCalls[0].tools).toBeUndefined()
})
