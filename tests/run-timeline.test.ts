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

it('实际续接与模型结束分类在原运行时间线呈现，不显示未经确认原因', () => {
  expect(
    timelineItem(e(1, 'run.auto_continued', { count: 1, mode: 'answer', reason: 'length' }))
  ).toMatchObject({
    title: '达到单次输出上限，自动续接',
    detail: '第 1/2 次 · 继续回答',
    tone: 'warning',
  })
  expect(timelineItem(e(2, 'model.finished', { finishReason: 'length' }))).toMatchObject({
    detail: '单次输出截断',
    tone: 'warning',
  })
  expect(timelineItem(e(3, 'model.rejected', { reason: 'provider_rate_limit' }))).toMatchObject({
    detail: '供应商限流',
  })
  expect(timelineItem(e(4, 'tool.checkpoint'))).toMatchObject({ title: '工具检查点' })
  expect(timelineItem(e(5, 'model.finished', { finishReason: 'private-error' }))).toMatchObject({
    detail: '结束原因未确认',
  })
})
