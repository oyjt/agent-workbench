import { chooseOption } from '../fixtures/select-field.ts'
import { test, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import type { Session } from '@agent-workbench/protocol/api'
import type { TaskPulse } from '@agent-workbench/protocol/run'
const capture = async (page: import('@playwright/test').Page, name: string) => {
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/' + name + '.png' })
  }
}
test('真实全局待审批和完成提醒，初始状态不重放，导航不自动执行', async ({ page, context }) => {
  const origin = new URL(test.info().project.use.baseURL!).origin
  await context.grantPermissions(['notifications'], { origin })
  // Instrument, but do not replace the actual Chromium permission decision.
  await page.addInitScript(() => {
    const native = Notification.requestPermission.bind(Notification)
    Notification.requestPermission = async () => {
      const result = await native()
      document.documentElement.dataset.nativePermission = result
      return result
    }
  })
  const seeded = page.waitForResponse((r) => r.url().endsWith('/api/tasks/pulse') && r.ok())
  await page.goto('/')
  await seeded
  const global = page.getByRole('button', { name: '全局任务中心' })
  await global.click()
  const center = page.getByRole('dialog', { name: '任务中心' })
  await center.getByRole('button', { name: /启用浏览器提醒|检查浏览器权限/ }).click()
  await expect(page.locator('html')).toHaveAttribute('data-native-permission', 'granted')
  const browserPermission = await page.evaluate(() => Notification.permission)
  if (browserPermission === 'granted')
    await expect(center.getByRole('button', { name: '关闭浏览器提醒', exact: true })).toBeVisible()
  else await expect(center).toContainText('仍使用页面内提醒')
  await center.getByRole('button', { name: '关闭', exact: true }).click()
  const raw = await page.request.post('/api/sessions', { data: { profile: 'browser' } })
  const session = (await raw.json()) as Session
  const url = '/api/sessions/' + session.id
  const response = await page.request.post(url + '/chat', {
    data: { action: 'send', text: '需要我选择', chatMode: 'agent' },
  })
  expect(response.ok()).toBe(true)
  await response.text()
  await page.request.post(url + '/metadata', { data: { title: '全局提醒唯一审批验收' } })
  const reminders = page.getByRole('status', { name: '任务提醒' })
  await expect(reminders).toContainText('有任务等待审批', { timeout: 15000 })
  await expect(global).toContainText('待审批')
  expect(await reminders.textContent()).not.toContain('需要我选择')
  await capture(page, 'v10-p1-f-approval')
  const pulse = (await (await page.request.get('/api/tasks/pulse')).json()) as TaskPulse
  expect(JSON.stringify(pulse)).not.toContain('需要我选择')
  await reminders.getByRole('button', { name: '查看任务中心' }).click()
  await expect(center).toBeVisible()
  await center.getByRole('button', { name: '待审批', exact: true }).click()
  await chooseOption(center.getByRole('combobox', { name: '任务类型' }), 'job')
  await expect(center.getByText('暂无任务', { exact: true })).toBeVisible()
  await chooseOption(center.getByRole('combobox', { name: '任务类型' }), 'run')
  const task = center.getByText('全局提醒唯一审批验收', { exact: true }).locator('../..')
  await capture(page, 'v10-p1-f-task-center')
  await task.getByRole('button', { name: '处理审批' }).click()
  await expect(page.getByText('请选择实施方案', { exact: true })).toBeVisible()
  await expect(page.locator('#approval')).toBeFocused()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeDisabled()
  expect(((await (await page.request.get(url)).json()) as Session).state.status).toBe('awaiting')
  await page.getByRole('radio', { name: '方案 B' }).check()
  await page.getByRole('button', { name: '提交回答' }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await expect(reminders).toContainText('有任务已完成', { timeout: 15000 })
  await capture(page, 'v10-p1-f-completion')
  const observed = page.waitForResponse((r) => r.url().endsWith('/api/tasks/pulse') && r.ok())
  await page.reload()
  await observed
  await expect(reminders).toHaveCount(0)
  await global.click()
  await expect(center.getByRole('button', { name: /启用浏览器提醒|检查浏览器权限/ })).toBeVisible()
})
test('浏览器拒绝权限仍有页面内提醒；移动端深色无横向溢出', async ({ page, context }) => {
  const cdp = await context.newCDPSession(page)
  const origin = new URL(test.info().project.use.baseURL!).origin
  await cdp.send('Browser.setPermission', {
    permission: { name: 'notifications' },
    setting: 'denied',
    origin,
  })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 390, height: 844 })
  const seeded = page.waitForResponse((r) => r.url().endsWith('/api/tasks/pulse') && r.ok())
  await page.goto('/')
  await seeded
  await page.getByRole('button', { name: '打开侧栏' }).click()
  await page.getByRole('button', { name: '全局任务中心' }).click()
  const center = page.getByRole('dialog', { name: '任务中心' })
  await expect(center).toContainText('浏览器已拒绝，仍使用页面内提醒。')
  await expect(center.getByRole('button', { name: '检查浏览器权限' })).toBeVisible()
  expect(await page.evaluate(() => Notification.permission)).toBe('denied')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await capture(page, 'v10-p1-f-mobile-dark')
  await center.getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('button', { name: '关闭侧栏', exact: true }).click()
  const created = await page.request.post('/api/sessions', { data: { profile: 'browser' } })
  const session = (await created.json()) as Session
  const response = await page.request.post('/api/sessions/' + session.id + '/chat', {
    data: { action: 'send', text: '回答版本测试', chatMode: 'chat' },
  })
  expect(response.ok()).toBe(true)
  await response.text()
  const notice = page.getByRole('status', { name: '任务提醒' })
  await expect(notice).toContainText('有任务已完成', { timeout: 15000 })
  expect(await page.evaluate(() => Notification.permission)).toBe('denied')
  await capture(page, 'v10-p1-f-mobile-denied-reminder')
})
