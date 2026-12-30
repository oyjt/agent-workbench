import { test, expect, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
import type { Session } from '@agent-workbench/protocol/api'
async function openWorkspace(page: Page) {
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await page.getByRole('menuitem', { name: '工作区文件' }).click()
  const browser = page.getByRole('region', { name: '工作区文件浏览' })
  await expect(browser).toBeVisible()
  await browser.getByRole('button', { name: 'reference-fixture', exact: true }).click()
  return browser
}
async function shot(page: Page, name: string) {
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: join(process.env.AW_SCREENSHOTS, name + '.png') })
  }
}
test('工作区按需浏览，预览与引用版本、发送真实正文、刷新历史、移动面板', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const calls: string[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/chat')) calls.push(req.postData() ?? '')
  })
  const browser = await openWorkspace(page)
  await browser.getByRole('button', { name: 'index.ts', exact: true }).click()
  await expect(browser.getByLabel('工作区文件内容')).toContainText('reference-browser-v1')
  expect(calls).toEqual([])
  await shot(page, 'workspace-preview')
  await browser.getByRole('button', { name: '引用到消息' }).click()
  await expect(
    page.getByRole('button', { name: '移除附件 reference-fixture/index.ts' })
  ).toBeVisible()
  await expect(page.locator('#composer')).toContainText('工作区引用 · 版本')
  await shot(page, 'workspace-reference')
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  await prompt.fill('分析引用文件')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 15000 })
  expect(calls).toHaveLength(1)
  expect(JSON.parse(calls[0]).workspaceReferences).toEqual([
    { path: 'reference-fixture/index.ts', sha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
  ])
  expect(JSON.parse(calls[0]).attachments).toEqual([])
  expect(calls[0]).not.toContain('reference-browser-v1')
  await expect(page.getByText(/reference-fixture\/index.ts.*工作区引用快照/).first()).toBeVisible()
  await page.reload()
  await expect(page.getByText(/reference-fixture\/index.ts.*工作区引用快照/).first()).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  const mobile = await openWorkspace(page)
  await mobile.getByRole('button', { name: 'index.ts', exact: true }).click()
  await expect(mobile.getByLabel('工作区文件内容')).toContainText('reference-browser-v1')
  await shot(page, 'workspace-mobile')
  await mobile.getByRole('button', { name: '引用到消息' }).click()
  await expect(
    page.getByRole('button', { name: '移除附件 reference-fixture/index.ts' })
  ).toBeVisible()
})
test('待发送的文件引用在实际运行完成后版本失效，阻止自动启动并保留队列', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  await prompt.fill('队列慢请求 引用')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('停止')
  const browser = await openWorkspace(page)
  await browser.getByRole('button', { name: 'queue.txt', exact: true }).click()
  await expect(browser.getByLabel('工作区文件内容')).toContainText('reference-queue-v1')
  await browser.getByRole('button', { name: '引用到消息' }).click()
  await prompt.fill('排队引用')
  await page.getByRole('button', { name: '发送补充消息', exact: true }).click()
  await expect(page.getByRole('region', { name: '待发送队列' })).toContainText(
    'reference-fixture/queue.txt'
  )
  await expect(page.locator('#send')).toHaveAccessibleName('停止')
  const session = await page.evaluate(() => localStorage.getItem('aw-session'))
  const root = '/api/sessions/' + session
  const state = (await (await page.request.get(root)).json()) as Session
  const fixtureRoot = state.workspaceInfo!.root!
  // 此路径由测试服务临时目录创建；不是用户文件。
  await writeFile(join(fixtureRoot, 'reference-fixture', 'queue.txt'), 'reference-queue-v2')
  const queue = page.getByRole('region', { name: '待发送队列' })
  await expect(queue).toContainText('已暂停自动发送', { timeout: 15000 })
  await expect(queue).toContainText('reference-fixture/queue.txt')
  const final = (await (await page.request.get(root)).json()) as Session
  expect(final.runs).toHaveLength(1)
  expect(final.history.filter((e) => e.role === 'user').map((e) => e.text)).toEqual([
    '队列慢请求 引用',
  ])
  await shot(page, 'workspace-stale-queue')
  await expect(queue.getByRole('button', { name: '手动发送' })).toHaveCount(0)
  // 全局完成提醒仍可显示，但不能遮挡 Composer 的文件入口或恢复草稿操作。
  const reminder = page.getByRole('status', { name: '任务提醒' })
  await expect(reminder).toContainText('有任务已完成', { timeout: 15000 })
  await queue.getByRole('button', { name: '取回草稿' }).click()
  await expect(prompt).toHaveValue('排队引用')
  await page.getByRole('button', { name: '移除附件 reference-fixture/queue.txt' }).click()
  const revised = await openWorkspace(page)
  await expect(reminder).toBeVisible()
  await revised.getByRole('button', { name: 'queue.txt', exact: true }).click()
  await expect(revised.getByLabel('工作区文件内容')).toContainText('reference-queue-v2')
  await revised.getByRole('button', { name: '引用到消息' }).click()
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 15000 })
  expect(((await (await page.request.get(root)).json()) as Session).runs).toHaveLength(2)
})
