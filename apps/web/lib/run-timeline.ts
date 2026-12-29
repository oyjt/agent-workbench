import type { RunEvent } from '@agent-workbench/protocol/run'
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
  'run.failed': ['运行失败', 'error'],
  'run.paused': ['运行暂停', 'warning'],
  'run.auto_continued': ['达到单次输出上限，自动续接', 'warning'],
  'run.reconcile': ['结果待核实，禁止自动重放', 'warning'],
  'run.abandoned': ['用户放弃运行', 'warning'],
  'run.cancelled': ['运行取消', 'warning'],
  'model.started': ['模型调用开始', 'neutral'],
  'model.finished': ['模型调用结束', 'success'],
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
  if (event.type === 'model.started')
    detail = [str(d.provider), str(d.model)].filter(Boolean).join(' / ')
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
    if (d.finishReason === 'length') tone = 'warning'
  }
  if (event.type === 'model.rejected' && d.reason === 'provider_rate_limit') detail = '供应商限流'

  return { event, title, tone, detail, duration }
}
