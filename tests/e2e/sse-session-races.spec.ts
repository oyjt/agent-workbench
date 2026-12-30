import { test, expect, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Session } from '@agent-workbench/protocol/api'
import { freshBrowserSession } from '../fixtures/browser-session.ts'

async function screenshot(page: Page, name: string) {
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: join(process.env.AW_SCREENSHOTS, name + '.png') })
  }
}

test('跨标签页真实 Run 完成后，迟到的运行中快照不能覆盖权威完成状态', async ({ page, context }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const id = (await page.evaluate(() => localStorage.getItem('aw-session')))!
  const endpoint = '/api/sessions/' + id + '?view=page'
  const accepted = page.waitForResponse((r) => r.url().endsWith('/chat') && r.ok())
  await page.getByRole('textbox', { name: '输入消息' }).fill('停止测试：跨标签页迟到快照')
  await page.getByRole('button', { name: '发送消息' }).click()
  const run = (await accepted).headers()['x-workbench-run-id']
  expect(run).toBeTruthy()
  const observer = await context.newPage()
  const release = Promise.withResolvers<void>()
  const captured = Promise.withResolvers<Session>()
  let count = 0
  try {
    await observer.route('**' + endpoint, async (route) => {
      if (++count !== 2) return route.continue()
      const response = await route.fetch()
      captured.resolve((await response.json()) as Session)
      await release.promise
      await route.fulfill({ response })
    })
    await observer.goto('/')
    await expect(observer.locator('#send')).toHaveAccessibleName('停止')
    expect((await captured.promise).state).toMatchObject({ id: run, status: 'running' })
    await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 20000 })
    await expect(observer.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 20000 })
    const lateResponse = observer.waitForResponse(async (r) => {
      if (!r.url().endsWith(endpoint)) return false
      return ((await r.json()) as Session).state.status === 'running'
    })
    release.resolve()
    await lateResponse
    // 等待真实浏览器处理迟到响应，而非通过更晚一次轮询掩盖回退。
    await observer.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done()))
        )
    )
    await expect(observer.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 500 })
    const snapshot = (await (await page.request.get(endpoint)).json()) as Session
    expect(snapshot.runs?.[0]).toMatchObject({ id: run, status: 'completed' })
    await expect(
      observer.locator('[data-role=user]').filter({ hasText: '跨标签页迟到快照' })
    ).toHaveCount(1)
    await screenshot(observer, 'runtime-a-late-poll-completed')
  } finally {
    release.resolve()
    await observer.close()
  }
})

test('会话选择的迟到响应不会把已启动 Run 的流式消息显示到其他会话', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const own = (await page.evaluate(() => localStorage.getItem('aw-session')))!
  const created = await page.request.post('/api/sessions', { data: { profile: 'browser' } })
  expect(created.ok()).toBe(true)
  const other = (await created.json()) as Session
  expect(
    (
      await page.request.post(`/api/sessions/${other.id}/metadata`, {
        data: { title: '迟到选择目标' },
      })
    ).ok()
  ).toBe(true)
  await page.reload()
  const endpoint = `/api/sessions/${other.id}?view=page`
  const release = Promise.withResolvers<void>()
  const captured = Promise.withResolvers<void>()
  try {
    await page.route('**' + endpoint, async (route) => {
      const response = await route.fetch()
      captured.resolve()
      await release.promise
      await route.fulfill({ response })
    })
    await page.getByRole('button', { name: '迟到选择目标', exact: true }).click()
    await captured.promise
    expect(await page.evaluate(() => localStorage.getItem('aw-session'))).toBe(own)
    await page.getByRole('textbox', { name: '输入消息' }).fill('停止测试：原会话所有权')
    const accepted = page.waitForResponse(
      (response) => response.url().endsWith(`/api/sessions/${own}/chat`) && response.ok()
    )
    await page.getByRole('button', { name: '发送消息' }).click()
    const run = (await accepted).headers()['x-workbench-run-id']
    const returned = page.waitForResponse((response) => response.url().endsWith(endpoint))
    release.resolve()
    await returned
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done()))
        )
    )
    expect(await page.evaluate(() => localStorage.getItem('aw-session'))).toBe(own)
    await expect(page.locator('[data-role=user]').filter({ hasText: '原会话所有权' })).toHaveCount(
      1
    )
    await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 20000 })
    const original = (await (await page.request.get(`/api/sessions/${own}`)).json()) as Session
    const unrelated = (await (
      await page.request.get(`/api/sessions/${other.id}`)
    ).json()) as Session
    expect(original.runs?.[0]).toMatchObject({ id: run, status: 'completed' })
    expect(unrelated.runs).toHaveLength(0)
    expect(unrelated.history).toHaveLength(0)
    await screenshot(page, 'runtime-a-session-ownership')
  } finally {
    release.resolve()
    await page.unroute('**' + endpoint)
  }
})

test('已接受的 SSE 缺失结束帧时恢复真实历史，不重复正文或自动发送待发消息', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const id = (await page.evaluate(() => localStorage.getItem('aw-session')))!
  const chat = `**/api/sessions/${id}/chat`
  let posts = 0
  await page.route(chat, async (route) => {
    if (++posts !== 1) return route.continue()
    const response = await route.fetch()
    expect(response.ok()).toBe(true)
    expect(response.headers()['x-workbench-run-id']).toBeTruthy()
    const body = await response.text()
    // 使用实际本地服务器的 SSE 正文，只在传输边界丢弃真实 finish 和 DONE。
    const finish = body.indexOf('data: {"type":"finish",')
    expect(finish).toBeGreaterThan(0)
    const headers = response.headers()
    delete headers['content-length']
    await route.fulfill({ response, headers, body: body.slice(0, finish) })
  })
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  await prompt.fill('队列慢请求：断线恢复正文')
  await page.getByRole('button', { name: '发送消息' }).click()
  await prompt.fill('断线后待人工发送')
  await page.getByRole('button', { name: '发送补充消息' }).click()
  const queue = page.getByRole('region', { name: '待发送队列' })
  await expect(queue).toContainText('已暂停自动发送', { timeout: 20000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await expect(page.locator('[data-role=user]').filter({ hasText: '断线恢复正文' })).toHaveCount(1)
  const before = (await (await page.request.get(`/api/sessions/${id}`)).json()) as Session
  expect(before.runs).toHaveLength(1)
  expect(before.runs?.[0]?.status).toBe('completed')
  expect(posts).toBe(1)
  const answer = before.history.findLast((entry) => entry.role === 'assistant')?.text
  expect(answer).toBeTruthy()
  await expect(page.getByText(answer!, { exact: true })).toHaveCount(1)
  await screenshot(page, 'runtime-a-sse-truncated-queue-paused')
  await page.reload()
  await expect(page.getByText(answer!, { exact: true })).toHaveCount(1)
  expect(posts).toBe(1)
  await screenshot(page, 'runtime-a-sse-authoritative-reload')
})
