import {
  deliveryCheckSchema,
  runActivitySchema,
  providerFinishReasonSchema,
  providerPauseReasonSchema,
  type RecoveryCause,
  type RunSummary,
  type RunEvent,
  type DeliveryCheck,
  type RunActivityPhase,
} from '@agent-workbench/protocol/run'
import { toolLabel } from './tool-presentation.ts'
type Tone = 'neutral' | 'success' | 'warning' | 'error'
export type TimelineItem = {
  event: RunEvent
  title: string
  detail?: string
  tone: Tone
  duration?: number | null
}
const labels: Record<string, [string, Tone]> = {
  'run.started': ['运行开始', 'neutral'],
  'run.attempt': ['执行尝试', 'neutral'],
  'run.resumed': ['恢复执行', 'neutral'],
  'run.awaiting': ['等待用户授权或回答', 'warning'],
  'run.completed': ['运行完成', 'success'],
  'plugin.audit': ['插件尝试审计', 'neutral'],
  'run.failed': ['运行失败', 'error'],
  'run.paused': ['运行暂停', 'warning'],
  'run.completion_repair': ['发现交付缺口，启动自动补救', 'warning'],
  'run.activity': ['实际执行阶段', 'neutral'],
  'run.delivery_checked': ['实际交付检查', 'neutral'],
  'run.auto_continued': ['达到单次输出上限，自动续接', 'warning'],
  'run.reconcile': ['结果待核实，禁止自动重放', 'warning'],
  'run.abandoned': ['用户放弃运行', 'warning'],
  'run.cancelled': ['运行取消', 'warning'],
  'model.started': ['模型调用开始', 'neutral'],
  'model.finished': ['模型调用结束', 'neutral'],
  'context.archived': ['工具完整返回值已归档', 'neutral'],
  'model.rejected': ['模型请求被拒绝', 'warning'],
  'tool.checkpoint': ['工具检查点', 'neutral'],
  'model.response': ['模型响应', 'neutral'],
  'model.checkpoint': ['模型检查点', 'neutral'],
  'tool.claimed': ['副作用已登记', 'neutral'],
  'file.proposed': ['文件拟议变更已登记', 'warning'],
  'file.stale': ['文件版本已失效', 'error'],
  'file.applied': ['真实文件变更已验证', 'success'],
  'file.no-change': ['文件内容无变化', 'neutral'],
  'tool.completed': ['副作用已提交', 'success'],
  'tool.execution.started': ['本地工具开始', 'neutral'],
  'tool.execution.finished': ['本地工具结束', 'neutral'],
  'recovery.observed': ['恢复状态记录', 'neutral'],
  'recovery.retry.claimed': ['限流重试预算已领取', 'warning'],
  'recovery.retry.request': ['限流后的模型请求', 'warning'],
  'verification.declared': ['验收条件已声明', 'neutral'],
  'verification.checked': ['验收结果已记录', 'neutral'],
  'plan.updated': ['任务计划更新', 'neutral'],
  'child.created': ['子 Agent 已建立', 'neutral'],
  'job.started': ['后台任务开始', 'neutral'],
  'job.completed': ['后台任务完成', 'success'],
  'job.failed': ['后台任务失败', 'error'],
  'job.cancelled': ['后台任务取消', 'warning'],
  'job.interrupted': ['后台任务结果待核实', 'warning'],
  'reasoning.timing': ['实际推理输出', 'neutral'],
  'web.source': ['来源记录', 'neutral'],
  'web.citation': ['引用记录', 'neutral'],
  'web.fetch.attempt': ['公开网页读取尝试', 'neutral'],
}
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
const str = (value: unknown) => (typeof value === 'string' ? value : undefined)
export const activityLabels: Record<RunActivityPhase, string> = {
  waiting: '等待模型响应',
  text: '正在接收正文',
  reasoning: '正在接收模型推理',
  'tool-input': '正在生成工具参数',
  'tool-ready': '工具参数已生成，等待执行或授权',
  'tool-executing': '正在执行工具',
  'tool-finished': '工具执行已结束，等待下一阶段',
  verification: '正在验收',
  'verification-finished': '验收已结束，等待运行结果',
  repair: '发现交付缺口，正在补救',
  settling: '正在核实并保存运行结果',
}
export const recoveryLabels: Record<RecoveryCause, string> = {
  provider_headers_timeout: '连接或等待响应头超时',
  provider_first_event_timeout: '等待首个有效模型输出超时',
  provider_stream_idle_timeout: '模型流长时间无有效进展',
  provider_stream_interrupted: '模型响应流中断',
  provider_missing_finish: '模型响应流缺少结束标记',
  provider_connection: '供应商连接异常',
  provider_rate_limit: '供应商限流',
  provider_quota: '供应商配额或账单限制',
  provider_auth: '供应商身份认证或授权失败',
  provider_context: '供应商上下文空间不足',
  provider_request: '供应商拒绝请求参数',
  provider_server: '供应商服务异常',
  provider_error: '供应商拒绝',
  model_output: '模型输出格式异常',
  tool_input: '工具参数错误',
  tool_timeout: '本地工具执行超时',
  run_deadline: '累计运行时间耗尽',
  tool_error: '工具结果错误',
  child_failed: '子任务失败',
  process_exit: '进程异常退出',
  checkpoint_incomplete: '检查点不完整',
  unknown_effect: '外部效果不确定',
  approval: '等待人工审批',
  cancelled: '已取消',
  verification: '任务验收未通过',
  budget: '预算限制',
  unknown: '原因未确认',
}
const categories: Record<DeliveryCheck['category'], string> = {
  webpage: '网页',
  document: '文档',
  code: '代码',
  online: '公开来源',
}
const kinds = { artifact: '实际产物', workspace: '工作区文件', source: '实际公开来源' } as const
export function deliveryDetail(delivery: DeliveryCheck): string {
  if (delivery.category === 'online') {
    const evidence =
      delivery.sourceEvidence === 'body'
        ? '已记录实际正文读取'
        : delivery.sourceEvidence === 'citation'
          ? '已记录供应商引用关联；原文未核实'
          : delivery.sourceEvidence === 'source'
            ? '已记录实际来源；原文未核实'
            : '原文证据未确认'
    return (
      '公开来源 · ' +
      evidence +
      (delivery.outcome === 'verified'
        ? '（不证明事实真值）'
        : delivery.outcome === 'blocked'
          ? ' · 交付受阻，检查工具与权限'
          : ' · 未满足实际交付要求')
    )
  }
  return (
    categories[delivery.category] +
    ' · ' +
    (delivery.outcome === 'verified'
      ? '交付证据已核实' + (delivery.kind ? ' · ' + kinds[delivery.kind] : '')
      : delivery.outcome === 'blocked'
        ? '交付受阻，检查工具与权限'
        : '未核实实际交付')
  )
}
/** 证据验证成功且 Run 权威完成，才显示已交付；不代表动态/视觉验收。 */
export function deliveredNotice(run?: RunSummary): string {
  return run?.status === 'completed' && run.delivery?.outcome === 'verified'
    ? '已交付 · ' + deliveryDetail(run.delivery)
    : ''
}
const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? String(value) : '未知'
const time = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value) + ' ms'
    : '未知'
export function mergeRunEvents(
  old: readonly RunEvent[],
  batch: readonly RunEvent[],
  run: string
): RunEvent[] {
  const unique = new Map<number, RunEvent>()
  for (const event of [...old, ...batch]) if (event.run === run) unique.set(event.id, event)
  return [...unique.values()].sort((a, b) => a.id - b.id)
}
export function timelineItem(event: RunEvent): TimelineItem {
  const d = record(event.data)
  let [title, tone] = labels[event.type] ?? [event.type, 'neutral']
  let detail: string | undefined
  let duration: number | null | undefined
  if (event.type === 'plugin.audit') {
    const status = {
      completed: '已完成',
      awaiting: '等待授权',
      paused: '已暂停',
      reconcile: '待核实',
    }[String(d.status)]
    detail = [str(d.id), '尝试 ' + count(d.attempt), status, str(d.digest)?.slice(0, 12)]
      .filter(Boolean)
      .join(' · ')
  }
  if (event.type === 'approval.decided') {
    title = d.tool === 'ask_user' ? '用户回答已记录' : d.allow === true ? '用户批准' : '用户拒绝'
    tone = d.allow === true ? 'success' : 'warning'
  } else if (event.type === 'run.awaiting' && Array.isArray(d.approvals)) {
    detail = d.approvals
      .map((a) => str(record(a).tool))
      .filter((v): v is string => !!v)
      .map(toolLabel)
      .join(' · ')
  }
  if (event.type.startsWith('tool.') && typeof d.tool === 'string')
    detail = toolLabel(d.tool) + ' · ' + d.tool
  if (event.type === 'tool.execution.finished') {
    tone = d.status === 'completed' ? 'success' : d.status === 'failed' ? 'error' : 'warning'
    title =
      d.status === 'completed'
        ? '本地工具完成'
        : d.status === 'failed'
          ? '本地工具失败'
          : '本地工具取消'
  }
  if (event.type === 'model.started') {
    const names = Array.isArray(d.declaredTools)
      ? d.declaredTools
          .filter((v): v is string => typeof v === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(v))
          .slice(0, 64)
      : []
    const choice = { auto: '自动', none: '禁用', required: '必须调用', tool: '指定工具' }[
      String(d.toolChoice)
    ]
    detail = [
      [str(d.provider), str(d.model)].filter(Boolean).join(' / '),
      '声明工具 ' + count(d.declaredToolCount) + (names.length ? '：' + names.join('、') : ''),
      '工具选择：' + (choice ?? '未明确报告'),
    ]
      .filter(Boolean)
      .join(' · ')
  }
  if (
    event.type === 'model.finished' ||
    event.type === 'tool.execution.finished' ||
    event.type === 'reasoning.timing'
  )
    duration =
      typeof d.durationMs === 'number' && Number.isFinite(d.durationMs) && d.durationMs >= 0
        ? d.durationMs
        : null
  if (event.type === 'model.response' && Array.isArray(d.calls))
    detail = d.calls
      .map((c) => str(record(c).tool))
      .filter((v): v is string => !!v)
      .map(toolLabel)
      .join(' · ')
  if (event.type.startsWith('run.') && typeof d.reason === 'string') detail = d.reason.slice(0, 500)
  if (event.type === 'run.auto_continued' && (d.count === 1 || d.count === 2))
    detail = `第 ${d.count}/2 次 · ${d.mode === 'replan' ? '重新规划未执行任务' : '继续回答'}`
  if (event.type === 'model.finished' && typeof d.finishReason === 'string') {
    const reasons: Record<string, string> = {
      stop: '正常结束',
      length: '单次输出截断',
      'tool-calls': '工具调用',
      'content-filter': '内容过滤',
      error: '错误',
      other: '其他',
      unknown: '未知',
    }
    detail = reasons[d.finishReason] ?? '结束原因未确认'
    const provider = providerFinishReasonSchema.safeParse(d.providerFinishReason)
    if (provider.success) {
      if (provider.data === 'model_context_window_exceeded') detail = '供应商报告上下文窗口耗尽'
      detail += ' · 供应商结束码：' + (provider.data === 'unrecognized' ? '未识别' : provider.data)
    }
    if (d.finishReason === 'length' || d.finishReason === 'content-filter') tone = 'warning'
    if (d.finishReason === 'error') tone = 'error'
  }
  if (
    event.type === 'model.finished' &&
    [
      'firstEventMs',
      'firstTextMs',
      'requestedToolCount',
      'providerToolCount',
      'invalidToolCount',
    ].some((key) => key in d)
  )
    detail = [
      detail ?? '结束原因未报告',
      '首事件 ' + time(d.firstEventMs),
      '首正文 ' + time(d.firstTextMs),
      '模型请求工具 ' + count(d.requestedToolCount),
      '供应商执行工具 ' + count(d.providerToolCount),
      '无效工具 ' + count(d.invalidToolCount),
    ].join(' · ')
  if (event.type === 'context.archived') {
    const bytes =
      typeof d.bytes === 'number' &&
      Number.isSafeInteger(d.bytes) &&
      d.bytes >= 0 &&
      d.bytes <= 1_000_000
        ? d.bytes
        : undefined
    const id = typeof d.id === 'string' && /^[a-f0-9]{64}$/.test(d.id) ? d.id : undefined
    const tool =
      typeof d.tool === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(d.tool)
        ? toolLabel(d.tool)
        : '工具'
    const truncated =
      d.upstreamTruncated === 'yes' ? '是' : d.upstreamTruncated === 'no' ? '否' : '未知'
    detail = [
      tool,
      bytes === undefined ? '大小未确认' : `${Math.ceil(bytes / 1024)} KiB`,
      '上游截断：' + truncated,
      id ? '归档 ' + id.slice(0, 12) : undefined,
    ]
      .filter(Boolean)
      .join(' · ')
  }
  if (event.type === 'run.activity') {
    const observed = runActivitySchema.safeParse(d)
    if (observed.success && observed.data.run === event.run)
      detail = activityLabels[observed.data.phase]
  }
  if (event.type === 'run.completion_repair' && d.count === 1) detail = '自动补救已使用 1/1'
  if (event.type === 'run.delivery_checked') {
    const checked = deliveryCheckSchema.safeParse(d)
    if (checked.success) {
      detail = deliveryDetail(checked.data)
      tone = checked.data.outcome === 'verified' ? 'success' : 'warning'
    }
  }
  if (event.type === 'model.rejected' || event.type === 'run.paused') {
    const reason = providerPauseReasonSchema.safeParse(d.reason)
    if (reason.success) detail = recoveryLabels[reason.data]
  }

  return { event, title, tone, detail, duration }
}
