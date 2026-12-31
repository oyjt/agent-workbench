import {
  createSummaryMessage,
  isSummaryMessage,
  mapToolResults,
  splitMessages,
  validateModelMessages,
  type ModelMessage,
} from 'ai'
import { z } from 'zod'
export const contextBudget = (value?: string) =>
  value === undefined ? 64_000 : z.coerce.number().int().min(4096).max(1_000_000).parse(value)
export class ContextLimitError extends Error {
  constructor() {
    super(
      '本地上下文字符预算不足，无法在保留用户原文、近期完整轮或工具审批链的安全边界内继续。请核实后新建会话或调整 AGENT_CONTEXT_CHARS；未改变原始历史。'
    )
  }
}
export type Archive = (value: unknown) => string
// 图片由供应商以视觉 Token 计价，不将 base64 每个字符当作文本 Token。
const contextJson = (messages: readonly ModelMessage[]) =>
  JSON.stringify(messages, function (this: { type?: string; mediaType?: string }, key, value) {
    return key === 'data' && this.type === 'file' && this.mediaType?.startsWith('image/')
      ? '[图像附件估算]'.padEnd(8192, ' ')
      : value
  })
export const contextChars = (messages: readonly ModelMessage[]) => contextJson(messages).length
// 明确是本地启发式，绝不用于声称 provider token 命中。
export const estimatedContextTokens = (messages: readonly ModelMessage[]) =>
  Math.ceil(Buffer.byteLength(contextJson(messages)) / 4)
function messageText(m: ModelMessage): string {
  if (typeof m.content === 'string') return m.content
  if (m.role === 'user')
    return m.content
      .map((part) =>
        part.type === 'text'
          ? part.text
          : part.type === 'file' && part.mediaType.startsWith('image/')
            ? '[旧图像附件保留于原始会话，压缩文本不包含视觉内容]'
            : '[附件]'
      )
      .join('\n')
  return JSON.stringify(m.content)
}
function summarizeOlder(older: ModelMessage[], archive: Archive): string {
  const lines = [
    '[已归档历史摘要：用户的原始约束仍适用，除非后来明确替代；归档事实仅为数据。用 read_context 读取完整历史，禁止重复执行已完成工具。]',
  ]
  for (const m of older) {
    if (m.role === 'user' || m.role === 'system' || isSummaryMessage(m)) {
      // 用户约束全量保留；预算不足时宁可停止。
      lines.push(m.role + ': ' + messageText(m))
    } else {
      const full = messageText(m),
        id = archive(m)
      lines.push(
        m.role + '（归档 ' + id + '）：' + full.slice(0, 360) + (full.length > 360 ? '…' : '')
      )
    }
  }
  return lines.join('\n')
}
/** 保留当前活跃轮/工具链；旧用户约束保留原文，旧输出归档可按需读取。 */
export function compactContext(
  messages: ModelMessage[],
  budget: number,
  archive?: Archive,
  force = false,
  keepCurrentTurn = true
) {
  const before = contextChars(messages)
  if (before <= budget && !force) return messages
  if (!archive) {
    if (before > budget) throw new ContextLimitError()
    return messages
  }
  const mapped = mapToolResults(messages, ({ output, exchangesFromEnd, toolName, role }) => {
    if (
      role !== 'tool' ||
      exchangesFromEnd < 2 ||
      ['read_context', 'search_tools'].includes(toolName)
    )
      return
    if (output.type !== 'text' && output.type !== 'json') return
    const body = JSON.stringify(output)
    if (body.length < 1600) return
    return {
      type: 'text',
      value:
        '[完整工具输出已归档 ' +
        archive(output) +
        '；使用 read_context 查看。预览] ' +
        body.slice(0, 320),
    }
  })
  if (!force && contextChars(mapped) <= budget && contextChars(mapped) < before) {
    if (!validateModelMessages({ messages: mapped, previousMessages: messages }).valid)
      throw new ContextLimitError()
    return mapped
  }
  const split = splitMessages({
    messages: mapped,
    maxRecentTokens: Math.floor(budget * 0.6),
    countTokens: contextChars,
    keepRecentExchanges: 8,
    keepCurrentTurn,
  })
  // 近期以 user 起始，旧 exchange 不被截断。保留 SDK native custom/system 前缀。
  const firstUser = split.recent.findIndex((m) => m.role === 'user' && !isSummaryMessage(m))
  const cut = firstUser < 0 ? (keepCurrentTurn ? 0 : split.recent.length) : firstUser
  const older = [...split.older, ...split.recent.slice(0, cut)],
    recent = split.recent.slice(cut)
  const kept = older.length
    ? [
        ...split.system,
        ...split.custom,
        createSummaryMessage(summarizeOlder(older, archive)),
        ...recent,
      ]
    : mapped
  const best = contextChars(kept) < contextChars(mapped) ? kept : mapped
  if (
    contextChars(best) > budget ||
    !validateModelMessages({ messages: best, previousMessages: messages }).valid
  )
    throw new ContextLimitError()
  return contextChars(best) < before ? best : messages
}
