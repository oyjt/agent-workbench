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
const verificationBase = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  title: z.string().trim().min(1).max(300),
})
const verificationPath = z.string().min(1).max(512)
const verificationSha = z.string().regex(/^[a-f0-9]{64}$/)
export const verificationConditionSchema = z.discriminatedUnion('kind', [
  verificationBase.extend({ kind: z.literal('file_exists'), path: verificationPath }).strict(),
  verificationBase
    .extend({
      kind: z.literal('file_contains'),
      path: verificationPath,
      text: z.string().min(1).max(1000),
    })
    .strict(),
  verificationBase
    .extend({ kind: z.literal('file_changed'), path: verificationPath, sha256: verificationSha })
    .strict(),
  verificationBase
    .extend({
      kind: z.literal('command_exit'),
      name: z.string().min(1).max(32),
      exitCode: z.int().min(0).max(255),
    })
    .strict(),
  verificationBase
    .extend({ kind: z.literal('test_passed'), name: z.string().min(1).max(32) })
    .strict(),
  verificationBase
    .extend({
      kind: z.literal('artifact'),
      artifactId: z.uuid(),
      version: z.int().positive(),
      format: z.enum([
        'txt',
        'md',
        'json',
        'csv',
        'html',
        'svg',
        'pdf',
        'docx',
        'xlsx',
        'ts',
        'js',
        'css',
        'py',
        'yaml',
        'yml',
        'log',
      ]),
      text: z.string().min(1).max(1000).optional(),
      sha256: verificationSha.optional(),
    })
    .strict(),
])
export const verificationConditionsSchema = z
  .array(verificationConditionSchema)
  .min(1)
  .max(16)
  .refine((items) => new Set(items.map((i) => i.id)).size === items.length, '验收 ID 不可重复')
export type VerificationCondition = z.infer<typeof verificationConditionSchema>
export type VerificationStatus = 'pending' | 'running' | 'passed' | 'failed' | 'skipped' | 'blocked'
export type VerificationItem = {
  condition: VerificationCondition
  status: VerificationStatus
  attempts: number
  evidence?: string
  checkedAt?: number
}
export type VerificationSummary = {
  status: 'unconfigured' | 'pending' | 'passed' | 'partial' | 'failed' | 'blocked'
  items: VerificationItem[]
}
/** 官方已锁 Provider 的固定结束码。任意扩展字符串不得进入持久事件或界面。 */
export const providerFinishReasonSchema = z.enum([
  'stop',
  'length',
  'content_filter',
  'function_call',
  'tool_calls',
  'max_output_tokens',
  'pause_turn',
  'end_turn',
  'stop_sequence',
  'refusal',
  'schema_enforcement_failed',
  'tool_use',
  'max_tokens',
  'model_context_window_exceeded',
  'compaction',
  'STOP',
  'MAX_TOKENS',
  'CONTINUATION',
  'IMAGE_SAFETY',
  'RECITATION',
  'SAFETY',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'MALFORMED_FUNCTION_CALL',
  'FINISH_REASON_UNSPECIFIED',
  'OTHER',
  'unrecognized',
])
export type ProviderFinishReason = z.infer<typeof providerFinishReasonSchema>
export function observedProviderFinishReason(value: unknown): ProviderFinishReason | undefined {
  if (value === undefined || value === null) return undefined
  const parsed = providerFinishReasonSchema.safeParse(value)
  return parsed.success ? parsed.data : 'unrecognized'
}

/** 只投影已持久的固定暂停分类，不透传供应商异常。 */
export const runBudgetReasonSchema = z.enum([
  'budget-tokens',
  'budget-steps',
  'budget-time',
  'budget-unknown',
  'budget-context',
])
export type RunBudgetReason = z.infer<typeof runBudgetReasonSchema>
export const providerPauseReasonSchema = z.enum([
  'provider_headers_timeout',
  'provider_first_event_timeout',
  'provider_stream_idle_timeout',
  'provider_stream_interrupted',
  'provider_missing_finish',
  'provider_rate_limit',
  'provider_quota',
  'provider_auth',
  'provider_context',
  'provider_request',
  'provider_server',
  'provider_connection',
  'provider_error',
  'model_output',
  'tool_timeout',
  'cancelled',
])
export const runPauseReasonSchema = z.enum([
  ...providerPauseReasonSchema.options,
  ...runBudgetReasonSchema.options,
  'length',
  'length-unsafe',
  'continuation-review',
  'completion-review',
  'delivery-missing',
  'delivery-blocked',
  'verification',
  'uncertain-effect-or-checkpoint',
])
export type RunPauseReason = z.infer<typeof runPauseReasonSchema>
export const continuationMetadataSchema = z
  .object({
    continuation: z
      .object({
        run: z.string().min(1),
        count: z.union([z.literal(1), z.literal(2)]),
        max: z.literal(2),
      })
      .strict(),
  })
  .strict()
export type ContinuationMetadata = z.infer<typeof continuationMetadataSchema>

/** 只观察已发生的运行阶段，不携带参数、推理正文或供应商原始数据。 */
export const runActivityPhaseSchema = z.enum([
  'waiting',
  'text',
  'reasoning',
  'tool-input',
  'tool-ready',
  'tool-executing',
  'tool-finished',
  'verification',
  'verification-finished',
  'repair',
  'settling',
])
export type RunActivityPhase = z.infer<typeof runActivityPhaseSchema>
export const runActivitySchema = z
  .object({
    run: z.string().min(1),
    phase: runActivityPhaseSchema,
    at: z.number().int().nonnegative(),
  })
  .strict()
export type RunActivity = z.infer<typeof runActivitySchema>

export const deliveryRequirementSchema = z
  .object({
    category: z.enum(['webpage', 'document', 'code', 'online']),
    format: z.enum(['pdf', 'docx', 'xlsx', 'md']).optional(),
    testRequired: z.boolean().optional(),
    originalRequired: z.boolean().optional(),
    targetHashes: z
      .array(z.string().regex(/^[a-f0-9]{64}$/))
      .max(8)
      .optional(),
    targetUncertain: z.boolean().optional(),
  })
  .strict()
export type DeliveryRequirement = z.infer<typeof deliveryRequirementSchema>
/** 仅投影已持久化的交付检查，不推断模型正文或浏览器运行结果。 */
export const deliveryCheckSchema = z
  .object({
    category: deliveryRequirementSchema.shape.category,
    outcome: z.enum(['verified', 'missing', 'blocked']),
    kind: z.enum(['artifact', 'workspace', 'source']).optional(),
    // 仅表示原生检索/引用或已观察的真实正文读取，不能自动证明事实真值。
    sourceEvidence: z.enum(['source', 'citation', 'body']).optional(),
    artifactId: z.string().min(1).max(128).optional(),
  })
  .strict()
export type DeliveryCheck = z.infer<typeof deliveryCheckSchema>

export type RecoveryCause =
  | z.infer<typeof providerPauseReasonSchema>
  | 'run_deadline'
  | 'tool_input'
  | 'tool_error'
  | 'child_failed'
  | 'process_exit'
  | 'checkpoint_incomplete'
  | 'unknown_effect'
  | 'approval'
  | 'verification'
  | 'budget'
  | 'unknown'
export type RecoveryStrategy = 'retry' | 'replan' | 'fallback' | 'resume' | 'reconcile' | 'escalate'
export type RecoveryObservation = {
  cause: RecoveryCause
  strategy: RecoveryStrategy
  outcome: 'started' | 'stream_opened' | 'failed' | 'reported' | 'blocked' | 'resumed'
  tool?: string
}
export type RecoveryRecord = RecoveryObservation & { id: number; createdAt: number }
/** 仅由固定命令真实执行记录投影，不是新增审批或执行状态。 */
export type ProjectTestResult = {
  callId: string
  name: string
  status: 'awaiting' | 'rejected' | 'running' | 'unknown' | 'passed' | 'failed' | 'truncated'
  durationMs: number | null
  exitCode: number | null
  stdout?: string
  stderr?: string
  diagnostics?: { path: string; line: number; column?: number; code?: string; message: string }[]
  script?: string
  frameworks?: string[]
  reportedCounts?: { tests: number; passed: number; failed: number; skipped: number; todo: number }
  git?: { before: string | null; after: string | null; state: 'unchanged' | 'changed' | 'unknown' }
}
export type RunSummary = {
  id: string
  session: string
  status: string
  attempts: number
  createdAt: number | null
  updatedAt: number | null
  plan: PlanItem[]
  children?: ChildSummary[]
  verification?: VerificationSummary
  recovery?: RecoveryRecord[]
  delivery?: DeliveryCheck
  projectTests?: ProjectTestResult[]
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

/** 全局轮询仅含实际状态，不含会话标题、工作区、工具输入输出。 */
export type TaskPulseItem = {
  id: string
  kind: 'run' | 'job'
  status: string
  pendingApprovals: number
  updatedAt: number
  transitionAt: number | null
}
export type TaskPulse = {
  observedAt: number
  truncated: boolean
  items: TaskPulseItem[]
  counts: { running: number; approval: number; attention: number; finished: number }
}

export const taskFilterSchema = z
  .object({
    status: z.enum(['all', 'active', 'approval', 'attention', 'finished']).default('all'),
    kind: z.enum(['all', 'run', 'job']).default('all'),
  })
  .strict()
export type TaskFilter = z.infer<typeof taskFilterSchema>
