import { createOpenAI } from '@ai-sdk/openai'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type { LanguageModel, ToolSet, ToolLoopAgentSettings } from 'ai'
import type { ReasoningEffort } from '@agent-workbench/protocol/api'
import { configSchema, type Config } from '../config/index.ts'
import { providerFetch } from './timeouts.ts'
import { registeredPermission, type Policy } from '../policy/index.ts'

// 直接传入官方 provider 实例，避免字符串模型标识隐式走 AI Gateway。
export function createModel(value: Config, headersMs?: number): LanguageModel {
  const config = configSchema.parse(value)
  const options = {
    apiKey: config.apiKey,
    baseURL: config.baseURL,
    fetch: providerFetch(headersMs),
  }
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
        // 兼容协议默认可能不返回流式用量；使用 SDK 官方选项请求真实统计。
        includeUsage: true,
      })(config.model)
  }
}

/** 仅支持明确兼容的官方 provider API；普通 Chat Completions/兼容接口不猜测能力。 */
export function nativeSearchTool(config: Config): ToolSet[string] | undefined {
  // DeepSeek 的官方 Web Tools 是扩展协议，不等同于 OpenAI/Anthropic 的原生工具。
  // 即使用户通过两种兼容协议接入其官方地址，也不能错发其它供应商的工具类型。
  if (config.baseURL && new URL(config.baseURL).hostname.toLowerCase() === 'api.deepseek.com')
    return undefined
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

/** 支持百炼兼容参数的已知模型；中转能力必须由用户显式启用并实测。 */
export function dashScopeNativeSearch(config: Config | undefined) {
  if (!config || config.provider !== 'compatible' || !config.baseURL) return false
  // DeepSeek 原厂使用不同的服务端工具协议，不把百炼扩展参数误发给它。
  if (new URL(config.baseURL).hostname.toLowerCase() === 'api.deepseek.com') return false
  return [
    'deepseek-v4.1-flash-1214',
    'deepseek-flash-1214',
    'deepseek-v4.1-flash-1017',
    'deepseek-v4.1-flash',
    'deepseek-v4-pro',
    'deepseek-v4-pro-0813',
    'deepseek-v4-flash-0731',
    'qwen4-max',
    'qwen-plus',
    'qwen-flash',
    'qwen-max',
  ].includes(config.model)
}
export function supportsNativeSearch(config: Config) {
  return dashScopeNativeSearch(config) || !!nativeSearchTool(config)
}

export function nativeSearchPermitted(policy: Policy, enabled: boolean) {
  return enabled && registeredPermission('web_search', policy, undefined, true) === 'allow'
}

/** 启动目录和实际模型调用复用同一供应商/权限判定。
 * 参数式原生搜索从不加入本地 ToolSet，策略为 ask 时也不得发送。
 */
export function nativeSearchRegistration(
  config: Config | undefined,
  policy: Policy,
  enabled: boolean
) {
  if (!config) return undefined
  const native = nativeSearchTool(config)
  const parameter = !native && dashScopeNativeSearch(config)
  if (!native && !parameter) return undefined
  const allowed = nativeSearchPermitted(policy, enabled)
  return { native, parameter, allowed }
}

/** 只发送已由模型目录声明的档位，避免给不支持推理控制的模型附加参数。 */
export function modelReasoning(
  config: Config | undefined,
  effort: ReasoningEffort | undefined
): Pick<ToolLoopAgentSettings<never, ToolSet>, 'reasoning' | 'providerOptions'> {
  if (effort === undefined) return {}
  if (!config?.reasoning?.levels.includes(effort)) throw Error('当前模型不支持所选推理档位')
  // DeepSeek V4 使用 thinking 对象；兼容 SDK 会将额外参数按原名传给 Chat Completions。
  if (config.reasoning.style === 'deepseek')
    return {
      providerOptions: {
        workbenchCompatible: {
          thinking: { type: effort === 'none' ? 'disabled' : 'enabled' },
          ...(effort === 'none' ? {} : { reasoningEffort: effort }),
        },
      },
    }
  return { reasoning: effort }
}
