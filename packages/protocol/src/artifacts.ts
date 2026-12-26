import { z } from 'zod'
import type { DocumentMediaType } from './attachments.ts'

export const artifactMaxBytes = 32 * 1024
export const artifactMaxFiles = 32
export const artifactMaxVersions = 64

// 文件名是显示和下载元数据，绝不是服务端文件系统路径。
export const artifactNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(96)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} _.-]*\.(?:md|txt|json|csv|ts|py|yaml|yml|log|html|css|js|svg)$/u)
  .refine((name) => !name.includes('..') && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])\./i.test(name))

function validText(content: string) {
  for (const char of content) {
    const code = char.codePointAt(0)!
    if (
      (code < 32 && code !== 9 && code !== 10 && code !== 13) ||
      code === 127 ||
      (code >= 0xd800 && code <= 0xdfff)
    )
      return false
  }
  return new TextEncoder().encode(content).byteLength <= artifactMaxBytes
}

export const artifactContentSchema = z
  .string()
  .max(artifactMaxBytes)
  .refine(validText, '产物限 32 KiB UTF-8 文本，禁止控制字符')

export const artifactIdSchema = z.uuid()
export const artifactVersionSchema = z.int().positive().max(Number.MAX_SAFE_INTEGER)
export const artifactReferenceSchema = z
  .object({ id: artifactIdSchema, version: artifactVersionSchema })
  .strict()
export type ArtifactReference = z.infer<typeof artifactReferenceSchema>
export type ArtifactVersionInfo = {
  version: number
  size: number
  updated: number
  current: boolean
}
export type ArtifactVersionList = { currentVersion: number; versions: ArtifactVersionInfo[] }

export const artifactCreateSchema = z
  .object({ name: artifactNameSchema, content: artifactContentSchema })
  .strict()
export const artifactUpdateSchema = z
  .object({ expectedVersion: artifactVersionSchema, content: artifactContentSchema })
  .strict()

export type ArtifactMeta = {
  id: string
  name: string
  version: number
  size: number
  created: number
  updated: number
  /** 仅二进制产物含 MIME；正文接口绝不包含二进制字节。 */
  mediaType?: DocumentMediaType
}

export type Artifact = ArtifactMeta &
  ({ mediaType?: undefined; content: string } | { mediaType: DocumentMediaType; content?: never })

/** 文档只接受结构化文本与普通单元格，不接受脚本、路径、模板或二进制上传。 */
export const artifactMaxBinaryBytes = 2 * 1024 * 1024
export const artifactMaxDocumentInputBytes = 24 * 1024
export const binaryArtifactNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(96)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} _.-]*\.(?:pdf|docx|xlsx)$/u)
  .refine((name) => !name.includes('..') && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])\./i.test(name))

const documentText = z
  .string()
  .max(4096)
  .refine((value) => validText(value) && !/[\uFFFE\uFFFF]/u.test(value))
const documentTitle = documentText.refine(
  (value) => value.trim().length > 0 && value.length <= 200 && !/[\r\n\t]/.test(value)
)
const documentBody = z
  .array(documentText)
  .min(1)
  .max(100)
  .refine((values) => values.some((value) => value.trim()))
const cell = z.union([
  documentText.refine((value) => value.length <= 1024),
  z.number().finite(),
  z.boolean(),
  z.null(),
])
const textDocument = {
  name: binaryArtifactNameSchema,
  title: documentTitle,
  paragraphs: documentBody,
}
export const generateDocumentSchema = z
  .discriminatedUnion('format', [
    z.object({ format: z.literal('pdf'), ...textDocument }).strict(),
    z.object({ format: z.literal('docx'), ...textDocument }).strict(),
    z
      .object({
        format: z.literal('xlsx'),
        name: binaryArtifactNameSchema,
        sheet: documentTitle.refine(
          (value) =>
            value.length <= 31 &&
            !/[\\/:?*[\]]/.test(value) &&
            !value.startsWith("'") &&
            !value.endsWith("'")
        ),
        rows: z
          .array(z.array(cell).min(1).max(24))
          .min(1)
          .max(100)
          .refine((rows) =>
            rows.some((row) =>
              row.some((value) => value !== null && (typeof value !== 'string' || value.trim()))
            )
          ),
      })
      .strict(),
  ])
  .refine(
    (value) =>
      value.name.endsWith('.' + value.format) &&
      new TextEncoder().encode(JSON.stringify(value)).byteLength <= artifactMaxDocumentInputBytes,
    '文档格式、文件名或内容大小不符'
  )

export type GenerateDocument = z.infer<typeof generateDocumentSchema>
