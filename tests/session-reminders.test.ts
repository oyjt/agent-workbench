import { it, expect } from 'vitest'
import { observeSessionActivity } from '../apps/web/lib/session-reminders.ts'
import type { SessionActivity, SessionActivityItem } from '@agent-workbench/protocol/run'
const item = (
  id: string,
  status: string,
  transitionAt: number | null,
  kind: SessionActivityItem['kind'] = 'run'
): SessionActivityItem => ({
  id,
  session: 'session-' + id,
  run: 'run-' + id,
  chatMode: 'agent',
  kind,
  status,
  updatedAt: 250,
  transitionAt,
  pendingApprovals: status === 'awaiting' ? 1 : 0,
})
const pulse = (observedAt: number, items: SessionActivityItem[]): SessionActivity => ({
  observedAt,
  items,
  truncated: false,
  sessions: {},
})
it('仅真实状态变化提醒：首屏/历史重新进入采样不重放，过期响应及重复事件拒绝', () => {
  const seen = new Set<string>()
  const old = pulse(100, [item('old', 'completed', 10), item('run', 'running', null)])
  expect(observeSessionActivity(undefined, old, seen)).toEqual([])
  const awaiting = pulse(200, [
    item('old', 'completed', 10),
    item('run', 'awaiting', 150),
    item('historical', 'completed', 50),
  ])
  expect(observeSessionActivity(old, awaiting, seen).map((r) => r.kind)).toEqual(['approval'])
  expect(observeSessionActivity(old, awaiting, seen)).toEqual([])
  const done = pulse(300, [
    item('run', 'completed', 230),
    item('job', 'failed', 260, 'job'),
    item('old', 'completed', 10),
  ])
  expect(observeSessionActivity(awaiting, done, seen).map((r) => r.kind)).toEqual([
    'completed',
    'attention',
  ])
  expect(observeSessionActivity(done, awaiting, seen)).toEqual([])
  expect(observeSessionActivity(undefined, done, new Set())).toEqual([])
})

it('死后台进程先由只读轮询发现，再由会话详情持久化中断，不重复提醒', () => {
  const seen = new Set<string>()
  const running = pulse(100, [item('job', 'running', null, 'job')])
  const detected = pulse(200, [item('job', 'interrupted', null, 'job')])
  const persisted = pulse(300, [item('job', 'interrupted', 250, 'job')])
  expect(observeSessionActivity(running, detected, seen).map((r) => r.kind)).toEqual(['attention'])
  expect(observeSessionActivity(detected, persisted, seen)).toEqual([])
  // 即使上限导致 Job 暂时不在采样中，也不能重发之前已检测的中断。
  expect(observeSessionActivity(pulse(220, []), persisted, seen)).toEqual([])
  const seeded = new Set<string>()
  expect(observeSessionActivity(undefined, detected, seeded)).toEqual([])
  expect(observeSessionActivity(pulse(220, []), persisted, seeded)).toEqual([])
  const entered = new Set<string>()
  expect(observeSessionActivity(pulse(100, []), detected, entered)).toEqual([])
  expect(observeSessionActivity(pulse(220, []), persisted, entered)).toEqual([])
  // 同一个 run 恢复后产生真实的新审批事件，仍须通知；不能按状态永久去重。
  const a = pulse(110, [item('run', 'awaiting', 105)])
  const r = pulse(200, [item('run', 'running', null)])
  const b = pulse(300, [item('run', 'awaiting', 250)])
  const approvalSeen = new Set<string>()
  expect(observeSessionActivity(pulse(100, []), a, approvalSeen).map((v) => v.kind)).toEqual([
    'approval',
  ])
  expect(observeSessionActivity(r, b, approvalSeen).map((v) => v.kind)).toEqual(['approval'])
})

it('当前可见 Run 的普通完成仅观察去重，其他 Run、后台命令、审批和异常仍提醒', () => {
  const seen = new Set<string>()
  const old = pulse(100, [item('current', 'running', null)])
  const done = pulse(200, [
    item('current', 'completed', 150),
    item('different', 'completed', 151),
    item('current', 'succeeded', 152, 'job'),
    item('approval', 'awaiting', 153),
    item('attention', 'reconcile', 154),
  ])
  const changes = observeSessionActivity(old, done, seen, 'current')
  expect(changes).toEqual([
    {
      kind: 'completed',
      key: 'run:different:completed:151',
      session: 'session-different',
      run: 'run-different',
    },
    {
      kind: 'completed',
      key: 'job:current:succeeded:152',
      session: 'session-current',
      run: 'run-current',
      job: 'current',
    },
    {
      kind: 'approval',
      key: 'run:approval:awaiting:153',
      session: 'session-approval',
      run: 'run-approval',
    },
    {
      kind: 'attention',
      key: 'run:attention:reconcile:154',
      session: 'session-attention',
      run: 'run-attention',
    },
  ])
  expect(observeSessionActivity(old, done, seen, undefined)).toEqual([])
  // 页面隐藏或无法确认当前 Run 时不得过滤；审批/需核实也不依赖完成抑制条件。
  expect(observeSessionActivity(old, done, new Set()).map((change) => change.kind)).toEqual([
    'completed',
    'completed',
    'completed',
    'approval',
    'attention',
  ])
  expect(
    observeSessionActivity(
      old,
      pulse(300, [item('current', 'awaiting', 250)]),
      new Set(),
      'current'
    ).map((change) => change.kind)
  ).toEqual(['approval'])
  expect(
    observeSessionActivity(
      old,
      pulse(300, [item('current', 'reconcile', 250)]),
      new Set(),
      'current'
    ).map((change) => change.kind)
  ).toEqual(['attention'])
})

it('普通对话完成（包括其它会话）不提醒，未知模式也不猜测', () => {
  const old = pulse(100, [])
  const done = pulse(200, [
    { ...item('chat', 'completed', 150), chatMode: 'chat' },
    { ...item('unknown', 'completed', 151), chatMode: undefined },
  ])
  expect(observeSessionActivity(old, done, new Set())).toEqual([])
})
