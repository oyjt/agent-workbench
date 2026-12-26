import { test, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
test('真实创建文件：审批前拟议 Unified Diff、实际写入后的文件变更与刷新隔离', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await page.getByRole('textbox', { name: '输入消息' }).fill('真实变更测试')
  await page.getByRole('button', { name: '发送消息' }).click()
  const approval = page.getByRole('region', { name: '工具审批：create_file' })
  await expect(approval).toBeVisible()
  await expect(approval).toContainText('拟议变更 · 未写入')
  await approval.getByText('查看拟议 Unified Diff').click()
  await expect(approval).toContainText('+first line')
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/file-change-proposed.png' })
  }
  await approval.getByRole('button', { name: '批准' }).click()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await page.getByRole('button', { name: '会话产物' }).click()
  const changes = page.getByRole('region', { name: '文件变更' })
  await expect(changes).toContainText('实际变更 · 已验证')
  await changes.getByText(/file-diff-fixture-\d+\.txt/).click()
  await expect(changes).toContainText('+second line')
  if (process.env.AW_SCREENSHOTS)
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/file-change-applied.png' })
  await page.reload()
  await page.getByRole('button', { name: '会话产物' }).click()
  await expect(changes).toContainText('实际变更 · 已验证')
})
