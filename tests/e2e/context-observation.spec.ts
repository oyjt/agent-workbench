import { test, expect } from '@playwright/test'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
import { mkdirSync } from 'node:fs'
test('真实单次请求估算与供应商实际Token分离；空会话、刷新及历史切换', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await expect(page.getByRole('button', { name: /最近请求估算上下文/ })).toHaveCount(0)
  await page.getByRole('textbox', { name: '输入消息' }).fill('回答版本测试')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  const ring = page.getByRole('button', { name: /最近请求估算上下文/ })
  await expect(ring).toBeVisible()
  await ring.click()
  await expect(page.getByRole('region', { name: '最近请求上下文' })).toContainText(
    '同一次调用 · 供应商返回'
  )
  await expect(page.getByRole('region', { name: '最近请求上下文' })).toContainText(
    '本地估算输入 / 模型窗口'
  )
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/v09-context.png' })
  }
  await page.reload()
  await expect(ring).toBeVisible()
  await freshBrowserSession(page)
  await expect(ring).toHaveCount(0)
  const response = await page.request.post('/api/sessions?view=page', {
    data: { profile: 'tiny-window' },
  })
  expect(response.ok()).toBe(true)
  const { id } = await response.json()
  await page.evaluate((session: string) => localStorage.setItem('aw-session', session), id)
  await page.reload()
  await page.getByRole('textbox', { name: '输入消息' }).fill('回答版本测试')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('#notice')).toContainText('上下文空间不足')
  const paused = await (await page.request.get('/api/sessions/' + id)).json()
  expect(paused.state).toMatchObject({ status: 'paused', budgetReason: 'budget-context' })
  expect(paused.usage.calls).toHaveLength(0)
  await expect(ring).toHaveCount(0)
  await page.reload()
  await expect(page.locator('#notice')).toContainText('上下文空间不足')
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '放弃', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
})

test('手动压缩经确认真实归档，原始历史与供应商统计不变', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  await prompt.fill('历史延迟读取测试')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(prompt).toBeEnabled({ timeout: 30000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30000 })
  const id = await page.evaluate(() => localStorage.getItem('aw-session'))
  const before = await (await page.request.get('/api/sessions/' + id)).json()
  expect(before.usage.compactions).toHaveLength(0)
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await page.getByRole('button', { name: '压缩', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '压缩上下文？' })).toBeVisible()
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/compact-confirm.png' })
  }
  await page.getByRole('button', { name: '确认压缩' }).click()
  await expect(page.getByText('压缩成功 · 手动')).toBeVisible()
  const after = await (await page.request.get('/api/sessions/' + id)).json()
  expect(after.history).toEqual(before.history)
  expect(after.runs).toEqual(before.runs)
  expect(after.usage.session).toEqual(before.usage.session)
  expect(after.usage.compactions[0].afterChars).toBeLessThan(after.usage.compactions[0].beforeChars)
  if (process.env.AW_SCREENSHOTS)
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/compact-result.png' })
  await page.reload()
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await expect(page.getByText('压缩成功 · 手动')).toBeVisible()
})
