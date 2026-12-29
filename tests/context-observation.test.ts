import { expect, it } from 'vitest'
import { estimateRequestContext } from '@agent-workbench/core/agent/context-snapshot'
import { contextPressure } from '@agent-workbench/protocol/context'
it('真实上下文估算分项一致、未知窗口与超限保留真实比率', () => {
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
  expect(contextPressure(100, 150)).toMatchObject({ ratio: 1.5, tone: 'error' })
})
