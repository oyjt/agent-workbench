import { z } from 'zod'
import type { AppStore } from './index.ts'
import type { ProjectTestResult } from '@agent-workbench/protocol/run'

export const commandResultSchema = z.object({
  exitCode: z.int(),
  stdout: z.string(),
  stderr: z.string(),
  truncated: z.boolean(),
  durationMs: z.number().nonnegative().optional(),
  projectTest: z
    .object({
      script: z.string().optional(),
      frameworks: z.array(z.string()).max(8),
      reportedCounts: z
        .object({
          tests: z.int().nonnegative(),
          passed: z.int().nonnegative(),
          failed: z.int().nonnegative(),
          skipped: z.int().nonnegative(),
          todo: z.int().nonnegative(),
        })
        .optional(),
      diagnostics: z
        .array(
          z.object({
            path: z.string().max(512),
            line: z.int().positive(),
            column: z.int().positive().optional(),
            code: z.string().max(40).optional(),
            message: z.string().max(500),
          })
        )
        .max(20),
      git: z.object({
        before: z.string().nullable(),
        after: z.string().nullable(),
        state: z.enum(['unchanged', 'changed', 'unknown']),
      }),
    })
    .optional(),
})

/** 继承真实 SDK 审批和效果账本，只读运行投影；不另建执行状态。 */
export function projectTests(store: AppStore, run: string): ProjectTestResult[] {
  const rows = store.db
    .prepare(`
    SELECT a.call_id,a.input,a.decision,a.consumed,e.status AS effect_status,
      CASE WHEN json_valid(e.output) THEN json_set(e.output,
        '$.stdout', CASE WHEN json_type(e.output,'$.stdout')='text' THEN substr(json_extract(e.output,'$.stdout'),1,4096) ELSE json_extract(e.output,'$.stdout') END,
        '$.stderr', CASE WHEN json_type(e.output,'$.stderr')='text' THEN substr(json_extract(e.output,'$.stderr'),1,4096) ELSE json_extract(e.output,'$.stderr') END)
      ELSE NULL END AS output,r.status AS run_status,
      (SELECT duration FROM tool_timings t WHERE t.run=a.run AND t.call_id=a.call_id AND t.tool='project_command' ORDER BY t.attempt DESC LIMIT 1) AS duration
    FROM chat_approvals a JOIN chat_runs r ON r.id=a.run
    LEFT JOIN effects e ON e.run=a.run AND e.call_id=a.call_id AND e.tool='project_command'
    WHERE a.run=? AND a.tool='project_command' ORDER BY a.rowid DESC LIMIT 8
  `)
    .all(run)
  return rows
    .map((row): ProjectTestResult => {
      let name = '未识别的登记命令'
      try {
        const value = z
          .object({ name: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/) })
          .safeParse(JSON.parse(String(row.input)))
        if (value.success) name = value.data.name
      } catch {
        /* 不展示原始审批参数 */
      }
      const base = {
        callId: String(row.call_id),
        name,
        durationMs: row.duration === null ? null : Number(row.duration),
        exitCode: null,
      }
      if (row.decision === 0) return { ...base, status: 'rejected' }
      if (row.decision === null || (!row.consumed && !row.effect_status))
        return { ...base, status: 'awaiting' }
      if (row.effect_status !== 'done') {
        return {
          ...base,
          status:
            row.effect_status === 'executing' && row.run_status === 'running'
              ? 'running'
              : 'unknown',
        }
      }
      let parsed: ReturnType<typeof commandResultSchema.safeParse>
      try {
        parsed = commandResultSchema.safeParse(JSON.parse(String(row.output)))
      } catch {
        return { ...base, status: 'unknown' }
      }
      if (!parsed.success) return { ...base, status: 'unknown' }
      const value = parsed.data
      return {
        ...base,
        durationMs: value.durationMs ?? base.durationMs,
        exitCode: value.exitCode,
        status: value.truncated ? 'truncated' : value.exitCode === 0 ? 'passed' : 'failed',
        // 完整有界输出保留在既有工具历史；列表仅提供短预览，避免长会话一次读取过多。
        stdout: value.stdout.slice(0, 4096),
        stderr: value.stderr.slice(0, 4096),
        ...value.projectTest,
      }
    })
    .reverse()
}
