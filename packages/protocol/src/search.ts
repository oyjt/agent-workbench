import { z } from 'zod'

export const searchModeSchema = z.enum(['auto', 'on', 'off'])
export type SearchMode = z.infer<typeof searchModeSchema>
const endpoint = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = new URL(value)
  return !url.username && !url.password && !url.hash && !url.search
}, '搜索服务 URL 不能包含凭据、查询参数或片段')
export const searchSettingsSchema = z
  .object({
    provider: z.enum(['none', 'native', 'tavily', 'searxng']),
    mode: searchModeSchema,
    endpoint: endpoint.optional(),
    apiKeyEnv: z
      .string()
      .regex(/^[A-Z_][A-Z0-9_]{0,99}$/)
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.provider === 'searxng' && !value.endpoint)
      ctx.addIssue({ code: 'custom', path: ['endpoint'], message: '必须设置 SearXNG 地址' })
    if (value.provider === 'tavily' && !value.apiKeyEnv)
      ctx.addIssue({
        code: 'custom',
        path: ['apiKeyEnv'],
        message: '必须指定 Tavily 密钥环境变量名',
      })
    if (value.provider !== 'searxng' && value.endpoint)
      ctx.addIssue({ code: 'custom', path: ['endpoint'], message: '仅 SearXNG 支持自定义地址' })
  })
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
