import { z } from 'zod'
export const planItemSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
    title: z.string().trim().min(1).max(500),
    status: z.enum(['pending', 'in_progress', 'succeeded', 'failed', 'skipped']),
  })
  .strict()
export const planSchema = z
  .array(planItemSchema)
  .max(32)
  .refine((items) => new Set(items.map((i) => i.id)).size === items.length, '计划项目 ID 不能重复')
export type PlanItem = z.infer<typeof planItemSchema>
export type RunSummary = {
  id: string
  session: string
  status: string
  attempts: number
  createdAt: number | null
  updatedAt: number | null
  plan: PlanItem[]
  children?: ChildSummary[]
}
export type RunEvent = { id: number; run: string; type: string; createdAt: number; data: unknown }

export type ChildSummary = { id: string; session: string; status: string }
export type JobSummary = {
  id: string
  session: string
  run: string
  name: string
  status: string
  createdAt: number
  updatedAt: number
  output?: unknown
}

export type TaskCenterItem = {
  id: string
  session: string
  run: string
  kind: 'run' | 'job'
  title: string
  status: string
  updatedAt: number
  pendingApprovals: number
}

export const taskFilterSchema = z
  .object({
    status: z.enum(['all', 'active', 'approval', 'attention', 'finished']).default('all'),
    kind: z.enum(['all', 'run', 'job']).default('all'),
  })
  .strict()
export type TaskFilter = z.infer<typeof taskFilterSchema>
