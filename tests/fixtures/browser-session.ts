import { expect, type Page } from '@playwright/test'

/** 浏览器 context 隔离 Cookie/localStorage，但测试服务共享 SQLite；独立验证前新建实际会话。 */
export async function freshBrowserSession(page: Page) {
  // 首次载入可能选中之前测试故意保留的待审批会话，不必替其他会话批准。
  await expect(page.locator('#new-chat')).toBeEnabled({ timeout: 30000 })
  const previous = await page.evaluate(() => localStorage.getItem('aw-session'))
  await page.locator('#new-chat').click()
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('aw-session')))
    .not.toBe(previous)
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
}
