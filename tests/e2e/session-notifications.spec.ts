import { test, expect, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import type { Session } from '@agent-workbench/protocol/api'
import type { SessionActivity } from '@agent-workbench/protocol/run'
const capture = async (page: import('@playwright/test').Page, name: string) => {
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/' + name + '.png' })
  }
}
async function openNotificationSettings(page: Page) {
  if (await page.locator('#sidebar').isHidden())
    await page.getByRole('button', { name: '打开侧栏' }).click()
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('tab', { name: '会话数据' }).click()
}
async function observedCompletion(page: Page, id: string) {
  await page.waitForResponse(
    async (response) =>
      response.url().includes('/api/sessions/activity') &&
      response.ok() &&
      ((await response.json()) as SessionActivity).items.some(
        (item) => item.id === id && item.kind === 'run' && item.status === 'completed'
      )
  )
  // 再次观察同一实际状态，确保页面已处理前一个脉搏，不用负向断言抢在响应渲染前。
  await page.waitForResponse(
    async (response) =>
      response.url().includes('/api/sessions/activity') &&
      response.ok() &&
      ((await response.json()) as SessionActivity).items.some(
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
  const seeded = page.waitForResponse((r) => r.url().includes('/api/sessions/activity') && r.ok())
  await page.goto('/')
  await seeded
  await expect(page.getByRole('button', { name: '全局任务中心' })).toHaveCount(0)
  await capture(page, 'session-idle')
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await expect(page.getByRole('menuitem', { name: '任务中心' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await openNotificationSettings(page)
  const center = page.getByRole('dialog', { name: '工作台设置' })
  await center.getByRole('button', { name: /启用浏览器提醒|检查浏览器权限/ }).click()
  await expect(page.locator('html')).toHaveAttribute('data-native-permission', 'granted')
  const browserPermission = await page.evaluate(() => Notification.permission)
  if (browserPermission === 'granted')
    await expect(center.getByRole('button', { name: '关闭浏览器提醒', exact: true })).toBeVisible()
  else await expect(center).toContainText('仍使用页面内提醒')
  await center
    .getByRole('tabpanel', { name: '会话数据' })
    .getByRole('button', { name: '关闭', exact: true })
    .click()
  const raw = await page.request.post('/api/sessions', { data: { profile: 'browser' } })
  const session = (await raw.json()) as Session
  const url = '/api/sessions/' + session.id
  const response = await page.request.post(url + '/chat', {
    data: { action: 'send', text: '需要我选择', chatMode: 'agent' },
  })
  expect(response.ok()).toBe(true)
  await response.text()
  await page.request.post(url + '/metadata', { data: { title: '全局提醒唯一审批验收' } })
  const reminders = page.getByRole('status', { name: '会话提醒' })
  await expect(reminders).toContainText('有会话等待审批', { timeout: 15000 })
  expect(await reminders.textContent()).not.toContain('需要我选择')
  await capture(page, 'v10-p1-f-approval')
  const pulse = (await (await page.request.get('/api/sessions/activity')).json()) as SessionActivity
  expect(JSON.stringify(pulse)).not.toContain('需要我选择')
  await reminders.getByRole('button', { name: '处理审批' }).click()
  await expect(page.locator('#sidebar').getByLabel('1 待审批')).toBeVisible()
  await capture(page, 'session-approval')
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
  await expect(reminders.getByText(/^有运行已完成/)).toHaveCount(0)
  await capture(page, 'runtime-e-current-completed')
  const external = (await (
    await page.request.post('/api/sessions', { data: { profile: 'browser' } })
  ).json()) as Session
  const externalResponse = await page.request.post('/api/sessions/' + external.id + '/chat', {
    data: { action: 'send', text: '回答版本测试：跨会话完成', chatMode: 'chat' },
  })
  expect(externalResponse.ok()).toBe(true)
  await externalResponse.text()
  const externalRun = (
    (await (await page.request.get('/api/sessions/' + external.id)).json()) as Session
  ).runs?.[0]?.id
  expect(externalRun).toBeTruthy()
  await observedCompletion(page, externalRun!)
  await expect(reminders.getByText(/^有运行已完成/)).toHaveCount(0)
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
  await expect(reminders).toContainText('有运行已完成', { timeout: 15000 })
  await capture(page, 'runtime-e-current-job-completion')
  const observed = page.waitForResponse((r) => r.url().includes('/api/sessions/activity') && r.ok())
  await page.reload()
  await observed
  await expect(reminders).toHaveCount(0)
  await openNotificationSettings(page)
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
  await page.goto('/api/sessions/activity')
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
  const seeded = page.waitForResponse((r) => r.url().includes('/api/sessions/activity') && r.ok())
  await page.goto('/')
  await seeded
  await openNotificationSettings(page)
  const center = page.getByRole('dialog', { name: '工作台设置' })
  await expect(center).toContainText('浏览器已拒绝，仍使用页面内提醒。')
  await expect(center.getByRole('button', { name: /启用浏览器提醒|检查浏览器权限/ })).toBeVisible()
  expect(await page.evaluate(() => Notification.permission)).toBe('denied')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await capture(page, 'v10-p1-f-mobile-dark')
  await center
    .getByRole('tabpanel', { name: '会话数据' })
    .getByRole('button', { name: '关闭', exact: true })
    .click()
  const created = await page.request.post('/api/sessions', { data: { profile: 'browser' } })
  const session = (await created.json()) as Session
  const response = await page.request.post('/api/sessions/' + session.id + '/chat', {
    data: { action: 'send', text: '需要我选择', chatMode: 'agent' },
  })
  expect(response.ok()).toBe(true)
  await response.text()
  const notice = page.getByRole('status', { name: '会话提醒' })
  await expect(notice).toContainText('有会话等待审批', { timeout: 15000 })
  expect(await page.evaluate(() => Notification.permission)).toBe('denied')
  await capture(page, 'v10-p1-f-mobile-denied-reminder')
  // 测试使用共享服务；留下待审批会按设计锁住后续模型设置。
  // 通过真实移动端审批结束本测试创建的 Run，不绕过存储/FSM。
  await notice.getByRole('button', { name: '处理审批' }).click()
  await expect(page.getByRole('radio', { name: '方案 B' })).toBeVisible()
  await page.getByRole('radio', { name: '方案 B' }).check()
  await page.getByRole('button', { name: '提交回答' }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await expect
    .poll(
      async () =>
        ((await (await page.request.get('/api/sessions/' + session.id)).json()) as Session).state
          .status
    )
    .toBe('idle')
})

test('会话状态首次读取失败显示待更新，恢复后无独立入口', async ({ page }) => {
  await page.route('**/api/sessions/activity?*', (route) => route.abort('failed'))
  const failed = page.waitForEvent('requestfailed', (request) =>
    request.url().includes('/api/sessions/activity')
  )
  await page.goto('/')
  await failed
  await expect(page.getByText('会话状态待更新', { exact: true })).toBeVisible()
  await capture(page, 'session-stale')
  await page.unroute('**/api/sessions/activity?*')
  await page.waitForResponse((r) => r.url().includes('/api/sessions/activity') && r.ok())
  await expect(page.getByText('会话状态待更新', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '全局任务中心' })).toHaveCount(0)
})
