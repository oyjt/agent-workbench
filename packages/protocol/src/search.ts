import { z } from 'zod'

export const searchModeSchema = z.enum(['auto', 'on', 'off'])
export type SearchMode = z.infer<typeof searchModeSchema>
// 原生模型搜索授权与逐轮默认模式；不再维护独立搜索服务地址或密钥。
export const searchSettingsSchema = z
  .object({
    provider: z.enum(['none', 'native']),
    mode: searchModeSchema,
  })
  .strict()
export type SearchSettings = z.infer<typeof searchSettingsSchema>
export const webSourceSchema = z
  .object({
    url: z
      .string()
      .max(4096)
      .refine((v) => {
        try {
          const url = new URL(v)
          return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
        } catch {
          return false
        }
      }),
    title: z.string().max(500),
    snippet: z.string().max(1200).optional(),
  })
  .strict()
export type WebSource = z.infer<typeof webSourceSchema>
export type ToolInfo = {
  name: string
  description: string
  permission: 'allow' | 'ask' | 'deny'
  deferred: boolean
}
