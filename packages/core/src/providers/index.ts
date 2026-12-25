import { createOpenAI } from '@ai-sdk/openai'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type { LanguageModel, ToolSet } from 'ai'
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

/** 仅支持明确兼容的官方 provider API；普通 Chat Completions/兼容接口不猜测能力。 */
export function nativeSearchTool(config: Config): ToolSet[string] | undefined {
  switch (config.provider) {
    case 'openai-responses':
      return createOpenAI({ apiKey: config.apiKey, baseURL: config.baseURL }).tools.webSearch({
        searchContextSize: 'low',
      })
    case 'anthropic':
      return createAnthropic({
        apiKey: config.apiKey,
        baseURL: config.baseURL,
      }).tools.webSearch_20250305({ maxUses: 5 })
    case 'google':
      return createGoogleGenerativeAI({
        apiKey: config.apiKey,
        baseURL: config.baseURL,
      }).tools.googleSearch({})
    default:
      return undefined
  }
}
