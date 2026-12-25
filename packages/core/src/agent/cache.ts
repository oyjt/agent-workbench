import { z } from 'zod'
import type { LanguageModel, ModelMessage } from 'ai'
import { stableHash } from './prompt.ts'
export const cacheConfigSchema = z.object({
  mode: z.enum(['auto', 'off']).default('auto'),
  key: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,100}$/)
    .optional(),
})
export function cacheConfig(env: NodeJS.ProcessEnv = process.env) {
  return cacheConfigSchema.parse({
    mode: env.AGENT_CACHE_MODE || 'auto',
    key: env.AGENT_CACHE_KEY || undefined,
  })
}
/** 只向已知直接 Provider 传经过验证的参数。兼容协议不猜测。 */
export function cacheSettings(model: LanguageModel, env: NodeJS.ProcessEnv = process.env) {
  const c = cacheConfig(env),
    provider = typeof model === 'string' ? '' : model.provider
  const anthropic = c.mode === 'auto' && provider === 'anthropic.messages'
  const options =
    c.mode === 'auto' && provider === 'openai.chat' && c.key
      ? { openai: { promptCacheKey: 'aw-' + stableHash(c.key).slice(0, 40) } }
      : undefined
  return { anthropic, providerOptions: options }
}

/** 仅在 Anthropic 直连请求投影上标记较早的已完成消息，不修改 SQLite 原消息。 */
export function cacheHistory(
  messages: ModelMessage[],
  model: LanguageModel,
  env: NodeJS.ProcessEnv = process.env
): ModelMessage[] {
  if (!cacheSettings(model, env).anthropic) return messages
  const current = messages.findLastIndex((m) => m.role === 'user' && !m.summary)
  if (current <= 0) return messages
  const index = current - 1,
    message = messages[index]
  if (message.role !== 'assistant' && message.role !== 'tool') return messages
  if (message.providerOptions?.anthropic?.cacheControl !== undefined) return messages
  return messages.map((m, i) =>
    i === index
      ? {
          ...m,
          providerOptions: {
            ...m.providerOptions,
            anthropic: { ...m.providerOptions?.anthropic, cacheControl: { type: 'ephemeral' } },
          },
        }
      : m
  )
}
