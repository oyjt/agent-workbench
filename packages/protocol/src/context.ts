import { z } from 'zod'

export const contextSettingsSchema = z.object({ autoCompact: z.boolean() }).strict()
export type ContextSettings = z.infer<typeof contextSettingsSchema>

export type ContextChange = {
  beforeChars: number
  afterChars: number
  estimatedBeforeTokens: number
  estimatedAfterTokens: number
  trigger: 'manual' | 'auto' | 'step' | 'restore'
  coldTextArchived?: number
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
  coldTextCandidates?: number
  autoCompact?: boolean
  hasSnapshot?: boolean
  blockedReason?: string
}

export const contextNoReduction =
  '暂无可进一步安全压缩的工具输出或已完成的早期长助手回答。不压缩纯文本对话中的用户原文、最近完整轮、含签名/工具/证据的消息及审批链。'
export const contextNextStep =
  '若仍超限，可核实后放弃未完成任务并使用新会话（仅带入必要约束），或明确调整服务端 AGENT_CONTEXT_CHARS（字符预算）/ 已核实的模型窗口后尝试恢复；设置 → 上下文 可为后续新轮开启自动压缩，不改当前未完成任务。'

export function contextProjectionDescription(projection: ContextProjection) {
  switch (projection.compaction) {
    case 'no-reduction':
      return contextNoReduction
    case 'blocked':
      return '当前不能手动压缩：' + projection.blockedReason
    case 'over-budget':
      return '存在归档候选，但投影仍超过本地字符预算或未通过消息结构校验；不会提交压缩。'
    case 'candidate':
      return (
        '存在可归档工具输出或早期长助手回答候选，候选投影 ' +
        projection.candidateChars?.toLocaleString() +
        ' 字符，早期长助手回答候选 ' +
        (projection.coldTextCandidates ?? 0) +
        ' 条（原文省略，不是摘要）。确认时仍须通过归档容量、权限及历史一致性校验。'
      )
  }
}
