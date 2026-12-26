import { test, expect } from '@playwright/test'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
import { readFile } from 'node:fs/promises'
import { mkdirSync } from 'node:fs'

test('真实产物工具审批、纯文本预览、编辑冲突、下载及刷新恢复', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  await expect(prompt).toBeEnabled({ timeout: 30000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30000 })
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
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 15000 })
  await expect(page.getByText('任务完成：已处理', { exact: true })).toBeVisible()
  let hostileRequest = false
  await page.route('https://evil.example/**', async (route) => {
    hostileRequest = true
    await route.abort()
  })
  await page.getByRole('button', { name: '会话产物' }).click()
  await page.getByRole('button', { name: '交付.md' }).click()
  const rendered = page.getByRole('region', { name: '产物预览' })
  await expect(rendered.getByRole('heading', { name: '交付报告' })).toBeVisible()
  await expect(rendered.locator('img, a, iframe, script')).toHaveCount(0)
  await expect(rendered).toContainText('外部链接')
  await expect(rendered).toContainText('未自动加载')
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/artifact-markdown.png' })
  }
  await page.getByRole('button', { name: '源码', exact: true }).click()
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
  await page.getByRole('button', { name: '源码', exact: true }).click()
  await expect(preview).toHaveText('# 用户编辑的报告')
  const next = (await (await page.request.post('/api/sessions', { data: {} })).json()) as {
    id: string
  }
  const denied = await page.request.get('/api/sessions/' + next.id + '/artifacts/' + list[0].id)
  expect(denied.ok()).toBe(false)
})

test('通过实际工具审批生成 JSON、CSV、代码与无效文件，并保留安全源码预览', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  for (const type of ['JSON', 'CSV', '代码', '无效']) {
    await prompt.fill('生成文本产物' + type)
    await page.getByRole('button', { name: '发送消息' }).click()
    const approval = page.getByRole('region', { name: '工具审批：artifact_create' }).last()
    await expect(approval.getByRole('button', { name: '批准', exact: true })).toBeVisible()
    await approval.getByRole('button', { name: '批准', exact: true }).click()
    await expect(prompt).toBeEnabled()
    await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  }
  let hostileRequest = false
  await page.route('https://evil.example/**', async (route) => {
    hostileRequest = true
    await route.abort()
  })
  await page.getByRole('button', { name: '会话产物' }).click()
  const preview = page.getByRole('region', { name: '产物预览' })
  async function screenshot(name: string) {
    if (process.env.AW_SCREENSHOTS) {
      mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
      await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/' + name + '.png' })
    }
  }
  await page.getByRole('button', { name: '数据.json' }).click()
  await expect(preview.locator('pre')).toHaveText('{\n  "name": "交付",\n  "count": 2\n}', {
    useInnerText: true,
  })
  await screenshot('artifact-json')
  await page.getByRole('button', { name: '源码', exact: true }).click()
  await expect(page.getByLabel('产物正文')).toHaveText('{"name":"交付","count":2}')
  await page.getByRole('button', { name: '清单.csv' }).click()
  const table = preview.getByRole('table', { name: 'CSV 数据' })
  await expect(table.getByRole('row')).toHaveCount(3)
  await expect(table.getByRole('cell', { name: '项目,一' })).toBeVisible()
  await expect(table.getByRole('cell', { name: '多行 备注' })).toBeVisible()
  await expect(table.getByRole('cell', { name: '=1+1' })).toBeVisible()
  await expect(table.locator('img')).toHaveCount(0)
  expect(hostileRequest).toBe(false)
  await screenshot('artifact-csv')
  await page.getByRole('button', { name: '示例.ts' }).click()
  await expect(preview).toContainText('const result = "交付完成";')
  await expect(preview).toContainText('console.log(result);')
  await expect(preview.locator('span[style*="--sdm-c"]').first()).toBeVisible({ timeout: 15000 })
  await screenshot('artifact-code')
  await page.getByRole('button', { name: '无效.json' }).click()
  await expect(preview.getByRole('status')).toContainText('无法解析')
  await expect(preview.getByLabel('产物正文')).toHaveText('{"name":')
})
