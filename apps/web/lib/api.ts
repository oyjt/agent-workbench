export type {
  Approval,
  Entry,
  Usage,
  Session,
  Listing,
  Settings,
} from '@agent-workbench/protocol/api'
import type { UsageMetric } from '@agent-workbench/protocol/usage'
export const paged = (url: string) => url + (url.includes('?') ? '&' : '?') + 'view=page'
export const path = (id: string) => '/api/sessions/' + encodeURIComponent(id)
export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    cache: 'no-store',
    signal,
    ...(body !== undefined
      ? {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {}),
  })
  if (!response.ok) {
    const error = (await response.json().catch(() => null)) as { error?: string } | null
    throw Error(error?.error || '操作失败（HTTP ' + response.status + '），请检查当前状态')
  }
  return (await response.json()) as T
}
const statusNames: Record<string, string> = {
  pending: '待执行',
  in_progress: '进行中',
  succeeded: '已完成',
  skipped: '已跳过',
  interrupted: '结果待核实',
  abandoned: '已放弃',
  idle: '就绪',
  readonly: '只读',
  running: '执行中',
  awaiting: '等待审批',
  paused: '已暂停',
  reconcile: '待人工核实',
  completed: '已完成',
  starting: '等待启动',
  failed: '失败',
  cancelled: '已取消',
  canceled: '已取消',
}
export const statusName = (value: string) => statusNames[value] ?? value
export const json = (value: unknown) => JSON.stringify(value, null, 2) ?? ''
export type { UsageMetric }
