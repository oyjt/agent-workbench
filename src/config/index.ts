import { z } from 'zod'

const baseURL = z.url({ protocol: /^https?$/ }).refine(value => {
  try {
    const url = new URL(value)
    return !url.username && !url.password && !url.search && !url.hash
  } catch { return false }
}, 'Base URL 不应包含凭据、查询参数或片段')

export const configSchema = z.object({
  provider: z.enum(['openai', 'anthropic', 'compatible']),
  model: z.string().trim().min(1).max(200),
  apiKey: z.string().min(1).optional(),
  baseURL: baseURL.optional(),
}).superRefine((config, ctx) => {
  if (config.provider === 'compatible' && !config.baseURL) {
    ctx.addIssue({ code: 'custom', path: ['baseURL'], message: '兼容接口必须设置 AGENT_BASE_URL' })
  }
})
export type Config = z.infer<typeof configSchema>

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = configSchema.safeParse({
    provider: env.AGENT_PROVIDER || 'openai',
    model: env.AGENT_MODEL,
    apiKey: env.AGENT_API_KEY || undefined,
    baseURL: env.AGENT_BASE_URL || undefined,
  })
  // 只展示配置字段名和校验提示，避免把实际 Key 或 URL 凭据输出到终端。
  if (!result.success) throw Error('配置无效：' + result.error.issues.map(issue => issue.path.join('.') + ' ' + issue.message).join('；'))
  return result.data
}
