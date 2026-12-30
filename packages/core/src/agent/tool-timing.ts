import { performance } from 'node:perf_hooks'
import type { ToolSet } from 'ai'
import type { AppStore, ChatRun } from '../storage/index.ts'
import type { ToolTiming } from '@agent-workbench/protocol/usage'
import { recoveryCause } from './recovery.ts'
import { abortable } from './abortable.ts'

/** 仅测量实际本地 execute，不记录输入输出、缓存重放或供应商原生调用。 */
export function timedTools(
  tools: ToolSet,
  store: AppStore,
  run: ChatRun,
  onExecution?: (id: string, running: boolean) => void,
  runSignal?: AbortSignal,
  onTimeout?: () => void
): ToolSet {
  return Object.fromEntries(
    Object.entries(tools).map(([name, definition]) => {
      const execute = definition.execute
      if (!execute) return [name, definition]
      return [
        name,
        {
          ...definition,
          execute: async (input: unknown, options: Parameters<NonNullable<typeof execute>>[1]) => {
            options.abortSignal?.throwIfAborted()
            const start = performance.now()
            store.startToolTiming(run, options.toolCallId, name)
            onExecution?.(options.toolCallId, true)
            const finish = (status: 'completed' | 'failed' | 'cancelled') => {
              const recorded = store.finishToolTiming(
                run,
                options.toolCallId,
                name,
                status,
                Math.max(0, Math.round(performance.now() - start))
              )
              if (recorded) onExecution?.(options.toolCallId, false)
              return recorded
            }
            try {
              const result = options.abortSignal
                ? await abortable(options.abortSignal, async () => execute(input, options))
                : await execute(input, options)
              finish(
                options.abortSignal?.aborted
                  ? 'cancelled'
                  : result &&
                      typeof result === 'object' &&
                      'isError' in result &&
                      result.isError === true
                    ? 'failed'
                    : 'completed'
              )
              return result
            } catch (error) {
              const recorded = finish(options.abortSignal?.aborted ? 'cancelled' : 'failed')
              const timedOut =
                !runSignal?.aborted &&
                (recoveryCause(error) === 'tool_timeout' ||
                  (options.abortSignal?.aborted &&
                    options.abortSignal.reason instanceof DOMException &&
                    options.abortSignal.reason.name === 'TimeoutError'))
              if (recorded && timedOut) {
                store.recordRecovery(run.id, {
                  cause: 'tool_timeout',
                  strategy: 'escalate',
                  outcome: 'blocked',
                  tool: name.slice(0, 64),
                })
                onTimeout?.()
              }
              throw error
            }
          },
        },
      ]
    })
  )
}

export function toolTimings(store: AppStore, session: string): ToolTiming[] {
  return store.db
    .prepare(`
    SELECT t.* FROM tool_timings t JOIN chat_runs r ON t.run=r.id WHERE r.session=?
    ORDER BY t.rowid DESC LIMIT 100
  `)
    .all(session)
    .map((row) => ({
      id: String(row.call_id),
      run: String(row.run),
      attempt: Number(row.attempt),
      tool: String(row.tool),
      startedAt: Number(row.started),
      status:
        row.status === 'completed' || row.status === 'failed' || row.status === 'cancelled'
          ? row.status
          : 'started',
      durationMs: row.duration === null ? null : Number(row.duration),
    }))
}
