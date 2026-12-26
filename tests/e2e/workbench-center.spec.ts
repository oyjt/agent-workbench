import { test, expect } from '@playwright/test'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
test.setTimeout(90_000)

test('记忆由用户保存，跨会话复用与删除；任务中心定位待审批运行，工具耗时来自真实执行', async ({
  page,
}) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled({ timeout: 30000 })
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await page.getByRole('menuitem', { name: '记忆', exact: true }).click()
  await page.getByRole('textbox', { name: '添加记忆' }).fill('浏览器验收偏好：项目文档采用中文')
  // 输入框的 value 也可能被 getByText 命中，必须等待服务端写入及实际记忆列表。
  const saved = page.waitForResponse(
    (res) => res.request().method() === 'POST' && new URL(res.url()).pathname.endsWith('/memory')
  )
  await page.getByRole('button', { name: '保存记忆', exact: true }).click()
  expect((await saved).ok()).toBe(true)
  const memoryDialog = page.getByRole('dialog', { name: '跨会话记忆' })
  const memoryItem = memoryDialog
    .locator('p')
    .filter({ hasText: /^浏览器验收偏好：项目文档采用中文$/ })
  await expect(memoryItem).toBeVisible()
  await memoryDialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(memoryDialog).toBeHidden()
  const session = await page.evaluate(() => localStorage.getItem('aw-session'))
  await page.locator('#new-chat').click()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('aw-session'))).not.toBe(session)
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await page.getByRole('menuitem', { name: '记忆', exact: true }).click()
  await page.getByRole('textbox', { name: '搜索记忆' }).fill('浏览器验收')
  await expect(memoryItem).toBeVisible()
  await page.getByRole('button', { name: '删除记忆' }).click()
  const removed = page.waitForResponse(
    (res) =>
      res.request().method() === 'POST' &&
      /\/memory\/[^/]+\/delete$/.test(new URL(res.url()).pathname)
  )
  await page.getByRole('button', { name: '确认删除', exact: true }).click()
  expect((await removed).ok()).toBe(true)
  await expect(memoryItem).toHaveCount(0)
  await expect(page.getByText('暂无匹配记忆')).toBeVisible()
  await memoryDialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(memoryDialog).toBeHidden()
  // 真实 mock provider 流式审批；不创建新任务。
  await page.getByRole('textbox', { name: '输入消息' }).fill('需要我选择')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByText('请选择实施方案', { exact: true })).toBeVisible({ timeout: 15000 })
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeDisabled()
  const pending = await page.evaluate(() => localStorage.getItem('aw-session'))
  await page.locator('#new-chat').click()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('aw-session'))).not.toBe(pending)
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await page.getByRole('menuitem', { name: '任务中心' }).click()
  await expect(page.getByText(/待审批 1 项/).first()).toBeVisible()
  // 会话列表来自服务端任务状态，不自动恢复。
  const task = page.getByRole('dialog').getByText('需要我选择', { exact: true }).locator('../..')
  await task.getByRole('button', { name: '打开会话' }).click()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('aw-session'))).toBe(pending)
  await page.getByRole('radio', { name: '方案 B', exact: true }).check()
  await page.getByRole('button', { name: '提交回答' }).click()
  await expect(page.getByText('已选择：方案 B', { exact: true })).toBeVisible({ timeout: 15000 })
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  await page.getByRole('button', { name: 'Token 用量', exact: true }).click()
  await expect(page.getByRole('heading', { name: '工具执行耗时' })).toBeVisible()
  await expect(page.getByText('ask_user · 已完成', { exact: true })).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  await page.getByRole('button', { name: 'Token 用量', exact: true }).click()
  await expect(page.getByText('ask_user · 已完成', { exact: true })).toBeVisible()
})
