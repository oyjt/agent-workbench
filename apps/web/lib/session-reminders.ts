import type { SessionActivity, SessionActivityItem } from '@agent-workbench/protocol/run'

export type ReminderKind = 'approval' | 'completed' | 'attention'
export type SessionReminder = {
  kind: ReminderKind
  key: string
  session: string
  run: string
  job?: string
}
const active = (status: string) =>
  ['running', 'awaiting', 'paused', 'reconcile', 'interrupted'].includes(status)
function category(item: SessionActivityItem): ReminderKind | undefined {
  if (item.status === 'awaiting' && item.pendingApprovals > 0) return 'approval'
  if (
    (item.kind === 'run' && item.chatMode === 'agent' && item.status === 'completed') ||
    (item.kind === 'job' && item.status === 'succeeded')
  )
    return 'completed'
  if (['failed', 'paused', 'reconcile', 'interrupted'].includes(item.status)) return 'attention'
}
const identity = (item: SessionActivityItem) => item.kind + ':' + item.id
const keyFor = (item: SessionActivityItem) =>
  identity(item) + ':' + item.status + ':' + (item.transitionAt ?? 'observed')
function remember(seen: Set<string>, key: string) {
  seen.add(key)
  if (seen.size > 300) seen.delete(seen.values().next().value!)
}
const syntheticInterruptedJob = (item: SessionActivityItem) =>
  item.kind === 'job' && item.status === 'interrupted' && item.transitionAt === null
/** Seed without replay; only observed transitions or genuine recent state events may notify. */
export function observeSessionActivity(
  previous: SessionActivity | undefined,
  next: SessionActivity,
  seen: Set<string>,
  visibleRun?: string
): SessionReminder[] {
  if (!previous) {
    // 首次观察到的进程中断已经是当前状态；后续持久化同一状态不是新事件。
    for (const item of next.items) if (syntheticInterruptedJob(item)) remember(seen, keyFor(item))
    return []
  }
  if (next.observedAt < previous.observedAt) return []
  const old = new Map(previous.items.map((item) => [identity(item), item]))
  const reminders: SessionReminder[] = []
  for (const item of next.items) {
    const kind = category(item)
    if (!kind) continue
    const prior = old.get(identity(item))
    const changed = prior && prior.status !== item.status && active(prior.status)
    const fresh = item.transitionAt !== null && item.transitionAt > previous.observedAt
    // Older terminal items entering a capped sample cannot masquerade as new completions.
    if (!changed && !fresh) {
      if (syntheticInterruptedJob(item)) remember(seen, keyFor(item))
      continue
    }
    if (prior && prior.status === item.status && prior.transitionAt === item.transitionAt) continue
    const key = keyFor(item)
    // 全局轮询只读检测死进程，会话详情之后可能写入 interrupted 及时间戳。
    // 这是同一个后台 Job 的一次状态变化，不能产生第二条提醒；即使被采样暂时挤出也去重。
    if (
      item.kind === 'job' &&
      item.status === 'interrupted' &&
      item.transitionAt !== null &&
      ((prior && syntheticInterruptedJob(prior)) ||
        seen.has(identity(item) + ':interrupted:observed'))
    ) {
      remember(seen, key)
      continue
    }
    if (seen.has(key)) continue
    remember(seen, key)
    // 当前可见对话的普通完成已由自身 Run 展示，不重复提醒；切换后也不重放。
    // 后台 Job、其他 Run、审批及异常均继续提醒，即使当前页面正显示该会话。
    if (kind === 'completed' && item.kind === 'run' && item.id === visibleRun) continue
    reminders.push({
      kind,
      key,
      session: item.session,
      run: item.run,
      ...(item.kind === 'job' ? { job: item.id } : {}),
    })
  }
  return reminders
}
export const reminderText: Record<ReminderKind, string> = {
  approval: '有会话等待审批',
  completed: '有运行已完成',
  attention: '有会话需要核实',
}
