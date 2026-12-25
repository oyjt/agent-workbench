import { createOpenAI } from '@ai-sdk/openai'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type { LanguageModel } from 'ai'
import { configSchema, type Config } from '../config/index.ts'

// 直接传入官方 provider 实例，避免字符串模型标识隐式走 AI Gateway。
export function createModel(value: Config): LanguageModel {
  const config = configSchema.parse(value)
  const options = { apiKey: config.apiKey, baseURL: config.baseURL }
  switch (config.provider) {
    case 'openai':
      return createOpenAI(options).chat(config.model)
    case 'openai-responses':
      return createOpenAI(options).responses(config.model)
    case 'google':
      return createGoogleGenerativeAI(options)(config.model)
    case 'anthropic':
      return createAnthropic(options)(config.model)
    case 'compatible':
      return createOpenAICompatible({
        ...options,
        baseURL: config.baseURL!,
        name: 'workbench-compatible',
      })(config.model)
  }
}
