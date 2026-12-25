import { z } from 'zod'

export const maxAttachments = 3
export const maxAttachmentBytes = 2 * 1024 * 1024
export const maxTotalAttachmentBytes = 3 * 1024 * 1024
export const maxTextAttachmentBytes = 32 * 1024
export const attachmentPayloadSchema = z.object({
  name: z.string().trim().min(1).max(120).regex(/^[^/\\\x00-\x1f]+$/),
  data: z.string().min(4).max(Math.ceil(maxAttachmentBytes / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).strict()
export type AttachmentPayload = z.infer<typeof attachmentPayloadSchema>
export type AttachmentView = { name: string; mediaType: string; size: number; image?: string; textPreview?: string }
