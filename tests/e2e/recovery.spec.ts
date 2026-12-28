import { test, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { freshBrowserSession } from '../fixtures/browser-session.ts'

test('真实 HTTP 限流暂停，恢复状态在运行面板可审查且刷新保留', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await page.getByRole('textbox', { name: '输入消息' }).fill('恢复限流测试')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('button', { name: '恢复', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  const recovery = page.getByRole('region', { name: '安全恢复' })
  await expect(recovery).toContainText('供应商限流')
  await expect(recovery).toContainText('等待处理')
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/v11-b-recovery.png' })
  }
  await page.reload()
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  await expect(recovery).toContainText('供应商限流')
  // 此测试的独立合成 Run 保持暂停供验收；显式放弃后才交给共享测试工作区。
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '放弃', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
})
