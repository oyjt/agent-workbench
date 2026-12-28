import type { ModelMessage } from 'ai'
import type { Entry } from '@agent-workbench/protocol/api'
import type { WebSource } from '@agent-workbench/protocol/search'
import { inspectUserMessage } from '../agent/attachments.ts'
import { stableHash } from '../agent/prompt.ts'

/** 与原 Run 真实历史边界绑定的只读来源元数据。 */
export type HistorySourceGroup = {
  afterUser: number
  afterMessage: number
  sources: WebSource[]
  citations: { textHash: string; urls: string[] }[]
}

// 历史只从 SQLite 读取；仅公开模型实际返回的文本推理，不下发签名或供应商元数据。
export function projectHistory(
  messages: readonly ModelMessage[],
  timings: ReadonlyMap<string, number> = new Map<string, number>(),
  offsets: { messageOffset?: number; reasoningOffset?: number } = {}
): { entries: Entry[]; reasoningOrdinal: number } {
  let reasoningOrdinal = offsets.reasoningOffset ?? 0
  const approvalCalls = new Map<string, string>()
  const entries: Entry[] = messages.flatMap((message, index) => {
    const messageIndex = index + (offsets.messageOffset ?? 0)
    if (message.role === 'user' && Array.isArray(message.content)) {
      const { text, attachments } = inspectUserMessage(message)
      return [{ role: 'user', text, attachments, messageIndex }]
    }
    if (typeof message.content === 'string')
      return message.role === 'user' || (message.role === 'assistant' && message.content.trim())
        ? [
            {
              role:
                message.role === 'user' &&
                (message.content.startsWith('[Workbench 当前运行上下文数据') ||
                  message.content.startsWith('[Workbench 续写]'))
                  ? 'context'
                  : message.role,
              text: message.content,
              messageIndex,
            },
          ]
        : []
    return message.content.flatMap((part): Entry[] => {
      if (part.type === 'text')
        return part.text.trim() ? [{ role: message.role, text: part.text, messageIndex }] : []
      if (part.type === 'reasoning' && part.text)
        return [
          {
            role: 'reasoning',
            text: part.text,
            messageIndex,
            durationMs: timings.get(reasoningOrdinal++ + ':' + stableHash(part.text)),
            reasoningState: 'done',
          },
        ]
      if (part.type === 'tool-call')
        return [
          {
            role: 'tool',
            text: '调用 ' + part.toolName,
            toolName: part.toolName,
            toolState: 'input-available',
            input:
              part.toolName === 'replace_text' || part.toolName === 'create_file'
                ? undefined
                : part.input,
            callId: part.toolCallId,
          },
        ]
      if (part.type === 'tool-result')
        return [
          {
            role: 'tool',
            text: '结果 ' + part.toolName,
            toolName: part.toolName,
            output: part.output,
            callId: part.toolCallId,
          },
        ]
      if (part.type === 'tool-approval-request') {
        approvalCalls.set(part.approvalId, part.toolCallId)
        return []
      }
      if (part.type === 'tool-approval-response') {
        const callId = approvalCalls.get(part.approvalId)
        return callId
          ? [
              {
                role: 'tool',
                text: '审批',
                callId,
                toolState: part.approved ? 'approval-responded' : 'output-denied',
              },
            ]
          : []
      }
      return []
    })
  })
  const merged: Entry[] = [],
    calls = new Map<string, Entry>()
  for (const entry of entries) {
    if (entry.role === 'user') calls.clear()
    if (entry.role === 'tool' && entry.callId && entry.text.startsWith('调用 ')) {
      calls.set(entry.callId, entry)
      merged.push(entry)
      continue
    }
    if (entry.role === 'tool' && entry.callId && entry.text === '审批') {
      const call = calls.get(entry.callId)
      if (call) {
        call.toolState = entry.toolState
        call.text =
          '工具 ' +
          call.toolName +
          ' · ' +
          (entry.toolState === 'output-denied' ? '已拒绝' : '审批已记录')
      }
      continue
    }
    if (entry.role === 'tool' && entry.callId && entry.text.startsWith('结果 ')) {
      const call = calls.get(entry.callId)
      if (call) {
        call.output = entry.output
        const result = entry.output as { type?: string } | null
        call.toolState = result?.type?.startsWith('error')
          ? 'output-error'
          : result?.type === 'execution-denied'
            ? 'output-denied'
            : 'output-available'
        call.text =
          '工具 ' +
          entry.text.slice(3) +
          ' · ' +
          (result?.type?.startsWith('error')
            ? '失败'
            : result?.type === 'execution-denied'
              ? '已拒绝'
              : '已完成')
        continue
      }
    }
    merged.push(entry)
  }
  return { entries: merged, reasoningOrdinal }
}

/** 完整原始历史的兼容入口；派生展示严禁保存原生文件写入输入。 */
export function visibleHistory(
  messages: readonly ModelMessage[],
  timings: ReadonlyMap<string, number> = new Map<string, number>()
): Entry[] {
  return projectHistory(messages, timings).entries
}

/** 实际用户消息是工具聚合的边界；上下文快照与续写不是新的用户轮次。 */
export function actualUser(message: ModelMessage) {
  return (
    message.role === 'user' &&
    !(
      typeof message.content === 'string' &&
      (message.content.startsWith('[Workbench 当前运行上下文数据') ||
        message.content.startsWith('[Workbench 续写]'))
    )
  )
}

/** 按 Run 的真实历史边界关联来源，不能把上轮检索套给下一轮答案。 */
export function associateSources(history: Entry[], groups: readonly HistorySourceGroup[]) {
  for (const group of groups.toReversed()) {
    let position = history.findIndex(
      (entry) => entry.messageIndex !== undefined && entry.messageIndex > group.afterMessage
    )
    if (position < 0) position = history.length
    const answers = history
      .slice(0, position)
      .filter(
        (entry) =>
          entry.role === 'assistant' &&
          entry.messageIndex !== undefined &&
          entry.messageIndex > group.afterUser
      )
    if (!answers.length) {
      history.splice(position, 0, { role: 'sources', text: '来源', sources: group.sources })
      continue
    }
    const urls = new Set(group.sources.map((source) => source.url))
    for (const entry of answers) {
      entry.sources = group.sources
      entry.showSources = entry === answers.at(-1)
      entry.citationUrls = [
        ...new Set(
          group.citations
            .filter((citation) => citation.textHash === stableHash(entry.text))
            .flatMap((citation) => citation.urls)
            .filter((url) => urls.has(url))
        ),
      ]
    }
  }
  return history
}

/** 旧审批账本不能随历史分支复制；真实写入内容只进入已经绑定审批的 FileChange。 */
export function redactHistoryInputs(entries: Entry[]) {
  for (const entry of entries)
    if (entry.toolName === 'replace_text' || entry.toolName === 'create_file')
      entry.input = undefined
  return entries
}

/** 在已读取的原始投影页上叠加动态审批/运行状态，保持持久化投影与实际状态分离。 */
export function applyHistoryState(
  entries: Entry[],
  state: {
    status: string
    approvals?: readonly { toolCallId: string; decision?: boolean }[]
  }
) {
  redactHistoryInputs(entries)
  for (const entry of entries) {
    if (entry.role !== 'tool' || entry.toolState !== 'input-available') continue
    const approval = state.approvals?.find((a) => a.toolCallId === entry.callId)
    entry.toolState = approval
      ? approval.decision === undefined
        ? 'approval-requested'
        : 'approval-responded'
      : state.status === 'running'
        ? 'input-available'
        : 'interrupted'
    const label = approval
      ? approval.decision === undefined
        ? '等待审批'
        : '审批已记录'
      : state.status === 'running'
        ? '执行中'
        : '结果待核实'
    entry.text = '工具 ' + entry.text.slice(3) + ' · ' + label
  }
  return entries
}

/** 与既有历史游标相同的会话、位置及内容身份；工具输出引用另外绑定实际输出。 */
export function historyToken(session: string, index: number, entry: Entry, output = false) {
  return (
    index +
    '.' +
    stableHash([
      session,
      index,
      entry.role,
      entry.messageIndex,
      entry.callId,
      entry.toolName,
      entry.callId ? undefined : entry.text,
      output ? entry.output : undefined,
    ])
  )
}

/** 多版本回答按相同真实用户问题及冻结附件内容分组。 */
export function questionIdentity(message: ModelMessage | undefined) {
  if (message?.role !== 'user' || !actualUser(message)) return undefined
  const { text, payloads } = inspectUserMessage(message)
  return stableHash([text, payloads])
}
