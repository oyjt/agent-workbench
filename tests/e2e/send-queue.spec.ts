import { test, expect } from '@playwright/test'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
import { mkdirSync } from 'node:fs'
import type { Session } from '@agent-workbench/protocol/api'
const capture = async (page: import('@playwright/test').Page, name: string) => {
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/' + name + '.png' })
  }
}
test('同页拥有的安全 Run 完成后顺序发送，待发送支持编辑、取消；真实 CAS', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const message = page.getByRole('textbox', { name: '输入消息' })
  const queue = page.getByRole('region', { name: '待发送队列' })
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/chat') && request.method() === 'POST')
      requests.push(request.postData() ?? '')
  })
  await message.fill('队列慢请求')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('停止')
  await message.fill('旧文')
  await expect(page.locator('#send')).toHaveAccessibleName('发送补充消息')
  await expect(page.getByRole('button', { name: '加入队列', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '发送补充消息', exact: true }).click()
  await page.getByLabel('选择附件').setInputFiles({
    name: 'queue-fixture.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('待取消的独立附件'),
  })
  await expect(page.getByRole('button', { name: '移除附件 queue-fixture.txt' })).toBeVisible()
  await expect(message).toHaveValue('')
  await expect(page.locator('#send')).toHaveAccessibleName('发送补充消息')
  await page.getByRole('button', { name: '发送补充消息', exact: true }).click()
  await expect(queue).toContainText('待发送 · 2 条')
  await expect(queue).toContainText('附件消息')
  await expect(queue).toContainText('附件 1')
  await capture(page, 'queue-running')
  await queue.getByRole('button', { name: '编辑' }).first().click()
  await page.getByRole('textbox', { name: '待发送消息文本' }).fill('编辑后的补充指令')
  await page.getByRole('button', { name: '保存编辑' }).click()
  await queue.getByRole('button', { name: '取消' }).last().click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30000 })
  await expect(queue).toHaveCount(0)
  const id = await page.evaluate(() => localStorage.getItem('aw-session'))
  const session = (await (await page.request.get('/api/sessions/' + id)).json()) as Session
  expect(session.runs).toHaveLength(2)
  expect(session.runs?.every((run) => run.status === 'completed')).toBe(true)
  expect(session.history.filter((e) => e.role === 'user').map((e) => e.text)).toEqual([
    '队列慢请求',
    '编辑后的补充指令',
  ])
  expect(requests).toHaveLength(2)
  expect(JSON.parse(requests[1]!).expectedCompletedRun).toBe(session.runs?.[1]?.id)
  const stale = await page.request.post('/api/sessions/' + id + '/chat', {
    data: { action: 'send', text: '旧 CAS 不应启动', expectedCompletedRun: session.runs?.[1]?.id },
  })
  expect(stale.status()).toBe(409)
})
test('停止及暂停后补充指令，不自动发队列；人工放弃后明确发送', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  const queue = page.getByRole('region', { name: '待发送队列' })
  await prompt.fill('停止测试')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('停止')
  await prompt.fill('运行期间补充')
  await page.getByRole('button', { name: '发送补充消息', exact: true }).click()
  await prompt.fill('停止之后补充')
  await expect(page.locator('#send')).toHaveAccessibleName('发送补充消息')
  const stop = page.getByRole('button', { name: '停止生成', exact: true })
  await expect(stop).toBeVisible()
  const target = await page.locator('#send').boundingBox()
  expect(target?.width).toBeGreaterThanOrEqual(44)
  expect(target?.height).toBeGreaterThanOrEqual(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await capture(page, 'queue-mobile-draft-stop')
  await stop.click()
  await expect(prompt).toHaveValue('停止之后补充')
  await expect(page.locator('#send')).toHaveAccessibleName('发送补充消息', { timeout: 30000 })
  await expect(page.getByRole('button', { name: '恢复运行', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '发送补充消息', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('恢复')
  await expect(queue).toContainText('已暂停自动发送')
  await expect(queue).toContainText('待发送 · 2 条')
  await capture(page, 'queue-paused')
  await expect(queue.getByRole('button', { name: '手动发送' })).toHaveCount(0)
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '放弃', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await expect(queue).toContainText('待发送 · 2 条')
  await queue.getByRole('button', { name: '手动发送' }).first().click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30000 })
  await expect(queue).toContainText('待发送 · 1 条')
  await page.reload()
  await expect(queue).toHaveCount(0)
})
test('实际审批阻断待发送，批准恢复不自动发送', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  const queue = page.getByRole('region', { name: '待发送队列' })
  await prompt.fill('队列慢请求 需要我选择')
  await page.getByRole('button', { name: '发送消息' }).click()
  await prompt.fill('待核实之后运行')
  await page.getByRole('button', { name: '发送补充消息', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('放弃')
  await expect(prompt).toBeDisabled()
  await expect(queue).toContainText('已暂停自动发送')
  await expect(queue.getByRole('button', { name: '手动发送' })).toHaveCount(0)
  await capture(page, 'queue-approval')
  await page.getByRole('radio', { name: '方案 B' }).check()
  await page.getByRole('button', { name: '提交回答' }).click()
  await expect(page.getByText('已选择：方案 B', { exact: true })).toBeVisible()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await expect(queue).toContainText('待发送 · 1 条')
})

test('编辑弹窗跨过完成边界不发送旧文本；断线无 Run ID 只保留人工核实项', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  const queue = page.getByRole('region', { name: '待发送队列' })
  await prompt.fill('队列慢请求')
  await page.getByRole('button', { name: '发送消息' }).click()
  await prompt.fill('未保存旧文本')
  await page.getByRole('button', { name: '发送补充消息', exact: true }).click()
  await queue.getByRole('button', { name: '编辑' }).click()
  await page.getByRole('textbox', { name: '待发送消息文本' }).fill('保存后的新文本')
  const sessionId = await page.evaluate(() => localStorage.getItem('aw-session'))
  await expect
    .poll(
      async () =>
        ((await (await page.request.get('/api/sessions/' + sessionId)).json()) as Session).runs?.[0]
          ?.status,
      { timeout: 30000 }
    )
    .toBe('completed')
  await expect(page.locator('#send')).toHaveAttribute('aria-label', '发送消息')
  await expect(page.locator('[aria-label="待发送队列"]')).toContainText('已暂停自动发送')

  await page.getByRole('button', { name: '保存编辑' }).click()
  await expect(queue).toContainText('保存后的新文本')
  await expect(queue).toContainText('已暂停自动发送')
  await queue.getByRole('button', { name: '取消' }).click()
  await page.route('**/api/sessions/*/chat', (route) => route.abort('failed'))
  await prompt.fill('断线不确定请求')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(queue).toContainText('发送结果待核实')
  await expect(prompt).toHaveValue('')
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  page.once('dialog', (dialog) => dialog.dismiss())
  await queue.getByRole('button', { name: '手动发送' }).click()
  await expect(queue).toContainText('断线不确定请求')
  await page.unroute('**/api/sessions/*/chat')
  await queue.getByRole('button', { name: '取消' }).click()
})

test('仅推理结束不完成，待发不自动消费，刷新保留权威暂停', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  const queue = page.getByRole('region', { name: '待发送队列' })
  let requests = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/chat') && request.method() === 'POST') requests++
  })
  await prompt.fill('队列慢请求 仅推理验证')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('停止')
  await prompt.fill('不能自动发送的补充')
  await page.getByRole('button', { name: '发送补充消息', exact: true }).click()
  await expect(queue).toContainText('已暂停自动发送', { timeout: 30000 })
  await expect(page.getByText('模型输出为空或异常，未确认完成；请核实后恢复或放弃。')).toBeVisible()
  await expect(page.locator('#send')).toHaveAccessibleName('恢复')
  const id = await page.evaluate(() => localStorage.getItem('aw-session'))
  const state = async () =>
    (await (await page.request.get('/api/sessions/' + id)).json()) as Session
  expect((await state()).runs).toHaveLength(1)
  expect((await state()).state).toMatchObject({ status: 'paused', reason: 'model_output' })
  expect(requests).toBe(1)
  await capture(page, 'empty-output-paused')
  await page.reload()
  await expect(page.locator('#send')).toHaveAccessibleName('恢复')
  expect((await state()).state).toMatchObject({ status: 'paused', reason: 'model_output' })
  expect((await state()).runs).toHaveLength(1)
  expect(requests).toBe(1)
  // 真实验证完成后显式放弃合成未完成 Run，避免随后全局配置测试受安全锁影响。
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '放弃', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  expect((await state()).runs?.[0].status).toBe('abandoned')
  expect(requests).toBe(1)
})
