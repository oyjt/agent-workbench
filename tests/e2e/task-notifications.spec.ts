import { chooseOption } from '../fixtures/select-field.ts'
import { test, expect, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import type { Session } from '@agent-workbench/protocol/api'
import type { TaskPulse } from '@agent-workbench/protocol/run'
const capture = async (page: import('@playwright/test').Page, name: string) => {
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/' + name + '.png' })
  }
}
async function openTasks(page: Page) {
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await page.getByRole('menuitem', { name: '任务中心' }).click()
}
async function assertSidebar(page: Page, pulse: TaskPulse) {
  const global = page.getByRole('button', { name: '全局任务中心' })
  const { approval, running, attention } = pulse.counts
  // 测试服务共享真实 SQLite；专项运行从空库开始，全量运行按实际样本判断。
  if (approval || running || attention) await expect(global).toBeVisible()
  else await expect(global).toHaveCount(0)
}
async function observedCompletion(page: Page, id: string) {
  await page.waitForResponse(
    async (response) =>
      response.url().endsWith('/api/tasks/pulse') &&
      response.ok() &&
      ((await response.json()) as TaskPulse).items.some(
        (item) => item.id === id && item.kind === 'run' && item.status === 'completed'
      )
  )
  // 再次观察同一实际状态，确保页面已处理前一个脉搏，不用负向断言抢在响应渲染前。
  await page.waitForResponse(
    async (response) =>
      response.url().endsWith('/api/tasks/pulse') &&
      response.ok() &&
      ((await response.json()) as TaskPulse).items.some(
        (item) => item.id === id && item.kind === 'run' && item.status === 'completed'
      )
  )
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  )
}
test('真实全局待审批和跨会话完成提醒，当前可见完成不重复通知，初始状态不重放', async ({
  page,
  context,
}) => {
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
  const initialPulse = (await (await seeded).json()) as TaskPulse
  console.log('真实初始任务采样', initialPulse.counts)
  await assertSidebar(page, initialPulse)
  const global = page.getByRole('button', { name: '全局任务中心' })
  await capture(page, 'runtime-e-idle')
  await openTasks(page)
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
  await page.bringToFront()
  expect(await page.evaluate(() => document.visibilityState)).toBe('visible')
  await page.getByRole('radio', { name: '方案 B' }).check()
  const ownRun = ((await (await page.request.get(url)).json()) as Session).state.id!
  const observedOwn = observedCompletion(page, ownRun)
  await page.getByRole('button', { name: '提交回答' }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await observedOwn
  expect(((await (await page.request.get(url)).json()) as Session).runs?.[0]).toMatchObject({
    id: ownRun,
    status: 'completed',
  })
  await expect(page.getByText('已选择：方案 B', { exact: true })).toBeVisible()
  await expect(reminders.getByText(/^有任务已完成/)).toHaveCount(0)
  await capture(page, 'runtime-e-current-completed')
  const external = (await (
    await page.request.post('/api/sessions', { data: { profile: 'browser' } })
  ).json()) as Session
  const externalResponse = await page.request.post('/api/sessions/' + external.id + '/chat', {
    data: { action: 'send', text: '回答版本测试：跨会话完成', chatMode: 'chat' },
  })
  expect(externalResponse.ok()).toBe(true)
  await externalResponse.text()
  await expect(reminders).toContainText('有任务已完成', { timeout: 15000 })
  expect(await reminders.textContent()).not.toContain('跨会话完成')
  await capture(page, 'runtime-e-external-completion')
  await reminders.getByRole('button', { name: '关闭任务提醒' }).click()
  // 即便任务在当前可见会话内，实际后台命令完成仍是有意义的独立提醒。
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  await prompt.fill('后台检查')
  await page.getByRole('button', { name: '发送消息' }).click()
  await page
    .getByRole('region', { name: '工具审批：start_job' })
    .getByRole('button', { name: '批准', exact: true })
    .click()
  await expect(page.getByText('check · 已完成', { exact: true })).toBeVisible({ timeout: 15000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  const withJob = (await (await page.request.get(url)).json()) as Session
  expect(withJob.jobs?.some((job) => job.name === 'check' && job.status === 'succeeded')).toBe(true)
  await expect(reminders).toContainText('有任务已完成', { timeout: 15000 })
  await capture(page, 'runtime-e-current-job-completion')
  const observed = page.waitForResponse((r) => r.url().endsWith('/api/tasks/pulse') && r.ok())
  await page.reload()
  await observed
  await expect(reminders).toHaveCount(0)
  await openTasks(page)
  await expect(center.getByRole('button', { name: /启用浏览器提醒|检查浏览器权限/ })).toBeVisible()
})
test('浏览器拒绝权限仍有页面内提醒；移动端深色无横向溢出', async ({ page, context }) => {
  const cdp = await context.newCDPSession(page)
  const origin = new URL(test.info().project.use.baseURL!).origin
  const { targetInfo } = await cdp.send('Target.getTargetInfo')
  const browserContextId = targetInfo.browserContextId
  expect(browserContextId).toBeTruthy()
  // 默认 CDP context 并非 Playwright 为此测试创建的隔离 context。
  await cdp.send('Browser.setPermission', {
    permission: { name: 'notifications' },
    setting: 'denied',
    origin,
    browserContextId,
  })
  // 先在真实同源页面核实权限，避免将 headless 的默认 denied 当作已设置的浏览器策略。
  // 只读脉搏页不初始化工作台，应用随后首次加载即可看到真实权限。
  await page.goto('/api/tasks/pulse')
  await expect
    .poll(() =>
      page.evaluate(async () => ({
        notification: Notification.permission,
        permission: (await navigator.permissions.query({ name: 'notifications' })).state,
      }))
    )
    .toEqual({ notification: 'denied', permission: 'denied' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 390, height: 844 })
  const seeded = page.waitForResponse((r) => r.url().endsWith('/api/tasks/pulse') && r.ok())
  await page.goto('/')
  await seeded
  await openTasks(page)
  const center = page.getByRole('dialog', { name: '任务中心' })
  await expect(center).toContainText('浏览器已拒绝，仍使用页面内提醒。')
  await expect(center.getByRole('button', { name: '检查浏览器权限' })).toBeVisible()
  expect(await page.evaluate(() => Notification.permission)).toBe('denied')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await capture(page, 'v10-p1-f-mobile-dark')
  await center.getByRole('button', { name: '关闭', exact: true }).click()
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

test('全局状态首次读取失败明确待更新，恢复后按实际采样收起闲置入口', async ({ page }) => {
  await page.route('**/api/tasks/pulse', (route) => route.abort('failed'))
  const failed = page.waitForEvent('requestfailed', (request) =>
    request.url().endsWith('/api/tasks/pulse')
  )
  await page.goto('/')
  await failed
  const global = page.getByRole('button', { name: '全局任务中心' })
  await expect(global).toContainText('待更新')
  await capture(page, 'runtime-e-stale')
  await page.unroute('**/api/tasks/pulse')
  const restored = await page.waitForResponse(
    (response) => response.url().endsWith('/api/tasks/pulse') && response.ok()
  )
  const pulse = (await restored.json()) as TaskPulse
  await assertSidebar(page, pulse)
  await expect(global.getByText('待更新')).toHaveCount(0)
  await openTasks(page)
  await expect(page.getByRole('dialog', { name: '任务中心' })).toBeVisible()
})
