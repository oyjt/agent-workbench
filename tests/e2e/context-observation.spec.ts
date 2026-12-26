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
})
