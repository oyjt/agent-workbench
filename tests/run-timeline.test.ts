import { expect, it } from 'vitest'
import { deliveredNotice, mergeRunEvents, timelineItem } from '../apps/web/lib/run-timeline.ts'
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

it('模型请求、首输出、实际工具执行和交付检查分开，未知指标不推测', () => {
  const started = timelineItem(
    e(1, 'model.started', { declaredToolCount: 0, declaredTools: [], toolChoice: 'none' })
  )
  expect(started.detail).toContain('声明工具 0')
  expect(started.detail).toContain('工具选择：禁用')
  expect(timelineItem(e(2, 'model.started')).detail).toContain('声明工具 未知')
  const finished = timelineItem(
    e(3, 'model.finished', {
      finishReason: 'stop',
      firstEventMs: 34,
      firstTextMs: null,
      requestedToolCount: 2,
      providerToolCount: 1,
      invalidToolCount: 1,
    })
  )
  expect(finished.detail).toContain(
    '首事件 34 ms · 首正文 未知 · 模型请求工具 2 · 供应商执行工具 1 · 无效工具 1'
  )
  expect(
    timelineItem(e(4, 'tool.execution.finished', { tool: 'artifact_create', status: 'failed' }))
  ).toMatchObject({ title: '本地工具失败', tone: 'error' })
  expect(
    timelineItem(e(5, 'run.completion_repair', { count: 1, mode: 'replan' })).detail
  ).toContain('1/1')
  expect(timelineItem(e(6, 'run.activity', { run: 'r', phase: 'tool-input', at: 1 })).detail).toBe(
    '正在生成工具参数'
  )
  expect(
    timelineItem(e(7, 'run.activity', { run: 'other', phase: 'tool-input', at: 1 })).detail
  ).toBeUndefined()
  expect(
    timelineItem(e(8, 'run.delivery_checked', { category: 'webpage', outcome: 'missing' }))
  ).toMatchObject({ tone: 'warning', detail: '网页 · 未核实实际交付' })
  expect(
    timelineItem(e(9, 'run.delivery_checked', { category: 'webpage', outcome: 'blocked' })).detail
  ).toContain('交付受阻')
  const run = {
    id: 'r',
    session: 's',
    status: 'completed',
    attempts: 1,
    createdAt: 0,
    updatedAt: 1,
    plan: [],
  }
  expect(deliveredNotice(run)).toBe('')
  const delivery = { category: 'webpage', outcome: 'verified', kind: 'artifact' } as const
  expect(deliveredNotice({ ...run, delivery, status: 'paused' })).toBe('')
  expect(deliveredNotice({ ...run, delivery })).toBe('已交付 · 网页 · 交付证据已核实 · 实际产物')
})
