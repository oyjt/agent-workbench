import { chooseOption } from '../fixtures/select-field.ts'
import { test, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
import type { Session, Listing } from '@agent-workbench/protocol/api'

test('模型切换选择与取消、确认独立分支、历史保留及后续才发送', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const input = page.getByRole('textbox', { name: '输入消息' })
  await chooseOption(page.getByRole('combobox', { name: '对话模式' }), 'chat')
  await input.fill('模型切换前文本')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(input).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await expect(page.getByText('任务完成：已处理', { exact: true })).toBeVisible()
  const source = await page.evaluate(() => localStorage.getItem('aw-session'))
  const count = async () =>
    ((await (await page.request.get('/api/sessions')).json()) as Listing).sessions.length
  const initial = await count()
  await page.getByRole('button', { name: '切换模型' }).click()
  await page.getByRole('textbox', { name: '搜索模型' }).fill('browser-secondary')
  await chooseOption(page.getByRole('combobox', { name: '目标模型' }), 'secondary')
  const dialog = page.getByRole('dialog', { name: '创建分支并切换模型' })
  await expect(dialog).toContainText('所选模型服务')
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/p0-c-switch-confirm.png' })
  }
  await dialog.getByRole('button', { name: '取消' }).click()
  expect(await count()).toBe(initial)
  expect(await page.evaluate(() => localStorage.getItem('aw-session'))).toBe(source)
  await page.getByRole('button', { name: '切换模型' }).click()
  await chooseOption(page.getByRole('combobox', { name: '目标模型' }), 'secondary')
  await dialog.getByRole('button', { name: '确认创建分支' }).click()
  await expect(page.getByRole('button', { name: '切换模型' })).toContainText('browser-secondary')
  await expect(page.getByText('模型切换前文本', { exact: true }).last()).toBeVisible()
  const branch = await page.evaluate(() => localStorage.getItem('aw-session'))
  expect(branch).not.toBe(source)
  const details = (await (await page.request.get('/api/sessions/' + branch)).json()) as Session
  expect(details).toMatchObject({ parentSession: source, profile: 'secondary', runs: [] })
  const original = (await (await page.request.get('/api/sessions/' + source)).json()) as Session
  expect(original.profile).toBe('browser')
  expect(original.runs).toHaveLength(1)
  await input.fill('等待后续用户发送')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(input).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await expect(page.getByText('任务完成：已处理', { exact: true }).last()).toBeVisible()
  expect(
    ((await (await page.request.get('/api/sessions/' + branch)).json()) as Session).runs
  ).toHaveLength(1)
  await page.reload()
  await expect(page.getByRole('button', { name: '切换模型' })).toContainText('browser-secondary')
})
