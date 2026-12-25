import { performance } from 'node:perf_hooks'
import type { ToolSet } from 'ai'
import type { AppStore, ChatRun } from '../storage/index.ts'
import type { ToolTiming } from '@agent-workbench/protocol/usage'

/** 仅测量实际本地 execute，不记录输入输出、缓存重放或供应商原生调用。 */
export function timedTools(tools: ToolSet, store: AppStore, run: ChatRun): ToolSet {
  return Object.fromEntries(
    Object.entries(tools).map(([name, definition]) => {
      const execute = definition.execute
      if (!execute) return [name, definition]
      return [
        name,
        {
          ...definition,
          execute: async (input: unknown, options: Parameters<NonNullable<typeof execute>>[1]) => {
            const start = performance.now()
            store.db
              .prepare(`INSERT INTO tool_timings(run,attempt,call_id,tool,started,status)
        VALUES (?,?,?,?,?,'started')`)
              .run(run.id, run.attempts, options.toolCallId, name, Date.now())
            const finish = (status: 'completed' | 'failed' | 'cancelled') =>
              store.db
                .prepare(`
        UPDATE tool_timings SET status=?,duration=? WHERE run=? AND attempt=? AND call_id=? AND status='started'
      `)
                .run(
                  status,
                  Math.max(0, Math.round(performance.now() - start)),
                  run.id,
                  run.attempts,
                  options.toolCallId
                )
            try {
              const result = await execute(input, options)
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
              finish(options.abortSignal?.aborted ? 'cancelled' : 'failed')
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
