import { chooseOption } from '../fixtures/select-field.ts'
import { test, expect, type Page } from '@playwright/test'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
import { mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type { Artifact, ArtifactMeta } from '@agent-workbench/protocol/artifacts'
import type { Session } from '@agent-workbench/protocol/api'
import type { RunEvent } from '@agent-workbench/protocol/run'

async function evidence(page: Page, name: string) {
  if (!process.env.AW_SCREENSHOTS) return
  mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
  await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/' + name + '.png' })
}
async function authority(page: Page, id: string): Promise<Session> {
  const response = await page.request.get('/api/sessions/' + id)
  expect(response.ok()).toBe(true)
  return await response.json()
}
async function events(page: Page, id: string, run: string): Promise<RunEvent[]> {
  const response = await page.request.get(`/api/sessions/${id}/runs/${run}/events`)
  expect(response.ok()).toBe(true)
  return await response.json()
}
async function sendRun(page: Page, prompt: string) {
  const accepted = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && response.url().endsWith('/chat') && response.ok()
  )
  await page.getByRole('textbox', { name: '输入消息' }).fill(prompt)
  await page.getByRole('button', { name: '发送消息' }).click()
  const run = (await accepted).headers()['x-workbench-run-id']
  expect(run).toBeTruthy()
  return run!
}

test('模型选择器搜索与能力、普通对话实际推理、刷新后的折叠和自动续接', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await page.getByLabel('新会话配置').click()
  await page.getByRole('textbox', { name: '搜索模型' }).fill('browser-mock')
  await page.getByRole('combobox', { name: '新会话模型' }).click()
  await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(page.getByLabel('模型能力')).toContainText('推理档位')
  await page.getByLabel('新会话配置').click()
  const mode = page.getByRole('combobox', { name: '对话模式' })
  await expect(mode).toContainText('Agent 模式')
  await expect(mode.locator('svg.lucide-sparkles')).toBeVisible()
  await mode.click()
  const modes = page.getByRole('listbox')
  await expect(
    modes.getByRole('option', { name: 'Agent 模式' }).locator('svg.lucide-sparkles')
  ).toBeVisible()
  await expect(
    modes.getByRole('option', { name: '普通对话' }).locator('svg.lucide-message-circle')
  ).toBeVisible()
  await modes.getByRole('option', { name: '普通对话' }).click()
  await expect(mode).toContainText('普通对话')
  await expect(mode.locator('svg.lucide-message-circle')).toBeVisible()
  await chooseOption(page.getByRole('combobox', { name: '深度思考' }), 'high')
  await page.getByRole('textbox', { name: '输入消息' }).fill('思考测试 工具')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled({ timeout: 30000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30000 })
  await expect(page.locator('[data-role=reasoning] summary')).toContainText(/思考过程 · \d+\.\d 秒/)
  await page.locator('[data-role=reasoning] summary').click()
  await expect(page.getByText('实际 SDK 推理输出', { exact: true })).toBeVisible()
  await expect(
    page.getByRole('region', { name: '工具审批：replace_text', exact: true })
  ).toHaveCount(0)
  await page.reload()
  await expect(page.locator('[data-role=reasoning] summary')).toContainText(/思考过程 · \d+\.\d 秒/)
  const id = (await page.evaluate(() => localStorage.getItem('aw-session')))!
  const run = await sendRun(page, '截断测试 慢续接')
  await expect(page.getByText('前半部分', { exact: true })).toBeVisible()
  await expect(page.locator('#notice')).toHaveText('达到单次输出上限，自动续接中（1/2）')
  await expect(page.getByRole('button', { name: '停止', exact: true })).toBeEnabled()
  await expect(page.getByText('前半部分', { exact: true })).toHaveCount(1)
  await evidence(page, 'auto-desktop-progress')
  await expect(page.getByText('后半部分已继续', { exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  const complete = await authority(page, id)
  expect(complete.runs?.[0]).toMatchObject({ id: run, status: 'completed' })
  expect(complete.usage.calls.filter((call) => call.run === run)).toHaveLength(2)
  const timeline = await events(page, id, run)
  expect(timeline.filter((event) => event.type === 'run.auto_continued')).toHaveLength(1)
  expect(timeline.filter((event) => event.type === 'model.started')).toHaveLength(2)
  await evidence(page, 'auto-desktop-completed')
  await page.reload()
  await expect(page.getByText('前半部分', { exact: true })).toBeVisible()
  await expect(page.getByText('后半部分已继续', { exact: true })).toHaveCount(1)
  await expect(page.getByText('前半部分', { exact: true })).toHaveCount(1)
  await expect(page.locator('[data-role=user]').filter({ hasText: '截断测试 慢续接' })).toHaveCount(
    1
  )
  await expect(page.getByText('[Workbench 续写]', { exact: false })).toHaveCount(0)
  await expect(page.getByText('已请求继续生成', { exact: true })).toHaveCount(0)
})

test('回答版本切换保留原会话与独立的新分支；小屏工具入口不溢出', async ({ page }) => {
  test.setTimeout(90_000)
  await page.goto('/')
  await freshBrowserSession(page)
  await page.getByRole('textbox', { name: '输入消息' }).fill('回答版本测试')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  const original = await page.locator('[data-role=assistant] .aw-message-text').innerText()
  const rootId = await page.evaluate(() => localStorage.getItem('aw-session'))
  const actions = page.getByRole('group', { name: '回复操作' })
  await expect(actions.getByRole('button')).toHaveCount(3)
  await expect(actions.getByRole('button', { name: '复制回复' })).toBeVisible()
  await expect(actions.getByRole('button', { name: '下载回复 Markdown' })).toBeVisible()
  await actions.getByRole('button', { name: '更多回复操作' }).click()
  await expect(page.getByRole('menuitem', { name: '重试', exact: true })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: '在新聊天中创建分支' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: '复制回复' })).toHaveCount(0)
  await expect(page.getByRole('menuitem', { name: '下载 Markdown' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await actions.getByRole('button', { name: '更多回复操作' }).click()
  await page.getByRole('menuitem', { name: '重试', exact: true }).click()
  await expect(page.getByLabel('回答版本', { exact: true })).toContainText('2/2', {
    timeout: 30000,
  })
  const childId = await page.evaluate(() => localStorage.getItem('aw-session'))
  expect(childId).not.toBe(rootId)
  await page.getByRole('button', { name: '上一版本' }).click()
  await expect(page.locator('[data-role=assistant] .aw-message-text')).toHaveText(original)
  await page.getByRole('button', { name: '下一版本' }).click()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('aw-session'))).toBe(childId)
  await page.getByRole('button', { name: '更多回复操作' }).click()
  await page.getByRole('menuitem', { name: '重试', exact: true }).click()
  await expect(page.getByLabel('回答版本', { exact: true })).toContainText('3/3', {
    timeout: 30000,
  })
  await page.reload()
  await expect(page.getByLabel('回答版本', { exact: true })).toContainText('3/3', {
    timeout: 30000,
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: '更多回复操作' }).click()
  await expect(page.getByRole('menuitem', { name: '在新聊天中创建分支' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await expect(page.getByRole('menuitem', { name: '添加附件' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.keyboard.press('Escape')
  const sourceId = (await page.evaluate(() => localStorage.getItem('aw-session')))!
  const source = await authority(page, sourceId)
  await page.getByRole('button', { name: '更多回复操作' }).click()
  await page.getByRole('menuitem', { name: '在新聊天中创建分支' }).click()
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('aw-session')))
    .not.toBe(sourceId)
  const branchId = (await page.evaluate(() => localStorage.getItem('aw-session')))!
  const branch = await authority(page, branchId)
  expect(branch.history).toEqual(source.history)
  expect(branch.runs).toEqual([])
  await expect(page.getByRole('textbox', { name: '输入消息' })).toHaveValue('')

  await page.getByRole('textbox', { name: '输入消息' }).fill('第二个问题')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  const firstActions = page.getByRole('group', { name: '回复操作' }).first()
  await firstActions.getByRole('button', { name: '更多回复操作' }).click()
  await expect(page.getByRole('menuitem', { name: '重试', exact: true })).toHaveCount(0)
  await page.getByRole('menuitem', { name: '在新聊天中创建分支' }).click()
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('aw-session')))
    .not.toBe(branchId)
  const historical = await authority(
    page,
    (await page.evaluate(() => localStorage.getItem('aw-session')))!
  )
  expect(historical.history).toEqual(branch.history)
  expect(historical.runs).toEqual([])
  await expect(page.getByRole('textbox', { name: '输入消息' })).toHaveValue('')
})

test('移动端自动续接期间刷新恢复真实进度，停止后不发起后续模型请求', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await chooseOption(page.getByRole('combobox', { name: '对话模式' }), 'chat')
  await page.getByRole('button', { name: '外观', exact: true }).click()
  await page.getByRole('menuitemradio', { name: '深色', exact: true }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  const id = (await page.evaluate(() => localStorage.getItem('aw-session')))!
  const run = await sendRun(page, '截断测试 慢续接 移动停止')
  const notice = page.locator('#notice')
  await expect(notice).toHaveText('达到单次输出上限，自动续接中（1/2）')
  await expect
    .poll(
      async () => (await authority(page, id)).usage.calls.filter((call) => call.run === run).length
    )
    .toBe(2)
  await page.reload()
  await expect(notice).toHaveText('达到单次输出上限，自动续接中（1/2）')
  await expect(page.getByRole('button', { name: '停止', exact: true })).toBeEnabled()
  await expect(page.getByText('前半部分', { exact: true })).toHaveCount(1)
  expect((await authority(page, id)).state).toMatchObject({
    status: 'running',
    id: run,
    autoContinuation: { run, count: 1, max: 2 },
  })
  await evidence(page, 'auto-mobile-reloaded-progress')
  await page.getByRole('button', { name: '停止', exact: true }).click()
  await expect.poll(async () => (await authority(page, id)).state.status).toBe('paused')
  await expect(page.locator('#send')).toHaveAccessibleName('恢复')
  const paused = await authority(page, id)
  expect(paused.state).toMatchObject({ id: run, status: 'paused' })
  expect(paused.state.autoContinuation).toBeUndefined()
  const timeline = await events(page, id, run)
  expect(timeline.filter((event) => event.type === 'model.started')).toHaveLength(2)
  expect(timeline.filter((event) => event.type === 'run.auto_continued')).toHaveLength(1)
  expect(timeline.filter((event) => event.type === 'run.completed')).toHaveLength(0)
  expect(paused.usage.calls.filter((call) => call.run === run)).toHaveLength(2)
  await expect(page.getByText('后半部分已继续', { exact: true })).toHaveCount(0)
  await expect(
    page.locator('[data-role=user]').filter({ hasText: '截断测试 慢续接 移动停止' })
  ).toHaveCount(1)
  await page.setViewportSize({ width: 375, height: 812 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await evidence(page, 'auto-mobile-stopped')
  // 用户显式尝试恢复时，已发出但未报告用量的第二段仍不能申请第三个模型请求。
  await page.getByRole('button', { name: '恢复', exact: true }).click()
  await expect(notice).toContainText('供应商用量未完整报告')
  await expect(page.locator('#send')).toHaveAccessibleName('放弃')
  const blocked = await authority(page, id)
  expect(blocked.state).toMatchObject({ id: run, status: 'paused', budgetReason: 'budget-unknown' })
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeDisabled()
  await expect(page.getByRole('button', { name: '发送补充消息', exact: true })).toHaveCount(0)

  expect(blocked.usage.calls.filter((call) => call.run === run)).toHaveLength(2)
  await evidence(page, 'auto-mobile-unknown-usage')
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '放弃', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  expect((await authority(page, id)).usage.calls.filter((call) => call.run === run)).toHaveLength(2)
})

test('连续三次实际 length 后暂停，刷新保留两次自动续接上限，手动继续同一 Run', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await chooseOption(page.getByRole('combobox', { name: '对话模式' }), 'chat')
  const id = (await page.evaluate(() => localStorage.getItem('aw-session')))!
  const run = await sendRun(page, '连续三次输出上限')
  await expect(page.getByRole('button', { name: '继续生成', exact: true })).toBeEnabled()
  const paused = await authority(page, id)
  expect(paused.state).toMatchObject({
    id: run,
    status: 'paused',
    truncated: true,
    reason: 'length',
  })
  expect(paused.runs).toHaveLength(1)
  expect(paused.usage.calls.filter((call) => call.run === run)).toHaveLength(3)
  const timeline = await events(page, id, run)
  expect(
    timeline.filter((event) => event.type === 'model.finished').map((event) => event.data)
  ).toEqual([
    expect.objectContaining({ finishReason: 'length', providerFinishReason: 'length' }),
    expect.objectContaining({ finishReason: 'length', providerFinishReason: 'length' }),
    expect.objectContaining({ finishReason: 'length', providerFinishReason: 'length' }),
  ])
  expect(
    timeline.filter((event) => event.type === 'run.auto_continued').map((event) => event.data)
  ).toEqual([expect.objectContaining({ count: 1 }), expect.objectContaining({ count: 2 })])
  await page.reload()
  await expect(page.locator('#notice')).toContainText('当前无法自动续接')
  await expect(page.getByRole('button', { name: '继续生成', exact: true })).toBeEnabled()
  for (const i of [1, 2, 3])
    await expect(page.getByText('正文片段 ' + i, { exact: true })).toHaveCount(1)
  await evidence(page, 'auto-desktop-third-pause')
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  await expect(page.getByText('达到单次输出上限，自动续接', { exact: true })).toHaveCount(2)
  await expect(page.getByText(/供应商结束码：length/)).toHaveCount(3)
  await evidence(page, 'auto-desktop-timeline')
  await page.getByRole('button', { name: '关闭运行详情' }).click()
  await page.getByRole('button', { name: '继续生成', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  const done = await authority(page, id)
  expect(done.runs).toHaveLength(1)
  expect(done.runs?.[0]).toMatchObject({ id: run, status: 'completed' })
  expect(done.usage.calls.filter((call) => call.run === run)).toHaveLength(4)
  expect(
    (await events(page, id, run)).filter((event) => event.type === 'run.auto_continued')
  ).toHaveLength(2)
  await expect(page.getByText('正文片段 4', { exact: true })).toHaveCount(1)
  await expect(
    page.locator('[data-role=user]').filter({ hasText: '连续三次输出上限' })
  ).toHaveCount(1)
})

test('真实慢首包、推理、正文与分片参数，批准后才执行；重载等待并停止不重发', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await chooseOption(page.getByRole('combobox', { name: '对话模式' }), 'agent')
  await chooseOption(page.getByRole('combobox', { name: '深度思考' }), 'high')
  const id = (await page.evaluate(() => localStorage.getItem('aw-session')))!
  const run = await sendRun(page, '流式阶段验证')
  const progress = page.getByRole('status', { name: '执行进度' })
  await expect(progress).toContainText('等待模型响应')
  await expect(
    page.locator('#notice').locator('..').getByText('执行中', { exact: true })
  ).toBeVisible()
  await expect(page.getByText('首段正文已到达', { exact: true })).toHaveCount(0)
  await evidence(page, 'reliability-waiting')
  await expect(progress).toContainText('正在接收模型推理')
  await expect(page.locator('[data-role=reasoning] summary')).toBeVisible()
  await expect(progress).toContainText('正在接收正文')
  await expect(page.getByText('首段正文已到达', { exact: true })).toBeVisible()
  await expect(progress).toContainText('正在生成工具参数')
  const card = page.locator('[data-tool-state="input-streaming"]')
  await expect(card).toBeVisible()
  await card.locator('summary').click()
  await expect(card.getByText('输入', { exact: true })).toHaveCount(0)
  await expect(card).not.toContainText('progress_')
  expect(
    (await events(page, id, run)).filter((event) => event.type === 'tool.execution.started')
  ).toHaveLength(0)
  await evidence(page, 'reliability-tool-input')
  const approval = page.getByRole('region', { name: '工具审批：project_command' })
  await expect(approval).toBeVisible()
  expect(
    (await events(page, id, run)).filter((event) => event.type === 'tool.execution.started')
  ).toHaveLength(0)
  await approval.getByRole('button', { name: '批准' }).click()
  await expect(progress).toContainText('正在执行工具')
  expect(
    (await events(page, id, run)).filter((event) => event.type === 'tool.execution.started')
  ).toHaveLength(1)
  await evidence(page, 'reliability-tool-executing')
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  const completed = await authority(page, id)
  expect(completed.runs?.[0]).toMatchObject({ id: run, status: 'completed' })
  const timeline = await events(page, id, run)
  const phases = timeline
    .filter((event) => event.type === 'run.activity')
    .map((event) => (event.data as { phase: string }).phase)
  expect(phases).toEqual(
    expect.arrayContaining([
      'waiting',
      'reasoning',
      'text',
      'tool-input',
      'tool-executing',
      'tool-finished',
    ])
  )
  expect(timeline.filter((event) => event.type === 'tool.execution.finished')).toHaveLength(1)
  await expect(page.getByText('首段正文已到达', { exact: true })).toHaveCount(1)
  const stopRun = await sendRun(page, '停止测试')
  await expect(progress).toContainText('等待模型响应')
  await page.reload()
  await expect(progress).toContainText('等待模型响应')
  await page.getByRole('button', { name: '停止', exact: true }).click()
  await expect.poll(async () => (await authority(page, id)).state.status).toBe('paused')
  expect(
    (await authority(page, id)).usage.calls.filter((call) => call.run === stopRun)
  ).toHaveLength(1)
  await expect(progress).toHaveCount(0)
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '放弃', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
})

test('网页承诺触发同一 Run 的真实补救，批准实际产物后才显示已交付', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await chooseOption(page.getByRole('combobox', { name: '对话模式' }), 'agent')
  const id = (await page.evaluate(() => localStorage.getItem('aw-session')))!
  const run = await sendRun(page, '实现一个小米汽车展示网页')
  const approval = page.getByRole('region', { name: '工具审批：artifact_create' })
  await expect(approval).toBeVisible({ timeout: 30000 })
  await expect(page.locator('#notice')).toContainText('自动补救已使用 1/1')
  await expect(page.locator('#notice')).not.toContainText('已交付')
  const root = '/api/sessions/' + id + '/artifacts'
  expect(await (await page.request.get(root)).json()).toEqual([])
  await evidence(page, 'reliability-delivery-pending')
  const pending = await authority(page, id)
  expect(pending.state).toMatchObject({
    id: run,
    status: 'awaiting',
    completionRepair: { run, count: 1, max: 1 },
  })
  expect(pending.runs?.[0]).toMatchObject({ id: run, delivery: { outcome: 'missing' } })
  await approval.getByRole('button', { name: '批准', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30000 })
  await expect(page.locator('#notice')).toContainText('已交付 · 网页')
  expect((await authority(page, id)).runs?.[0]).toMatchObject({
    id: run,
    status: 'completed',
    delivery: { outcome: 'verified', kind: 'artifact' },
  })
  const completed = await authority(page, id)
  expect(completed.runs).toHaveLength(1)
  const timeline = await events(page, id, run)
  expect(timeline.filter((event) => event.type === 'run.completion_repair')).toHaveLength(1)
  expect(timeline.filter((event) => event.type === 'model.started')).toHaveLength(3)
  expect(
    timeline.filter(
      (event) =>
        event.type === 'tool.execution.started' &&
        (event.data as { tool?: string }).tool === 'artifact_create'
    )
  ).toHaveLength(1)
  expect(timeline.filter((event) => event.type === 'run.completed')).toHaveLength(1)
  const artifacts = (await (await page.request.get(root)).json()) as ArtifactMeta[]
  expect(artifacts).toHaveLength(1)
  expect(artifacts[0]).toMatchObject({ name: 'xiaomi-demo.html', version: 1 })
  expect(completed.runs?.[0].delivery).toMatchObject({ artifactId: artifacts[0].id })
  const artifact = (await (await page.request.get(root + '/' + artifacts[0].id)).json()) as Artifact
  expect(artifact.content).toBe(
    '<!doctype html><html><body><main><h1>小米汽车展示</h1><p>合成测试内容，不代表实际车型参数。</p></main></body></html>'
  )
  await page.reload()
  await expect(page.locator('#notice')).toContainText('已交付 · 网页')
  await expect(
    page.locator('[data-role=user]').filter({ hasText: '实现一个小米汽车展示网页' })
  ).toHaveCount(1)
  await evidence(page, 'reliability-delivery-completed')
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  await expect(page.getByLabel('交付检查结果')).toContainText('已交付 · 网页')
  await expect(page.getByText('模型调用开始', { exact: true }).first()).toBeVisible()
  await expect(page.getByText(/声明工具 \d+/).first()).toBeVisible()
  await expect(page.getByText(/首事件 .*首正文 .*模型请求工具/).first()).toBeVisible()
  await expect(page.getByText('发现交付缺口，启动自动补救', { exact: true })).toBeVisible()
  await evidence(page, 'reliability-delivery-inspector')
  await page.getByRole('button', { name: '关闭运行详情' }).click()
  await page.getByRole('button', { name: '会话产物' }).click()
  await page.getByRole('button', { name: 'xiaomi-demo.html', exact: true }).click()
  const iframe = page.locator('iframe[title="隔离产物预览"]')
  await expect(
    page.frameLocator('iframe[title="隔离产物预览"]').getByRole('heading', { name: '小米汽车展示' })
  ).toBeVisible()
  await expect(iframe).toHaveAttribute('sandbox', '')
  expect(await iframe.evaluate((node: HTMLIFrameElement) => node.contentDocument === null)).toBe(
    true
  )
  await evidence(page, 'reliability-delivery-preview')
  await page.getByRole('button', { name: '源码', exact: true }).click()
  await expect(page.getByLabel('产物正文')).toContainText(artifact.content!)
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: '下载' }).click()
  const file = await download
  expect(file.suggestedFilename()).toBe('xiaomi-demo.html')
  expect(await readFile(await file.path(), 'utf8')).toBe(artifact.content)
})

test('移动深色网页补救未交付时真实暂停：刷新与手动恢复均不再自动补救', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await chooseOption(page.getByRole('combobox', { name: '对话模式' }), 'agent')
  await page.getByRole('button', { name: '外观', exact: true }).click()
  await page.getByRole('menuitemradio', { name: '深色', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'neutral-dark')
  await page.setViewportSize({ width: 390, height: 844 })
  const id = (await page.evaluate(() => localStorage.getItem('aw-session')))!
  const run = await sendRun(page, '实现一个小米汽车展示网页 补救失败')
  const notice = page.locator('#notice')
  await expect
    .poll(async () => (await authority(page, id)).state)
    .toMatchObject({ id: run, status: 'paused', reason: 'delivery-missing' })
  await expect(notice).toContainText('未核实本轮实际交付')
  await expect(notice).toContainText('自动补救已使用 1/1')
  await expect(notice).not.toContainText('已交付')
  await expect(page.locator('#send')).toHaveAccessibleName('恢复')
  const root = '/api/sessions/' + id + '/artifacts'
  const verifyPaused = async (calls: number) => {
    const session = await authority(page, id)
    expect(session.runs).toHaveLength(1)
    expect(session.state).toMatchObject({
      id: run,
      status: 'paused',
      reason: 'delivery-missing',
      completionRepair: { run, count: 1, max: 1 },
    })
    expect(session.usage.calls.filter((call) => call.run === run)).toHaveLength(calls)
    const timeline = await events(page, id, run)
    expect(timeline.filter((event) => event.type === 'model.started')).toHaveLength(calls)
    expect(timeline.filter((event) => event.type === 'run.completion_repair')).toHaveLength(1)
    expect(timeline.filter((event) => event.type === 'run.completed')).toHaveLength(0)
    expect(await (await page.request.get(root)).json()).toEqual([])
  }
  await verifyPaused(2)
  await page.reload()
  await expect(notice).toContainText('未核实本轮实际交付')
  await expect(notice).toContainText('自动补救已使用 1/1')
  await verifyPaused(2)
  await page.setViewportSize({ width: 375, height: 812 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await evidence(page, 'reliability-delivery-mobile-dark-paused')
  await page.getByRole('button', { name: '恢复', exact: true }).click()
  await expect
    .poll(
      async () => (await authority(page, id)).usage.calls.filter((call) => call.run === run).length
    )
    .toBe(3)
  await expect(page.locator('#send')).toHaveAccessibleName('恢复')
  await verifyPaused(3)
  await expect(
    page.locator('[data-role=user]').filter({ hasText: '实现一个小米汽车展示网页 补救失败' })
  ).toHaveCount(1)
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '放弃', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
})
