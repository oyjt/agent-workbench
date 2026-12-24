import { createOpenAI } from '@ai-sdk/openai'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { gateway, type LanguageModel } from 'ai'
import { z } from 'zod'

export const providerConfigSchema = z.object({
  provider: z.enum(['openai', 'anthropic', 'google', 'compatible', 'gateway']),
  model: z.string().trim().min(1),
  apiKey: z.string().optional(),
  baseURL: z.url({ protocol: /^https?$/ }).optional(),
})
export type ProviderConfig = z.infer<typeof providerConfigSchema>

export function readConfig(env: NodeJS.ProcessEnv = process.env): ProviderConfig {
  return providerConfigSchema.parse({
    provider: env.AGENT_PROVIDER ?? 'openai',
    model: env.AGENT_MODEL,
    apiKey: env.AGENT_API_KEY || undefined,
    baseURL: env.AGENT_BASE_URL || undefined,
  })
}

// 模型选择属于应用配置，模型本身不能更改密钥或地址。
export function createModel(config: ProviderConfig): LanguageModel {
  const { provider, model, apiKey, baseURL } = providerConfigSchema.parse(config)
  const options = { apiKey, baseURL }
  switch (provider) {
    case 'openai': return createOpenAI(options)(model)
    case 'anthropic': return createAnthropic(options)(model)
    case 'google': return createGoogleGenerativeAI(options)(model)
    case 'compatible':
      if (!baseURL) throw new Error('兼容模型需要设置 AGENT_BASE_URL')
      return createOpenAICompatible({ name: 'compatible', baseURL, apiKey })(model)
    case 'gateway':
      if (apiKey || baseURL) throw new Error('Gateway 请使用 AI_GATEWAY_API_KEY，不支持 AGENT_BASE_URL')
      return gateway(model)
  }
}
