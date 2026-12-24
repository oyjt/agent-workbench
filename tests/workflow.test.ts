import { expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MockLanguageModelV3 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { AgentRuntime, type RunEvent } from '../src/runtime/index.ts'
import { workflowSchema, renderWorkflowText, type Workflow } from '../src/runtime/workflow.ts'
import { RunStore } from '../src/storage/store.ts'
import { createTools } from '../src/harness/tools.ts'

const workflow: Workflow = { id: 'report', title: '报告', steps: [
  { kind: 'tool', id: 'sum', title: '计算', tool: 'sum', input: { numbers: [27, 34] } },
  { kind: 'model', id: 'report', title: '报告', prompt: '用户：{{input}}；结果：{{steps.sum}}' },
] }

function model(fail = false) {
  return new MockLanguageModelV3({
    doStream: async () => {
      if (fail) throw Error('temporary')
      return { stream: simulateReadableStream({ chunks: [
        { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: '报告：61' }, { type: 'text-end', id: 't' },
        { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: {
          inputTokens: { total: 2, noCache: 2, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 2, text: 2, reasoning: undefined },
        } },
      ] }) }
    },
  })
}

it('确定性工作流执行实际工具并将输出传给模型，不调用 Planner 或暴露任意工具', async () => {
  const m = model()
  const runtime = new AgentRuntime(m, createTools({}), { store: new RunStore(), session: 'w', scope: 'w', workflows: [workflow] })
  try {
    const events: RunEvent[] = []
    await runtime.run('分析结果', e => events.push(e), { mode: 'workflow', workflowId: 'report' })
    expect(m.doGenerateCalls).toHaveLength(0)
    expect(m.doStreamCalls).toHaveLength(1)
    expect(m.doStreamCalls[0].tools).toBeUndefined()
    expect(JSON.stringify(m.doStreamCalls[0].prompt)).toContain('结果：61')
    expect(events.at(-1)?.type).toBe('done')
    expect(runtime.state.plan).toEqual({ steps: ['计算','报告'], index: 2, status: 'completed' })
    expect(runtime.transcript.at(-1)?.text).toBe('报告：61')
  } finally { runtime.close() }
})

it('工具单步工作流不调用模型', async () => {
  const m = model()
  const simple = { ...workflow, steps: workflow.steps.slice(0, 1) }
  const runtime = new AgentRuntime(m, createTools({}), { store: new RunStore(), session: 'w', scope: 'w', workflows: [simple] })
  try {
    await runtime.run('计算', () => {}, { mode: 'workflow', workflowId: 'report' })
    expect(m.doStreamCalls).toHaveLength(0)
    expect(runtime.transcript.at(-1)?.text).toBe('61')
  } finally { runtime.close() }
})

it('工具拒绝后中止后续步骤，恢复不重复审批或执行', async () => {
  const m = model()
  const runtime = new AgentRuntime(m, createTools({ sum: 'ask' }), { store: new RunStore(), session: 'w', scope: 'w', workflows: [workflow] })
  try {
    let count = 0
    const events: RunEvent[] = []
    await runtime.run('分析结果', e => events.push(e), { mode: 'workflow', workflowId: 'report', approve: async () => { count++; return false } })
    expect(runtime.state.status).toBe('paused')
    expect(events.at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('未成功') })
    await runtime.resume(() => {}, { approve: async () => { count++; return true } })
    expect(count).toBe(1)
    expect(m.doStreamCalls).toHaveLength(0)
    expect(runtime.state.plan?.index).toBe(0)
  } finally { runtime.close() }
})

it('模型步骤失败后关闭并重开 SQLite，从已完成步骤的输出恢复，不受配置变化影响', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-workflow-'))
  const path = join(dir, 'run.sqlite')
  const runtime = new AgentRuntime(model(true), createTools({ sum: 'ask' }), { store: new RunStore(path), session: 'w', scope: 'w', workflows: [workflow] })
  let count = 0
  try {
    await runtime.run('分析结果', () => {}, { mode: 'workflow', workflowId: 'report', approve: async () => { count++; return true } })
    expect(runtime.state.plan?.index).toBe(1)
    runtime.close()
    const m = model()
    const next = new AgentRuntime(m, createTools({ sum: 'deny' }), { store: new RunStore(path), session: 'w', scope: 'w', workflows: [] })
    try {
      await next.resume(() => {}, { approve: async () => { count++; return true } })
      expect(count).toBe(1)
      expect(JSON.stringify(m.doStreamCalls[0].prompt)).toContain('结果：61')
      expect(next.state.status).toBe('idle')
      expect(next.store.db.prepare('SELECT count(*) AS n FROM tool_calls').get()?.n).toBe(1)
    } finally { next.close() }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it('拒绝前向引用及重复步骤，变量替换不递归执行用户文字', () => {
  expect(workflowSchema.safeParse({ ...workflow, steps: [...workflow.steps].reverse() }).success).toBe(false)
  expect(workflowSchema.safeParse({ ...workflow, steps: [workflow.steps[0], workflow.steps[0]] }).success).toBe(false)
  expect(renderWorkflowText('{{input}}', { definition: workflow, input: '{{steps.sum}}', outputs: { sum: '61' } })).toBe('{{steps.sum}}')
})

it('未注册工作流不能启动，也不能由请求覆盖配置', async () => {
  const runtime = new AgentRuntime(model(), createTools({}))
  try {
    await expect(runtime.run('目标', () => {}, { mode: 'workflow', workflowId: 'missing' })).rejects.toThrow('未选择')
    expect(runtime.state.status).toBe('idle')
  } finally { runtime.close() }
})
