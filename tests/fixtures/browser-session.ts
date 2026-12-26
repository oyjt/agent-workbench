import { expect, type Page } from '@playwright/test'

/** 浏览器 context 隔离 Cookie/localStorage，但测试服务共享 SQLite；独立验证前新建实际会话。 */
export async function freshBrowserSession(page: Page) {
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled({ timeout: 30000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30000 })
  const previous = await page.evaluate(() => localStorage.getItem('aw-session'))
  await page.locator('#new-chat').click()
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('aw-session')))
    .not.toBe(previous)
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
}
