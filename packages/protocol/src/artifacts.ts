import { z } from 'zod'

export const artifactMaxBytes = 32 * 1024
export const artifactMaxFiles = 32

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
}

export type Artifact = ArtifactMeta & { content: string }
