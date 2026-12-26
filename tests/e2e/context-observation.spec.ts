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

for (const config of [
  { profile: 'tiny-window', name: '超出窗口', screenshot: 'v09-context-overlimit' },
  { profile: 'unknown-window', name: '未知窗口', screenshot: 'v09-context-unknown' },
])
  test('真实请求上下文 ' + config.name, async ({ page }) => {
    const response = await page.request.post('/api/sessions?view=page', {
      data: { profile: config.profile },
    })
    expect(response.ok()).toBe(true)
    const session = (await response.json()) as { id: string }
    await page.addInitScript((id) => localStorage.setItem('aw-session', id), session.id)
    await page.goto('/')
    await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
    await page.getByRole('textbox', { name: '输入消息' }).fill('回答版本测试')
    await page.getByRole('button', { name: '发送消息' }).click()
    await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
    const ring = page.getByRole('button', { name: /最近请求估算上下文/ })
    if (config.profile === 'tiny-window') {
      await expect(ring).toHaveAccessibleName(/超出窗口/)
      await ring.click()
      await expect(page.getByRole('region', { name: '最近请求上下文' })).toContainText(
        '已超出配置窗口'
      )
    } else {
      await expect(ring).toHaveCount(0)
      await page.getByRole('button', { name: '运行详情', exact: true }).click()
      await page.getByRole('button', { name: '上下文', exact: true }).click()
      await expect(page.getByRole('region', { name: '最近请求上下文' })).toContainText(
        '/ 未知 Token'
      )
    }
    if (process.env.AW_SCREENSHOTS) {
      mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
      await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/' + config.screenshot + '.png' })
    }
  })
