import { z } from 'zod'
import type { LanguageModelUsage, LanguageModelCallEndEvent } from 'ai'
import type { UsageMetric } from '@agent-workbench/protocol/usage'
export { metricSchema, summarizeUsage } from '@agent-workbench/protocol/usage'
export type { UsageMetric, ToolDelta, CallMetric } from '@agent-workbench/protocol/usage'
const numeric = (v: number | undefined): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
const priceSchema = z
  .object({
    input: z.number().finite().nonnegative(),
    output: z.number().finite().nonnegative(),
    cacheRead: z.number().finite().nonnegative().optional(),
    cacheWrite: z.number().finite().nonnegative().optional(),
  })
  .strict()
type TokenPrices = z.infer<typeof priceSchema>
export function metricConfig(env: NodeJS.ProcessEnv = process.env) {
  return {
    window: env.AGENT_CONTEXT_WINDOW
      ? z.coerce.number().int().min(1024).max(10_000_000).parse(env.AGENT_CONTEXT_WINDOW)
      : null,
    trigger: env.AGENT_CONTEXT_TRIGGER
      ? z.coerce.number().min(0.5).max(0.95).parse(env.AGENT_CONTEXT_TRIGGER)
      : 0.8,
    prices: env.AGENT_TOKEN_PRICES
      ? priceSchema.parse(JSON.parse(env.AGENT_TOKEN_PRICES))
      : undefined,
  }
}
export function normalizeUsage(
  usage: LanguageModelUsage,
  performance?: Pick<
    LanguageModelCallEndEvent['performance'],
    'responseTimeMs' | 'timeToFirstOutputMs'
  >,
  window: number | null = null,
  prices?: TokenPrices,
  provider?: string
): UsageMetric {
  // Chat 与 Google adapter 会把 raw 中缺失的主计数归一化为 0。
  // 只对确切协议读取 SDK 公开 raw 的有限用量字段；不持久化 raw，也不猜测其他协议。
  const chat = provider === 'openai.chat' || provider === 'workbench-compatible.chat'
  const reported = (value: unknown) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
  const google = provider === 'google.generative-ai'
  const googleInput = reported(usage.raw?.promptTokenCount)
  const googleOutput = reported(usage.raw?.candidatesTokenCount)
  // Google 允许省略零值字段。已有一侧实际报告且上游总数与 SDK 合计相符时，
  // 可证实另一侧，包含 thought/tool-use 计数；无佐证的填零仍是未知。
  const googleTotal = google && reported(usage.raw?.totalTokenCount)
  const consistentGoogleTotal = googleTotal && usage.raw?.totalTokenCount === usage.totalTokens
  const provenGoogleTotal = consistentGoogleTotal && (googleInput || googleOutput)
  const input =
      (chat && !reported(usage.raw?.prompt_tokens)) ||
      (google && !googleInput && !provenGoogleTotal)
        ? null
        : numeric(usage.inputTokens),
    output =
      (chat && !reported(usage.raw?.completion_tokens)) ||
      (google && !googleOutput && !provenGoogleTotal)
        ? null
        : numeric(usage.outputTokens),
    read = input === null ? null : numeric(usage.inputTokenDetails?.cacheReadTokens),
    write = input === null ? null : numeric(usage.inputTokenDetails?.cacheWriteTokens),
    uncached = input === null ? null : numeric(usage.inputTokenDetails?.noCacheTokens)
  // 缺失的 cache/read/write 不能擅自按 0 算费用。只有提供无缓存 token 总数且计数可核对时估算。
  let cost: number | null = null
  if (
    prices &&
    input !== null &&
    output !== null &&
    uncached !== null &&
    read !== null &&
    write !== null &&
    uncached + read + write === input &&
    (read === 0 || prices.cacheRead !== undefined) &&
    (write === 0 || prices.cacheWrite !== undefined)
  ) {
    cost =
      (uncached * prices.input +
        read * (prices.cacheRead ?? 0) +
        write * (prices.cacheWrite ?? 0) +
        output * prices.output) /
      1_000_000
  }
  return {
    inputTokens: input,
    outputTokens: output,
    cachedInputTokens: read,
    cacheReadTokens: read,
    cacheWriteTokens: write,
    nonCachedInputTokens: uncached,
    reasoningTokens: output === null ? null : numeric(usage.outputTokenDetails?.reasoningTokens),
    // SDK v7 addTokenCounts 将仅一侧报告的 Token 和当作 total；保留部分观测，不伪造完整消耗。
    totalTokens:
      input !== null && output !== null && (!googleTotal || consistentGoogleTotal)
        ? numeric(usage.totalTokens)
        : null,
    ttftMs: numeric(performance?.timeToFirstOutputMs),
    durationMs: numeric(performance?.responseTimeMs),
    estimatedCostUsd: cost,
    contextWindowTokens: window,
  }
}
