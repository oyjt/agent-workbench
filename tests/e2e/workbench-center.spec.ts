import { join } from 'node:path'
import { test, expect } from '@playwright/test'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
test.setTimeout(90_000)

test('记忆明确确认、取消不写入、编辑版本与真实来源、跨会话搜索及删除', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await page.getByRole('menuitem', { name: '记忆', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '跨会话记忆' })
  await dialog.getByRole('textbox', { name: '添加记忆' }).fill('P1 编辑之前')
  await dialog.getByRole('button', { name: '保存记忆', exact: true }).click()
  await expect(dialog.getByRole('region', { name: '确认记忆保存' })).toBeVisible()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(dialog.locator('p').filter({ hasText: /^P1 编辑之前$/ })).toHaveCount(0)
  await dialog.getByRole('button', { name: '保存记忆', exact: true }).click()
  await dialog.getByRole('button', { name: '确认保存', exact: true }).click()
  const row = dialog
    .locator('div.rounded-lg.border.p-3')
    .filter({ has: page.locator('p').filter({ hasText: /^P1 编辑之前$/ }) })
  await expect(row).toBeVisible()
  await expect(row.getByText(/来源：用户手动保存/)).toBeVisible()
  await expect(row.getByText(/作用域：相同冻结配置 · v1/)).toBeVisible()
  await row.getByRole('button', { name: '编辑这条记忆' }).click()
  await dialog.getByRole('textbox', { name: '编辑记忆' }).fill('P1 编辑之后')
  await dialog.getByRole('button', { name: '保存修改' }).click()
  if (process.env.AW_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.AW_SCREENSHOTS, 'p1-d-memory-confirm.png') })
  const editedResponse = page.waitForResponse(
    (res) =>
      res.request().method() === 'POST' &&
      /\/memory\/[^/]+\/edit$/.test(new URL(res.url()).pathname)
  )
  await dialog.getByRole('button', { name: '确认保存', exact: true }).click()
  expect((await editedResponse).ok()).toBe(true)
  await expect(dialog.getByRole('region', { name: '确认记忆保存' })).toBeHidden()
  await expect(dialog.locator('p').filter({ hasText: /^P1 编辑之后$/ })).toBeVisible()
  await expect(dialog.getByText(/作用域：相同冻结配置 · v2/)).toBeVisible()
  if (process.env.AW_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.AW_SCREENSHOTS, 'p1-d-memory-source.png') })
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await page.reload()
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await page.getByRole('menuitem', { name: '记忆', exact: true }).click()
  await dialog.getByRole('textbox', { name: '搜索记忆' }).fill('P1 编辑之后')
  await expect(dialog.getByText('P1 编辑之后', { exact: true })).toBeVisible()
  await expect(dialog.getByText(/作用域：相同冻结配置 · v2/)).toBeVisible()
  const session = await page.evaluate(() => localStorage.getItem('aw-session'))
  const result = await page.request.get(
    '/api/sessions/' + session + '/memory?q=' + encodeURIComponent('P1 编辑之后')
  )
  const memory = (await result.json())[0]
  await dialog.getByRole('button', { name: '编辑这条记忆' }).click()
  await dialog.getByRole('textbox', { name: '编辑记忆' }).fill('过期编辑不可覆盖')
  await dialog.getByRole('button', { name: '保存修改' }).click()
  const other = await page.request.post(
    '/api/sessions/' + session + '/memory/' + memory.id + '/edit',
    { data: { text: '另一窗口保存', expectedVersion: 2, confirmed: true } }
  )
  expect(other.ok()).toBe(true)
  const stale = page.waitForResponse(
    (res) =>
      res.request().method() === 'POST' &&
      /\/memory\/[^/]+\/edit$/.test(new URL(res.url()).pathname)
  )
  await dialog.getByRole('button', { name: '确认保存', exact: true }).click()
  expect((await stale).status()).toBe(400)
  await expect(dialog.getByRole('alert')).toContainText('版本变化')
  await expect(dialog.getByRole('textbox', { name: '编辑记忆' })).toHaveValue('过期编辑不可覆盖')
  await page.reload()
  await freshBrowserSession(page)
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await page.getByRole('menuitem', { name: '记忆', exact: true }).click()
  await dialog.getByRole('textbox', { name: '搜索记忆' }).fill('另一窗口保存')
  await expect(dialog.locator('p').filter({ hasText: /^另一窗口保存$/ })).toBeVisible()
  await dialog.getByRole('button', { name: '删除记忆' }).click()
  const removed = page.waitForResponse(
    (res) =>
      res.request().method() === 'POST' &&
      /\/memory\/[^/]+\/delete$/.test(new URL(res.url()).pathname)
  )
  await dialog.getByRole('button', { name: '确认删除', exact: true }).click()
  expect((await removed).ok()).toBe(true)
  await expect(dialog.getByText('暂无匹配记忆')).toBeVisible()
})
