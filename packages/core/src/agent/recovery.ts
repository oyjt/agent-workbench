import {
  APICallError,
  InvalidToolInputError,
  NoSuchToolError,
  JSONParseError,
  InvalidResponseDataError,
  TypeValidationError,
  NoOutputGeneratedError,
  wrapLanguageModel,
  type LanguageModel,
} from 'ai'
import { setTimeout as delay } from 'node:timers/promises'
import type { RecoveryCause, RecoveryObservation } from '@agent-workbench/protocol/run'
import type { AppStore, ChatRun } from '../storage/index.ts'

/** 不保存供应商原始错误、请求头、响应正文或凭据。无法证明的错误保守分类。 */
export function recoveryCause(error: unknown): RecoveryCause {
  if (InvalidToolInputError.isInstance(error) || NoSuchToolError.isInstance(error))
    return 'tool_input'
  if (
    JSONParseError.isInstance(error) ||
    InvalidResponseDataError.isInstance(error) ||
    TypeValidationError.isInstance(error) ||
    NoOutputGeneratedError.isInstance(error)
  )
    return 'model_output'
  if (APICallError.isInstance(error)) {
    if (error.statusCode === 429) return 'provider_rate_limit'
    if (!error.statusCode || error.statusCode >= 500) return 'provider_connection'
    return 'provider_error'
  }
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.message.includes('命令已终止')) return 'tool_timeout'
    if (error.name === 'AbortError') return 'cancelled'
    if (error instanceof SyntaxError) return 'model_output'
  }
  return 'unknown'
}

/** 仅重试明确 HTTP 429 拒绝且尚未返回流的单次模型请求，不重开 ToolLoopAgent。 */
export function modelWithRecovery(
  model: LanguageModel,
  store: AppStore,
  run: ChatRun,
  enabled: boolean,
  beforeRetry?: () => void
): LanguageModel {
  if (typeof model === 'string') return model
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: 'v4',
      wrapStream: async ({ doStream, params }) => {
        try {
          return await doStream()
        } catch (error) {
          if (!APICallError.isInstance(error) || error.statusCode !== 429) throw error
          if (!enabled || error.isRetryable === false || params.abortSignal?.aborted) {
            store.rejectRateLimitedModelCall(run)
            throw error
          }
          // 供应商 Retry-After 较长则交给用户显式恢复，而非等待或违反限流指令。
          const headers = Object.fromEntries(
            Object.entries(error.responseHeaders ?? {}).map(([key, value]) => [
              key.toLowerCase(),
              value,
            ])
          )
          const waits = [250]
          if (headers['retry-after'] !== undefined) {
            const retryAfter = headers['retry-after']
            waits.push(
              /^\d+(?:\.\d+)?$/.test(retryAfter)
                ? Number(retryAfter) * 1000
                : /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(
                      retryAfter
                    )
                  ? Date.parse(retryAfter) - Date.now()
                  : NaN
            )
          }
          if (headers['retry-after-ms'] !== undefined)
            waits.push(
              /^\d+$/.test(headers['retry-after-ms']) ? Number(headers['retry-after-ms']) : NaN
            )
          const wait = Math.max(...waits)
          if (!Number.isFinite(wait) || wait > 2000 || !store.claimRateLimitRetry(run.id)) {
            store.rejectRateLimitedModelCall(run)
            throw error
          }
          let retryIssued = false
          try {
            await delay(Math.max(0, wait), undefined, { signal: params.abortSignal })
            params.abortSignal?.throwIfAborted()
            beforeRetry?.()
            store.beginRateLimitRetryRequest(run.id)
            retryIssued = true
            const response = await doStream()
            store.recordRecovery(run.id, {
              cause: 'provider_rate_limit',
              strategy: 'retry',
              outcome: 'stream_opened',
            })
            return response
          } catch (next) {
            if (!retryIssued || (APICallError.isInstance(next) && next.statusCode === 429))
              store.rejectRateLimitedModelCall(run)
            store.recordRecovery(run.id, {
              cause: recoveryCause(next),
              strategy: 'retry',
              outcome: 'failed',
            })
            throw next
          }
        }
      },
    },
  })
}

/** 实际工具返回的错误只交给原 SDK 循环重新规划，不自动再执行。 */
export function reportToolFailure(store: AppStore, run: ChatRun, error: unknown, tool: string) {
  const cause = recoveryCause(error)
  const observation: RecoveryObservation = {
    cause: cause === 'unknown' ? 'tool_error' : cause,
    strategy: 'replan',
    outcome: 'reported',
    tool: tool.slice(0, 64),
  }
  store.recordRecovery(run.id, observation)
}
