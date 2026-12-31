import { z } from 'zod'
import type { McpReference, SkillReference } from './search.ts'
import type { ArtifactReference } from './artifacts.ts'

export const maxAttachments = 3
export const maxAttachmentBytes = 2 * 1024 * 1024
export const maxTotalAttachmentBytes = 3 * 1024 * 1024
export const maxTextAttachmentBytes = 32 * 1024
export const maxTotalTextAttachmentBytes = 40 * 1024
export const textAttachmentExtensions = [
  'txt',
  'md',
  'markdown',
  'json',
  'csv',
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'go',
  'rs',
  'java',
  'css',
  'html',
  'xml',
  'yaml',
  'yml',
  'toml',
  'sql',
  'sh',
  'ps1',
  'log',
] as const
export const documentMediaTypes = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const
export type DocumentMediaType = (typeof documentMediaTypes)[keyof typeof documentMediaTypes]
export const documentAttachmentExtensions = ['pdf', 'docx', 'xlsx'] as const
export const documentMediaTypeForName = (name: string): DocumentMediaType | undefined => {
  const extension = documentAttachmentExtensions.find((ext) =>
    name.toLowerCase().endsWith('.' + ext)
  )
  return extension ? documentMediaTypes[extension] : undefined
}
export const imageAttachmentTypes = ['image/png', 'image/jpeg', 'image/webp'] as const
export const imageAttachmentExtensions = ['png', 'jpg', 'jpeg', 'webp'] as const
export const isTextAttachmentName = (name: string) =>
  textAttachmentExtensions.some((ext) => name.toLowerCase().endsWith('.' + ext))
export const isSensitiveAttachmentName = (name: string) =>
  /(?:^\.|credential|secret|password|private[-_]?key|api[-_]?key)/i.test(name)

export const attachmentPayloadSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine(
        (name) =>
          !name.includes('/') &&
          !name.includes('\\') &&
          ![...name].some((char) => char.charCodeAt(0) < 32),
        '附件名称无效'
      ),
    data: z
      .string()
      .min(4)
      .max(Math.ceil(maxAttachmentBytes / 3) * 4)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  })
  .strict()
export type AttachmentPayload = z.infer<typeof attachmentPayloadSchema>
export type AttachmentView = {
  name: string
  mediaType: string
  size: number
  image?: string
  textPreview?: string
  extracted?: boolean
  workspaceReference?: WorkspaceReference
  artifactReference?: ArtifactReference
  skillReference?: SkillReference
  mcpReference?: Omit<McpReference, 'arguments'>
}

/** 客户端只提交相对路径及用户已看到的版本；正文必须由服务端重新读取。 */
export const workspaceReferenceSchema = z
  .object({
    path: z.string().min(1).max(512),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()
export type WorkspaceReference = z.infer<typeof workspaceReferenceSchema>
export type WorkspaceFilePreview = WorkspaceReference & { text: string; size: number }
export type WorkspaceDirectory = {
  entries: { path: string; type: 'directory' | 'file' }[]
  truncated: boolean
}

export type WorkspaceFileSuggestions = { paths: string[]; truncated: boolean }
