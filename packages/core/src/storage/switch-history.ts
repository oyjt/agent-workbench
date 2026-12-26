import type { ModelMessage } from 'ai'
import { imageAttachmentTypes } from '@agent-workbench/protocol/attachments'

/** 每个历史工具调用必须已结束；Provider 专属字段、原生工具和非便携媒体不跨模型运输。 */
export function assertPortableHistory(
  messages: ModelMessage[],
  target: {
    sameService: boolean
    supportsImages: boolean
  }
) {
  const pending = new Map<string, string>(),
    seen = new Set<string>()
  const approvals = new Map<string, { call: string; decided: boolean }>()
  const approvalByCall = new Set<string>()
  const imageTypes = new Set<string>(imageAttachmentTypes)
  const opaque = (value: unknown) =>
    value != null && (typeof value !== 'object' || Object.keys(value).length > 0)
  function boundary() {
    if (pending.size || [...approvals.values()].some((a) => !a.decided))
      throw Error('历史工具调用或审批未闭合，不能安全切换模型')
  }
  for (const message of messages) {
    if (opaque(message.providerOptions)) throw Error('历史包含供应商专属消息参数，不能安全切换模型')
    if (message.role === 'user' || message.role === 'system' || typeof message.content === 'string')
      boundary()
    if (!Array.isArray(message.content)) continue
    for (const part of message.content) {
      if ('providerOptions' in part && opaque(part.providerOptions))
        throw Error('历史包含供应商专属内容，不能安全切换模型')
      if (part.type === 'text') continue
      if (part.type === 'file' || part.type === 'image') {
        if (
          message.role !== 'user' ||
          (part.type === 'file' && !imageTypes.has(part.mediaType)) ||
          !target.supportsImages
        )
          throw Error('目标模型不支持历史附件，禁止切换')
        // 只接受应用当前已验证的内联图片，不跨模型读取 URL 或远端引用。
        const data = part.type === 'file' ? part.data : part.image
        if (typeof data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
          throw Error('历史图片引用不具备可验证的便携格式')
        continue
      }
      if (part.type === 'reasoning' || part.type === 'reasoning-file' || part.type === 'custom')
        throw Error('历史含模型专属推理、签名或自定义内容，不能安全转换')
      if (!target.sameService) throw Error('历史含工具交互，暂不在不同模型服务之间转换')
      if ('providerExecuted' in part && part.providerExecuted)
        throw Error('历史含供应商原生工具，不支持切换')
      if (part.type === 'tool-call') {
        if (seen.has(part.toolCallId)) throw Error('历史工具调用 ID 重复')
        seen.add(part.toolCallId)
        pending.set(part.toolCallId, part.toolName)
      } else if (part.type === 'tool-result') {
        if (pending.get(part.toolCallId) !== part.toolName) throw Error('历史工具结果无法配对')
        if (part.output.type === 'content' || opaque(part.output.providerOptions))
          throw Error('历史工具结果含非便携内容')
        const approval = [...approvals.values()].find((a) => a.call === part.toolCallId)
        if (approval && !approval.decided) throw Error('历史工具审批未闭合')
        pending.delete(part.toolCallId)
      } else if (part.type === 'tool-approval-request') {
        if (
          part.signature ||
          approvals.has(part.approvalId) ||
          approvalByCall.has(part.toolCallId) ||
          !pending.has(part.toolCallId)
        )
          throw Error('历史工具审批不可安全转换')
        approvals.set(part.approvalId, { call: part.toolCallId, decided: false })
        approvalByCall.add(part.toolCallId)
      } else if (part.type === 'tool-approval-response') {
        const approval = approvals.get(part.approvalId)
        if (!approval || approval.decided || !pending.has(approval.call))
          throw Error('历史工具审批响应无法配对')
        approval.decided = true
      } else {
        throw Error('历史含未知消息类型，不能安全切换')
      }
    }
  }
  boundary()
}
