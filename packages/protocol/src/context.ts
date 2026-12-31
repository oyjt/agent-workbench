export type ContextChange = {
  beforeChars: number
  afterChars: number
  estimatedBeforeTokens: number
  estimatedAfterTokens: number
  trigger: 'manual' | 'auto' | 'step'
}

/** 单次 SDK 调用开始时的本地估算，不是供应商实际 Token。 */
export type RequestContextEstimate = {
  callId: string
  run: string
  attempt: number
  createdAt: number
  windowTokens: number | null
  estimatedInputTokens: number
  messageTokens: number
  instructionTokens: number
  toolDefinitionTokens: number
  messages: number
  projectedChars: number
  charBudget: number
  maxOutputTokens: number | null
  runTokenBudget: number
}
export function contextPressure(
  windowTokens: number | null | undefined,
  estimated: number | undefined
) {
  if (
    windowTokens == null ||
    windowTokens <= 0 ||
    estimated === undefined ||
    !Number.isFinite(estimated) ||
    estimated < 0
  )
    return null
  const ratio = estimated / windowTokens
  return {
    ratio,
    tone:
      ratio >= 0.9
        ? ('error' as const)
        : ratio >= 0.7
          ? ('warning' as const)
          : ('neutral' as const),
  }
}

/** 已提交历史的只读投影检查；不包含下一轮消息、系统指令或工具定义。 */
export type ContextProjection = {
  charBudget: number
  windowTokens: number | null
  committedMessages: number
  projectedChars: number
  estimatedMessageTokens: number
  compaction: 'candidate' | 'no-reduction' | 'over-budget' | 'blocked'
  candidateChars?: number
  blockedReason?: string
}

export const contextNoReduction =
  '暂无可进一步安全压缩的工具输出。现有压缩只归档符合条件的长工具输出，不压缩纯文本对话、用户约束或审批链。'
export const contextNextStep =
  '若仍超限，可核实后放弃未完成任务并使用新会话（仅带入必要约束），或明确调整服务端 AGENT_CONTEXT_CHARS（字符预算）/ 已核实的模型窗口后尝试恢复。'

export function contextProjectionDescription(projection: ContextProjection) {
  switch (projection.compaction) {
    case 'no-reduction':
      return contextNoReduction
    case 'blocked':
      return '当前不能手动压缩：' + projection.blockedReason
    case 'over-budget':
      return '存在工具归档候选，但投影仍超过本地字符预算或未通过消息结构校验；不会提交压缩。'
    case 'candidate':
      return (
        '存在可归档工具输出候选，候选投影 ' +
        projection.candidateChars?.toLocaleString() +
        ' 字符。确认时仍须通过归档容量、权限及历史一致性校验。'
      )
  }
}
