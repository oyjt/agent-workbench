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
