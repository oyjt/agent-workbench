import type { ModelMessage } from 'ai'
import { z } from 'zod'

export const defaultContextChars = 64_000
export function readContextBudget(value = process.env.AGENT_CONTEXT_CHARS): number {
  return value === undefined ? defaultContextChars : z.coerce.number().int().min(4096).max(1_000_000).parse(value)
}
export function isInternalMessage(message: ModelMessage): boolean {
  return message.role === 'user' && message.providerOptions?.workbench?.internal === true
}

function forModel(message: ModelMessage): ModelMessage {
  if (!isInternalMessage(message)) return message
  const { providerOptions: _, ...rest } = message
  return rest as ModelMessage
}
export class ContextBudgetError extends Error {
  constructor() { super('当前轮次超过上下文预算，请放弃或调高 AGENT_CONTEXT_CHARS 后恢复。') }
}

// 仅裁剪完整旧轮次，不拆分任何 assistant 工具调用及其 tool 返回。
// 字符数是近似预算而非供应商实际 Token 限制；原历史始终保留在 SQLite。
export function buildContext(messages: ModelMessage[], budget: number) {
  const groups: ModelMessage[][] = []
  let current: ModelMessage[] = []
  for (const message of messages) {
    if (message.role === 'user' && !isInternalMessage(message) && current.length) {
      groups.push(current); current = []
    }
    current.push(forModel(message))
  }
  if (current.length) groups.push(current)
  const size = (value: ModelMessage[]) => JSON.stringify(value).length
  let kept = groups.flat()
  let omittedTurns = 0
  while (size(kept) > budget && groups.length > 1) {
    groups.shift(); omittedTurns++
    kept = groups.flat()
  }
  const chars = size(kept)
  if (chars > budget) throw new ContextBudgetError()
  return { messages: kept, chars, omittedTurns, budget }
}
