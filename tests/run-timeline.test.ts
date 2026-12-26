import { expect, it } from 'vitest'
import { mergeRunEvents, timelineItem } from '../apps/web/lib/run-timeline.ts'
import type { RunEvent } from '@agent-workbench/protocol/run'
const e = (id: number, type: string, data: unknown = {}, run = 'r'): RunEvent => ({
  id,
  run,
  type,
  data,
  createdAt: id,
})
it('按权威事件ID去重、排序并排除其他运行', () => {
  expect(
    mergeRunEvents(
      [e(2, 'run.started')],
      [e(2, 'run.started'), e(1, 'model.started'), e(3, 'run.completed', {}, 'other')],
      'r'
    ).map((x) => x.id)
  ).toEqual([1, 2])
})
it('拒绝、执行失败与未知耗时如实展示；未知事件保留原类型', () => {
  expect(
    timelineItem(e(1, 'approval.decided', { allow: false, tool: 'replace_text' }))
  ).toMatchObject({ title: '用户拒绝', tone: 'warning' })
  expect(
    timelineItem(e(2, 'tool.execution.finished', { tool: 'read_file', status: 'failed' }))
  ).toMatchObject({ tone: 'error', duration: null })
  expect(timelineItem(e(3, 'model.finished', { durationMs: 23 }))).toMatchObject({ duration: 23 })
  expect(timelineItem(e(4, 'future.event')).title).toBe('future.event')
})
