import { chooseOption } from '../fixtures/select-field.ts'
import { test, expect } from '@playwright/test'
import { freshBrowserSession } from '../fixtures/browser-session.ts'

test('模型选择器搜索与能力、普通对话实际推理、刷新后的折叠和自动续接', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await page.getByLabel('新会话配置').click()
  await page.getByRole('textbox', { name: '搜索模型' }).fill('browser-mock')
  await page.getByRole('combobox', { name: '新会话模型' }).click()
  await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(page.getByLabel('模型能力')).toContainText('推理档位')
  await page.getByLabel('新会话配置').click()
  await chooseOption(page.getByRole('combobox', { name: '对话模式' }), 'chat')
  await chooseOption(page.getByRole('combobox', { name: '深度思考' }), 'high')
  await page.getByRole('textbox', { name: '输入消息' }).fill('思考测试 工具')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled({ timeout: 30000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30000 })
  await expect(page.locator('[data-role=reasoning] summary')).toContainText(/思考过程 · \d+\.\d 秒/)
  await page.locator('[data-role=reasoning] summary').click()
  await expect(page.getByText('实际 SDK 推理输出', { exact: true })).toBeVisible()
  await expect(
    page.getByRole('region', { name: '工具审批：replace_text', exact: true })
  ).toHaveCount(0)
  await page.reload()
  await expect(page.locator('[data-role=reasoning] summary')).toContainText(/思考过程 · \d+\.\d 秒/)
  await page.getByRole('textbox', { name: '输入消息' }).fill('截断测试 慢续接')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByText('前半部分', { exact: true })).toBeVisible()
  await expect(page.locator('#notice')).toHaveText('达到单次输出上限，自动续接中（1/2）')
  await expect(page.getByRole('button', { name: '停止', exact: true })).toBeEnabled()
  await expect(page.getByText('前半部分', { exact: true })).toHaveCount(1)
  await expect(page.getByText('后半部分已继续', { exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await page.reload()
  await expect(page.getByText('前半部分', { exact: true })).toBeVisible()
  await expect(page.getByText('后半部分已继续', { exact: true })).toHaveCount(1)
  await expect(page.getByText('前半部分', { exact: true })).toHaveCount(1)
  await expect(page.locator('[data-role=user]').filter({ hasText: '截断测试 慢续接' })).toHaveCount(
    1
  )
  await expect(page.getByText('[Workbench 续写]', { exact: false })).toHaveCount(0)
})

test('回答版本切换保留原会话与独立的新分支；小屏工具入口不溢出', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await page.getByRole('textbox', { name: '输入消息' }).fill('回答版本测试')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  const original = await page.locator('[data-role=assistant] .aw-message-text').innerText()
  const rootId = await page.evaluate(() => localStorage.getItem('aw-session'))
  await page.getByRole('button', { name: '在新分支重新生成' }).click()
  await expect(page.getByLabel('回答版本', { exact: true })).toContainText('2/2', {
    timeout: 30000,
  })
  const childId = await page.evaluate(() => localStorage.getItem('aw-session'))
  expect(childId).not.toBe(rootId)
  await page.getByRole('button', { name: '上一版本' }).click()
  await expect(page.locator('[data-role=assistant] .aw-message-text')).toHaveText(original)
  await page.getByRole('button', { name: '下一版本' }).click()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('aw-session'))).toBe(childId)
  await page.getByRole('button', { name: '在新分支重新生成' }).click()
  await expect(page.getByLabel('回答版本', { exact: true })).toContainText('3/3', {
    timeout: 30000,
  })
  await page.reload()
  await expect(page.getByLabel('回答版本', { exact: true })).toContainText('3/3', {
    timeout: 30000,
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await expect(page.getByRole('menuitem', { name: '添加附件' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
