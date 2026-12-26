import type { ModelMessage, LanguageModelCallStartEvent } from 'ai'
import type { AppStore, ChatRun } from '../storage/index.ts'
import { compactContext, contextChars, estimatedContextTokens } from './context.ts'
import { stableHash } from './prompt.ts'
import type { ContextChange, RequestContextEstimate } from '@agent-workbench/protocol/context'
export type { ContextChange } from '@agent-workbench/protocol/context'
export function contextChange(
  before: ModelMessage[],
  after: ModelMessage[],
  trigger: ContextChange['trigger']
): ContextChange {
  return {
    beforeChars: contextChars(before),
    afterChars: contextChars(after),
    estimatedBeforeTokens: estimatedContextTokens(before),
    estimatedAfterTokens: estimatedContextTokens(after),
    trigger,
  }
}
export function restoreContext(
  store: AppStore,
  session: string,
  raw: ModelMessage[]
): ModelMessage[] {
  const snapshot = store.contextSnapshot(session)
  if (
    !snapshot ||
    snapshot.sourceCount > raw.length ||
    stableHash(raw.slice(0, snapshot.sourceCount)) !== snapshot.sourceHash
  )
    return raw
  return [...snapshot.messages, ...raw.slice(snapshot.sourceCount)]
}
/** 只冻结完整、已提交的 history 前缀，不覆盖权威原始历史。 */
export function compactSession(
  store: AppStore,
  session: string,
  budget: number,
  trigger: 'manual' | 'auto'
) {
  if (trigger === 'manual' && store.activeRow(session)) throw Error('请先完成/放弃当前任务')
  const raw = store.history(session),
    before = restoreContext(store, session, raw)
  if (!before.length) return null
  const after = compactContext(
    before,
    Math.max(1024, budget),
    (value) => store.archiveContext(session, value),
    true,
    false
  )
  if (contextChars(after) >= contextChars(before)) return null
  const change = contextChange(before, after, trigger)
  store.saveContextSnapshot(session, raw, after, change)
  return change
}
export function prepareContext(store: AppStore, run: ChatRun, budget: number, force = false) {
  let projected = restoreContext(store, run.session, run.messages)
  const history = store.history(run.session)
  if ((contextChars(projected) > budget * 0.85 || force) && history.length) {
    try {
      compactSession(store, run.session, Math.floor(budget * 0.75), 'auto')
    } catch {
      /* 当前轮超过预算时下一步安全校验 */
    }
    projected = restoreContext(store, run.session, run.messages)
  }
  return projected
}

/** SDK 已标准化的最终发送输入：消息（含附件和工具结果）只估算一次，指令和工具定义另计。 */
export function estimateRequestContext(
  event: Pick<LanguageModelCallStartEvent, 'messages' | 'instructions' | 'tools'>,
  limits: {
    windowTokens: number | null
    charBudget: number
    maxOutputTokens: number | null
    runTokenBudget: number
  }
): Omit<RequestContextEstimate, 'callId' | 'run' | 'attempt' | 'createdAt'> {
  const estimate = (value: unknown) =>
    value === undefined || value === null
      ? 0
      : Math.ceil(Buffer.byteLength(JSON.stringify(value)) / 4)
  const messageTokens = estimatedContextTokens(event.messages),
    instructionTokens = estimate(event.instructions),
    toolDefinitionTokens = event.tools?.length ? estimate(event.tools) : 0
  return {
    ...limits,
    estimatedInputTokens: messageTokens + instructionTokens + toolDefinitionTokens,
    messageTokens,
    instructionTokens,
    toolDefinitionTokens,
    messages: event.messages.length,
    projectedChars: contextChars(event.messages),
  }
}
