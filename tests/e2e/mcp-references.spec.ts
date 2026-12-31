import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { freshBrowserSession } from '../fixtures/browser-session.ts'

test('实际 MCP 文本资源：显式确认、随消息发送、持久化显示', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await page.getByRole('menuitem', { name: '工具管理' }).click()
  await page.getByRole('tab', { name: 'MCP', exact: true }).click()
  await expect(page.getByText('Resource · 资料', { exact: true })).toBeVisible()
  await expect(page.getByText('Prompt · review', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '引用 资料', exact: true }).click()
  const confirm = page.getByRole('group', { name: '确认 MCP 引用' })
  await expect(confirm).toContainText('不可信引用资料')
  if (process.env.AW_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.AW_SCREENSHOTS, 'extension-c-reference.png') })
  await confirm.getByRole('button', { name: '确认添加到输入框' }).click()
  await expect(page.getByRole('dialog', { name: '工具管理' })).toHaveCount(0)
  await expect(page.locator('#composer')).toContainText('资料')
  const sent = page.waitForRequest((req) => req.url().endsWith('/chat') && req.method() === 'POST')
  const response = page.waitForResponse(
    (res) => res.url().endsWith('/chat') && res.request().method() === 'POST'
  )
  await page.locator('#composer textarea').fill('引用验证')
  await page.locator('#composer textarea').press('Enter')
  expect((await sent).postDataJSON().mcpReferences).toEqual([
    {
      server: 'reference-fixture',
      kind: 'resource',
      id: expect.stringMatching(/^[a-f0-9]{64}$/),
      confirmed: true,
    },
  ])
  expect((await response).ok()).toBe(true)
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await page.reload()
  await expect(page.getByText('资料', { exact: false }).first()).toBeVisible()
})
