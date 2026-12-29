import { chooseOption } from '../fixtures/select-field.ts'
import { test, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { freshBrowserSession } from '../fixtures/browser-session.ts'

test('任务验收由真实工作区证据产生，并在运行面板刷新后保留', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await chooseOption(page.getByRole('combobox', { name: '对话模式' }), 'agent')
  await page.getByRole('textbox', { name: '输入消息' }).fill('验收执行计划')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  const verification = page.getByRole('region', { name: '任务验收' })
  await expect(verification).toContainText('全部通过')
  await expect(verification).toContainText('真实文件 SHA-256')
  await expect(verification).toContainText('验证 2 次')
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/v11-a-verification.png' })
  }
  await page.reload()
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  await expect(verification).toContainText('全部通过')
})
