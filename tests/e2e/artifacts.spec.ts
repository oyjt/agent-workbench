import { test, expect } from '@playwright/test'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
import { readFile } from 'node:fs/promises'

test('真实产物工具审批、纯文本预览、编辑冲突、下载及刷新恢复', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  await expect(prompt).toBeEnabled({ timeout: 30000 })
  await prompt.fill('生成文本产物')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(
    page.getByRole('region', { name: '工具审批：artifact_create', exact: true })
  ).toBeVisible({ timeout: 15000 })
  const session = await page.evaluate(() => localStorage.getItem('aw-session'))
  const root = '/api/sessions/' + session + '/artifacts'
  expect(await (await page.request.get(root)).json()).toEqual([])
  await page.getByRole('button', { name: '批准', exact: true }).click()
  await expect(prompt).toBeEnabled({ timeout: 15000 })
  await expect(page.getByText('任务完成：已处理', { exact: true })).toBeVisible()
  let hostileRequest = false
  await page.route('https://evil.example/**', async (route) => {
    hostileRequest = true
    await route.abort()
  })
  await page.getByRole('button', { name: '会话产物' }).click()
  await page.getByRole('button', { name: '交付.md' }).click()
  const preview = page.getByLabel('产物正文')
  await expect(preview).toContainText('<img src=')
  await expect(preview.locator('img')).toHaveCount(0)
  expect(hostileRequest).toBe(false)
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  await page.getByRole('textbox', { name: '编辑产物正文' }).fill('# 用户编辑的报告')
  await page.getByRole('button', { name: '保存产物' }).click()
  await expect(preview).toHaveText('# 用户编辑的报告')
  await expect(page.getByText(/版本 2 ·/)).toBeVisible()
  const list = (await (await page.request.get(root)).json()) as { id: string }[]
  const endpoint = root + '/' + list[0].id
  expect(
    (
      await page.request.post(endpoint, { data: { expectedVersion: 1, content: '旧窗口内容' } })
    ).status()
  ).toBe(409)
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: '下载' }).click()
  const file = await download
  expect(file.suggestedFilename()).toBe('交付.md')
  expect(await readFile(await file.path(), 'utf8')).toBe('# 用户编辑的报告')
  await page.reload()
  await page.getByRole('button', { name: '会话产物' }).click()
  await page.getByRole('button', { name: '交付.md' }).click()
  await expect(preview).toHaveText('# 用户编辑的报告')
  const next = (await (await page.request.post('/api/sessions', { data: {} })).json()) as {
    id: string
  }
  const denied = await page.request.get('/api/sessions/' + next.id + '/artifacts/' + list[0].id)
  expect(denied.ok()).toBe(false)
})
