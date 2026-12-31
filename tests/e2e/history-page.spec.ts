import { test, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import type { Session } from '@agent-workbench/protocol/api'
import type { RunEvent } from '@agent-workbench/protocol/run'

test('分页长历史、稳定锚点、切换还原、搜索真实旧消息与按需读取工具结果', async ({ page }) => {
  const imported = await page.request.post('/api/sessions/import?view=page', {
    data: {
      transcript: {
        version: 1,
        title: '长历史分页测试',
        messages: Array.from({ length: 120 }, (_, i) => ({
          role: i % 2 ? 'assistant' : 'user',
          text: '历史分页编号 ' + String(i).padStart(3, '0') + ' 唯一文本',
        })),
      },
    },
  })
  expect(imported.ok()).toBe(true)
  const session = (await imported.json()) as Session
  expect(session.history).toHaveLength(50)
  const id = session.id
  const initialDetails: string[] = []
  page.on('request', (req) => {
    if (req.url().includes('/api/sessions/' + id)) initialDetails.push(req.url())
  })
  await page.addInitScript((id) => localStorage.setItem('aw-session', id), id)
  await page.goto('/')
  await expect(page.getByText('历史分页编号 119 唯一文本', { exact: true })).toBeVisible()
  await expect(page.locator('#messages > article')).toHaveCount(50)
  expect(initialDetails.some((url) => url.endsWith('?view=page'))).toBe(true)
  const first = page.locator('#history-70')
  await page.evaluate(() => {
    document.getElementById('conversation')!.scrollTop = 0
  })
  const y = (await first.boundingBox())!.y
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/history-load-earlier.png' })
  }
  await page.getByRole('button', { name: '加载更早消息' }).click()
  await expect(page.locator('#messages > article')).toHaveCount(100)
  await expect.poll(async () => Math.abs((await first.boundingBox())!.y - y)).toBeLessThan(6)
  const prior = await page.evaluate(() => document.getElementById('conversation')!.scrollTop)
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/history-paged.png' })
  }
  await page.locator('#new-chat').click()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('aw-session'))).not.toBe(id)
  await page.getByRole('button', { name: '长历史分页测试', exact: true }).click()
  await expect(page.locator('#messages > article')).toHaveCount(100)
  await expect
    .poll(async () =>
      Math.abs(
        (await page.evaluate(() => document.getElementById('conversation')!.scrollTop)) - prior
      )
    )
    .toBeLessThan(8)
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: '搜索会话' }).fill('历史分页编号 004')
  await page.getByRole('option', { name: '长历史分页测试' }).click()
  await expect(page.getByText('历史分页编号 004 唯一文本', { exact: true })).toBeInViewport()
  await page.getByRole('button', { name: '跳到最新消息' }).click()
  await expect(page.getByText('历史分页编号 119 唯一文本', { exact: true })).toBeVisible()
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  await prompt.fill('历史延迟读取测试')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(prompt).toBeEnabled({ timeout: 30000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30000 })
  // 真实本地文件工具执行完毕，历史页只包含延迟引用，大结果在打开后读取。
  const calls = page
    .locator('details[data-tool-state="output-available"]')
    .filter({ hasText: '读取文件' })
  await expect(calls).toHaveCount(1)
  expect(initialDetails.filter((url) => url.includes('/history-output?'))).toHaveLength(0)
  await calls.locator('summary').click()
  await expect(calls).toContainText('真实工具输出标记')
  await expect(calls).toContainText('真实归档尾部标记')
  expect(initialDetails.filter((url) => url.includes('/history-output?'))).toHaveLength(1)
  const actual = (await (await page.request.get('/api/sessions/' + id)).json()) as Session
  expect(actual.history.length).toBeGreaterThan(120)
  const run = actual.runs?.[0]
  expect(run?.status).toBe('completed')
  const response = await page.request.get(`/api/sessions/${id}/runs/${run!.id}/events`)
  expect(response.ok()).toBe(true)
  const events = (await response.json()) as RunEvent[]
  const archived = events.filter((event) => event.type === 'context.archived')
  expect(archived).toHaveLength(1)
  expect(archived[0]?.data).toMatchObject({ tool: 'read_file', bytes: expect.any(Number) })
  expect((archived[0]!.data as { bytes: number }).bytes).toBeGreaterThan(16 * 1024)
  expect(JSON.stringify(archived)).not.toContain('真实归档尾部标记')
  await calls.locator('summary').click()
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  const archiveEvent = page.getByText('工具完整返回值已归档', { exact: true })
  await expect(archiveEvent).toHaveCount(1)
  await archiveEvent.scrollIntoViewIfNeeded()
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/runtime-c-file-archive.png' })
  }
})
