import { expect, it } from 'vitest'
import { estimateRequestContext } from '@agent-workbench/core/agent/context-snapshot'
import { contextPressure } from '@agent-workbench/protocol/context'
it('只对标准化消息、指令、工具定义分别估算一次，明确窗口未知', () => {
  const context = estimateRequestContext(
    {
      messages: [{ role: 'user', content: '你好' }],
      instructions: '约束',
      tools: [{ name: 'read' }],
    },
    { windowTokens: null, charBudget: 64000, maxOutputTokens: 32768, runTokenBudget: 200000 }
  )
  expect(context.estimatedInputTokens).toBe(
    context.messageTokens + context.instructionTokens + context.toolDefinitionTokens
  )
  expect(contextPressure(null, context.estimatedInputTokens)).toBeNull()
  expect(context.messages).toBe(1)
})
it('根据本地估算显示中性、提醒、警示、超限；保留真实比率', () => {
  expect(contextPressure(100, 69)?.tone).toBe('neutral')
  expect(contextPressure(100, 70)?.tone).toBe('warning')
  expect(contextPressure(100, 90)?.tone).toBe('error')
  expect(contextPressure(100, 150)?.ratio).toBe(1.5)
})
