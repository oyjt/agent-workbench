import { z } from 'zod'
const count = z.number().finite().nonnegative().nullable()
export const metricSchema = z.object({
  inputTokens: count,
  outputTokens: count,
  cachedInputTokens: count,
  cacheReadTokens: count,
  cacheWriteTokens: count,
  nonCachedInputTokens: count,
  reasoningTokens: count,
  totalTokens: count,
  ttftMs: count,
  durationMs: count,
  estimatedCostUsd: count,
  contextWindowTokens: count,
})
export type UsageMetric = z.infer<typeof metricSchema>
export type ToolDelta = { added: string[]; removed: string[]; changed: string[] }
export interface CallMetric {
  toolDelta?: ToolDelta | null
  id: string
  run: string
  attempt: number
  provider: string
  model: string
  startedAt: number
  toolCount: number
  status: 'started' | 'completed' | 'rejected'
  usage: UsageMetric | null
}
const totalsKeys = [
  'inputTokens',
  'outputTokens',
  'cachedInputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'nonCachedInputTokens',
  'reasoningTokens',
  'totalTokens',
  'estimatedCostUsd',
] as const
export function summarizeUsage(calls: readonly CallMetric[]) {
  const completed = calls.filter((c) => c.status === 'completed' && c.usage)
  const totals = Object.fromEntries(
    totalsKeys.map((key) => {
      const values = completed.map((c) => c.usage![key])
      return [
        key,
        completed.length && completed.length === calls.length && values.every((v) => v !== null)
          ? values.reduce<number>((a, b) => a + (b ?? 0), 0)
          : null,
      ]
    })
  ) as Record<(typeof totalsKeys)[number], number | null>
  const knownTotals = Object.fromEntries(
    totalsKeys.map((key) => [
      key,
      completed
        .map((c) => c.usage![key])
        .filter((v): v is number => v !== null)
        .reduce((a, b) => a + b, 0),
    ])
  )
  const coverage = Object.fromEntries(
    totalsKeys.map((key) => [key, completed.filter((c) => c.usage![key] !== null).length])
  )
  const last = completed.at(-1)?.usage ?? null
  return {
    calls: calls.length,
    completed: completed.length,
    totals,
    knownTotals,
    coverage,
    cacheHitRate:
      totals.inputTokens && totals.cacheReadTokens !== null
        ? totals.cacheReadTokens / totals.inputTokens
        : null,
    contextWindowUsage:
      last?.inputTokens != null && last.contextWindowTokens
        ? last.inputTokens / last.contextWindowTokens
        : null,
    last,
  }
}

export type ToolTiming = {
  id: string
  run: string
  attempt: number
  tool: string
  startedAt: number
  status: 'started' | 'completed' | 'failed' | 'cancelled'
  durationMs: number | null
}
