import { expect, it } from 'vitest'
import { simulateReadableStream, type ModelMessage } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { AgentRuntime, type RunEvent } from '../src/runtime/index.ts'
import { buildContext, ContextBudgetError, isInternalMessage } from '../src/runtime/context.ts'
import { type Plan, stepMessage } from '../src/runtime/planner.ts'
import { RunStore } from '../src/storage/store.ts'
import { createTools } from '../src/harness/tools.ts'

const usage = {
  inputTokens: { total: 4, noCache: 4, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 4, text: 4, reasoning: undefined },
}
const plan: Plan = { steps: [{ title: '分析', instruction: '分析目标' }, { title: '总结', instruction: '给出结果' }] }
const textStream = (text: string) => simulateReadableStream({ chunks: [
  { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' },
  { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
] as const })
function model(failAt = -1) {
  let n = 0
  return new MockLanguageModelV3({
    doGenerate: async () => ({ content: [{ type: 'text', text: JSON.stringify(plan) }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] }),
    doStream: async () => {
      const i = n++
      if (i === failAt) throw Error('interrupt')
      return { stream: textStream('步骤结果' + i) }
    },
  })
}

it('规划模式使用真实结构化输出 SDK，顺序执行并持久化计划进度', async () => {
  const m = model()
  const runtime = new AgentRuntime(m, createTools({}))
  try {
    const events: RunEvent[] = []
    await runtime.run('完成任务', e => events.push(e), { mode: 'plan-execute' })
    expect(m.doGenerateCalls).toHaveLength(1)
    expect(m.doGenerateCalls[0].tools).toBeUndefined()
    expect(m.doStreamCalls).toHaveLength(2)
    expect(JSON.stringify(m.doStreamCalls[0].prompt)).toContain('分析目标')
    expect(JSON.stringify(m.doStreamCalls[1].prompt)).toContain('给出结果')
    expect(events.filter(e => e.type === 'plan').map(e => e.index)).toEqual([0,1,2])
    expect(events.at(-1)?.type).toBe('done')
    expect(runtime.transcript).toEqual([{ role: 'user', text: '完成任务' }, { role: 'assistant', text: '步骤结果0' }, { role: 'assistant', text: '步骤结果1' }])
    expect(runtime.state.plan).toEqual({ steps: ['分析','总结'], index: 2, status: 'completed' })
  } finally { runtime.close() }
})

it('规划第二步失败后恢复，保留第一步，不重新规划或执行第一步', async () => {
  const m = model(1)
  const runtime = new AgentRuntime(m, createTools({}))
  try {
    await runtime.run('完成任务', () => {}, { mode: 'plan-execute' })
    expect(runtime.state.plan?.index).toBe(1)
    expect(runtime.state.status).toBe('paused')
    const events: RunEvent[] = []
    await runtime.resume(e => events.push(e))
    expect(m.doGenerateCalls).toHaveLength(1)
    expect(m.doStreamCalls).toHaveLength(3)
    expect(JSON.stringify(m.doStreamCalls[2].prompt)).toContain('给出结果')
    expect(events.at(-1)?.type).toBe('done')
    expect(runtime.state.plan?.index).toBe(2)
  } finally { runtime.close() }
})

it('普通 ReAct 与 Direct 不调用 Planner', async () => {
  for (const mode of ['react','direct'] as const) {
    const m = model()
    const runtime = new AgentRuntime(m, createTools({}))
    try {
      await runtime.run('简单问题', () => {}, { mode })
      expect(m.doGenerateCalls).toHaveLength(0)
      expect(m.doStreamCalls).toHaveLength(1)
      expect(runtime.state.status).toBe('idle')
      if (mode === 'direct') expect(m.doStreamCalls[0].tools).toBeUndefined()
    } finally { runtime.close() }
  }
})

it('上下文预算裁剪完整旧轮次，保留当前计划内部步骤与完整工具链', () => {
  const latest: ModelMessage[] = [
    { role: 'user', content: '最新复杂任务' }, stepMessage(plan, 0),
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'a', toolName: 'sum', input: { numbers: [1, 2] } }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'a', toolName: 'sum', output: { type: 'text', value: '3' } }] },
  ]
  const full: ModelMessage[] = [{ role: 'user', content: '旧'.repeat(5000) }, { role: 'assistant', content: '旧回答' }, ...latest]
  const value = buildContext(full, 1000)
  expect(value.omittedTurns).toBe(1)
  expect(value.messages.map(m => m.role)).toEqual(['user','user','assistant','tool'])
  expect(value.messages.some(isInternalMessage)).toBe(false)
  expect(full).toHaveLength(6)
  expect(() => buildContext(full, 10)).toThrow(ContextBudgetError)
})

it('超出当前轮次预算时停在检查点，不调用模型', async () => {
  const m = model()
  const runtime = new AgentRuntime(m, undefined, { store: new RunStore(), session: 'ctx', scope: 'ctx', contextBudget: 4096 })
  try {
    const events: RunEvent[] = []
    await runtime.run('长'.repeat(5000), e => events.push(e))
    expect(m.doStreamCalls).toHaveLength(0)
    expect(events.at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('上下文预算') })
    expect(runtime.state.status).toBe('paused')
  } finally { runtime.close() }
})
