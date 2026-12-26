import { it, expect } from 'vitest'
import { observeTaskPulse } from '../apps/web/lib/task-reminders.ts'
import type { TaskPulse, TaskPulseItem } from '@agent-workbench/protocol/run'
const item = (
  id: string,
  status: string,
  transitionAt: number | null,
  kind: TaskPulseItem['kind'] = 'run'
): TaskPulseItem => ({
  id,
  kind,
  status,
  updatedAt: 250,
  transitionAt,
  pendingApprovals: status === 'awaiting' ? 1 : 0,
})
const pulse = (observedAt: number, items: TaskPulseItem[]): TaskPulse => ({
  observedAt,
  items,
  truncated: false,
  counts: { running: 0, approval: 0, attention: 0, finished: 0 },
})
it('仅真实状态变化提醒：首屏/历史重新进入采样不重放，过期响应及重复事件拒绝', () => {
  const seen = new Set<string>()
  const old = pulse(100, [item('old', 'completed', 10), item('run', 'running', null)])
  expect(observeTaskPulse(undefined, old, seen)).toEqual([])
  const awaiting = pulse(200, [
    item('old', 'completed', 10),
    item('run', 'awaiting', 150),
    item('historical', 'completed', 50),
  ])
  expect(observeTaskPulse(old, awaiting, seen).map((r) => r.kind)).toEqual(['approval'])
  expect(observeTaskPulse(old, awaiting, seen)).toEqual([])
  const done = pulse(300, [
    item('run', 'completed', 230),
    item('job', 'failed', 260, 'job'),
    item('old', 'completed', 10),
  ])
  expect(observeTaskPulse(awaiting, done, seen).map((r) => r.kind)).toEqual([
    'completed',
    'attention',
  ])
  expect(observeTaskPulse(done, awaiting, seen)).toEqual([])
  expect(observeTaskPulse(undefined, done, new Set())).toEqual([])
})
