import { expect, it } from 'vitest'
import { mergeRunEvents } from '../apps/web/lib/run-timeline.ts'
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
