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

import { ProviderHeadersTimeout } from '../providers/timeouts.ts'
import { ProjectCommandTimeout, ProjectCommandCancelled } from '../workspace/process.ts'

/** 固定分类，不把供应商任意字符串当作可重试证据或写入数据库。 */
function providerCodes(data: unknown): unknown[] {
  if (!data || typeof data !== 'object' || !('error' in data)) return []
  const detail = data.error
  if (!detail || typeof detail !== 'object') return []
  return ['type', 'code'].map((key) => (detail as Record<string, unknown>)[key])
}
const quotaCodes = [
  'insufficient_quota',
  'billing_hard_limit_reached',
  'quota_exceeded',
  'insufficient_balance',
]
const contextCodes = [
  'context_length_exceeded',
  'context_window_exceeded',
  'model_context_window_exceeded',
]

// Node fetch/SDK 可将流读取的真实网络错误包装成 HTTP 200 的 APICallError。
function transportInterrupted(error: unknown) {
  let current = error
  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    if (
      'code' in current &&
      ['UND_ERR_SOCKET', 'UND_ERR_BODY_TIMEOUT', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT'].includes(
        String(current.code)
      )
    )
      return true
    current = current.cause
  }
  return false
}

/** 不保存供应商原始错误、请求头、响应正文或凭据。无法证明的错误保守分类。 */
export function recoveryCause(error: unknown): RecoveryCause {
  if (error instanceof ProviderHeadersTimeout) return 'provider_headers_timeout'
  if (error instanceof ProjectCommandTimeout) return 'tool_timeout'
  if (error instanceof ProjectCommandCancelled) return 'cancelled'
  // Provider SDK 可包装 fetch 失败；仅使用我们自己构造的异常实例。
  if (APICallError.isInstance(error)) {
    if (error.cause instanceof ProviderHeadersTimeout) return 'provider_headers_timeout'
    const codes = providerCodes(error.data)
    if (
      error.statusCode === 402 ||
      codes.some((code) => typeof code === 'string' && quotaCodes.includes(code))
    )
      return 'provider_quota'
    if (error.statusCode === 429) return 'provider_rate_limit'
    if (error.statusCode === 401 || error.statusCode === 403) return 'provider_auth'
    if (codes.some((code) => typeof code === 'string' && contextCodes.includes(code)))
      return 'provider_context'
    if (!error.statusCode) return 'provider_connection'
    if (error.statusCode >= 200 && error.statusCode < 300 && transportInterrupted(error))
      return 'provider_stream_interrupted'
    if (error.statusCode >= 500) return 'provider_server'
    if ([400, 404, 405, 413, 422].includes(error.statusCode)) return 'provider_request'
    return 'provider_error'
  }
  if (InvalidToolInputError.isInstance(error) || NoSuchToolError.isInstance(error))
    return 'tool_input'
  if (
    InvalidResponseDataError.isInstance(error) &&
    error.message === 'Response stream ended without a finish reason.'
  )
    return 'provider_missing_finish'
  if (
    JSONParseError.isInstance(error) ||
    InvalidResponseDataError.isInstance(error) ||
    TypeValidationError.isInstance(error) ||
    NoOutputGeneratedError.isInstance(error)
  )
    return 'model_output'
  if (error instanceof Error) {
    if (error.name === 'AbortError') return 'cancelled'
    if (error instanceof SyntaxError) return 'model_output'
  }
  return 'unknown'
}

/** SDK onAbort 的本地 TimeoutError，匹配本次请求配置而不是上游返回的任意文本。 */
export function outputTimeoutCause(
  reason: unknown,
  timeouts: { firstChunkMs: number; chunkMs: number }
): RecoveryCause | undefined {
  if (!(reason instanceof DOMException) || reason.name !== 'TimeoutError') return undefined
  if (reason.message === `First chunk timeout of ${timeouts.firstChunkMs}ms exceeded`)
    return 'provider_first_event_timeout'
  if (reason.message === `Chunk timeout of ${timeouts.chunkMs}ms exceeded`)
    return 'provider_stream_idle_timeout'
  return undefined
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
          if (recoveryCause(error) === 'provider_quota') {
            store.rejectRateLimitedModelCall(run, 'provider_quota')
            throw error
          }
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
          // 没有明确短暂限流码或 Retry-After 的 429（某些余额/配额接口同样返回429）
          // 不假定一定能重试。已知硬配额在读取等待头之前已被拒绝。
          const temporary =
            waits.length > 1 ||
            providerCodes(error.data).some(
              (code) =>
                typeof code === 'string' &&
                [
                  'rate_limit',
                  'rate_limit_exceeded',
                  'rate_limit_error',
                  'too_many_requests',
                ].includes(code)
            )
          const wait = Math.max(...waits)
          if (
            !temporary ||
            !Number.isFinite(wait) ||
            wait > 2000 ||
            !store.claimRateLimitRetry(run.id)
          ) {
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
              store.rejectRateLimitedModelCall(
                run,
                recoveryCause(next) === 'provider_quota' ? 'provider_quota' : 'provider_rate_limit'
              )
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
