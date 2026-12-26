import type { TaskPulse, TaskPulseItem } from '@agent-workbench/protocol/run'

export type ReminderKind = 'approval' | 'completed' | 'attention'
export type TaskReminder = { kind: ReminderKind; key: string }
const active = (status: string) =>
  ['running', 'awaiting', 'paused', 'reconcile', 'interrupted'].includes(status)
function category(item: TaskPulseItem): ReminderKind | undefined {
  if (item.status === 'awaiting' && item.pendingApprovals > 0) return 'approval'
  if (item.status === 'completed' || item.status === 'succeeded') return 'completed'
  if (['failed', 'paused', 'reconcile', 'interrupted'].includes(item.status)) return 'attention'
}
const identity = (item: TaskPulseItem) => item.kind + ':' + item.id
/** Seed without replay; only observed transitions or genuine recent state events may notify. */
export function observeTaskPulse(
  previous: TaskPulse | undefined,
  next: TaskPulse,
  seen: Set<string>
): TaskReminder[] {
  if (!previous || next.observedAt < previous.observedAt) return []
  const old = new Map(previous.items.map((item) => [identity(item), item]))
  const reminders: TaskReminder[] = []
  for (const item of next.items) {
    const kind = category(item)
    if (!kind) continue
    const prior = old.get(identity(item))
    const changed = prior && prior.status !== item.status && active(prior.status)
    const fresh = item.transitionAt !== null && item.transitionAt > previous.observedAt
    // Older terminal items entering a capped sample cannot masquerade as new completions.
    if (!changed && !fresh) continue
    if (prior && prior.status === item.status && prior.transitionAt === item.transitionAt) continue
    const key = identity(item) + ':' + item.status + ':' + (item.transitionAt ?? 'observed')
    if (seen.has(key)) continue
    seen.add(key)
    reminders.push({ kind, key })
    if (seen.size > 300) seen.delete(seen.values().next().value!)
  }
  return reminders
}
export const reminderText: Record<ReminderKind, string> = {
  approval: '有任务等待审批',
  completed: '有任务已完成',
  attention: '有任务需要核实',
}
