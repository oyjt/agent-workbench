import { chooseOption } from '../fixtures/select-field.ts'
import { test, expect, type Page } from '@playwright/test'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
import { builtInThemes } from '@agent-workbench/protocol/theme'
import { mkdirSync } from 'node:fs'
async function screen(page: Page, name: string) {
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/' + name + '.png' })
  }
}
async function start(page: Page) {
  await page.goto('/')
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled({ timeout: 30_000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30_000 })
}
async function askTool(page: Page) {
  await page.getByRole('textbox', { name: '输入消息' }).fill('使用工具修改文件')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(
    page.getByRole('region', { name: '工具审批：replace_text', exact: true })
  ).toBeVisible({ timeout: 15000 })
}
test('真实流式审批、切换主题不中断会话、持久用量与刷新', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await start(page)
  await freshBrowserSession(page)
  await askTool(page)
  const id = await page.evaluate(() => localStorage.getItem('aw-session'))
  await page.getByRole('button', { name: '外观', exact: true }).click()
  await page.getByRole('menuitem', { name: '主题设置' }).click()
  await page.getByText('经典与自定义主题', { exact: true }).click()
  await page.getByRole('button', { name: 'Dracula', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dracula')
  await page.getByRole('button', { name: '应用主题' }).click()
  await expect(
    page.getByRole('region', { name: '工具审批：replace_text', exact: true })
  ).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('aw-session'))).toBe(id)
  await screen(page, '01-approval-dark')
  // 让会话列表请求保持未完成，验证流式消息切换到权威历史时不会重复展示。
  let listPending = false
  let releaseList!: () => void
  const listGate = new Promise<void>((resolve) => {
    releaseList = resolve
  })
  await page.route('**/api/sessions', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue()
      return
    }
    listPending = true
    await listGate
    await route.continue()
  })
  try {
    await page.getByRole('button', { name: '批准', exact: true }).click()
    await expect.poll(() => listPending, { timeout: 15000 }).toBe(true)
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    )
    await expect(page.getByText('任务完成：已处理', { exact: true })).toHaveCount(1)
  } finally {
    releaseList()
  }
  // 等待请求真正通过及会话恢复可输入，再移除路由。
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await page.unroute('**/api/sessions')
  await expect(page.getByText('任务完成：已处理', { exact: true })).toBeVisible({ timeout: 15000 })
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  await page.getByRole('button', { name: 'Token 用量', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Token 与缓存' })).toBeVisible()
  await expect(page.getByText('已返回用量 2/2 次', { exact: false })).toBeVisible()
  await expect(page.getByText('60.0%', { exact: true })).toBeVisible()
  await screen(page, '02-usage-metrics')
  await page.getByRole('button', { name: '执行记录', exact: true }).click()
  await expect(page.getByRole('heading', { name: '执行事件' })).toBeVisible()
  const completeEvent = page.getByText('运行完成', { exact: true })
  await expect(completeEvent).toBeVisible({ timeout: 15000 })
  await completeEvent.click()
  await expect(page.getByText('run.completed', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText('任务完成：已处理', { exact: true })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dracula')
  expect(errors).toEqual([])
})
test('自定义主题预览、JSON 导入导出、非法 CSS 拒绝与持久化', async ({ page }) => {
  await start(page)
  const id = await page.evaluate(() => localStorage.getItem('aw-session'))
  await page.getByRole('button', { name: '外观', exact: true }).click()
  await page.getByRole('menuitem', { name: '主题设置' }).click()
  const valid = {
    ...builtInThemes[0],
    id: 'custom-e2e',
    name: 'E2E 自定义',
    tokens: { ...builtInThemes[0].tokens, primary: '#123456' },
  }
  const input = page.getByLabel('导入主题文件')
  await input.setInputFiles({
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({ ...valid, tokens: { ...valid.tokens, primary: 'url(https://evil.test)' } })
    ),
  })
  await expect(page.getByRole('alert')).toBeVisible()
  await input.setInputFiles({
    name: 'theme.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(valid)),
  })
  await expect(page.getByRole('textbox', { name: '自定义主题名称' })).toHaveValue(valid.name)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'custom-e2e')
  await page.getByRole('button', { name: '保存自定义主题' }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出当前' }).click()
  expect((await download).suggestedFilename()).toBe('custom-e2e.json')
  await screen(page, '03-theme-manager')
  await page.keyboard.press('Escape')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'custom-e2e')
  expect(
    await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--primary').trim()
    )
  ).toBe('#123456')
  expect(await page.evaluate(() => localStorage.getItem('aw-session'))).toBe(id)
})
test('移动端统一会话计划，刷新后持久展示，无横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await start(page)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('button', { name: '打开侧栏' }).click()
  await expect(page.locator('#new-chat')).toBeVisible()
  await page.getByRole('button', { name: '关闭侧栏', exact: true }).click()
  await page.getByRole('textbox', { name: '输入消息' }).fill('生成执行计划')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('button', { name: /执行计划 · 1\/2/ })).toBeVisible({
    timeout: 20000,
  })
  await page.reload()
  await expect(page.getByRole('button', { name: /执行计划 · 1\/2/ })).toBeVisible()
  await screen(page, '04-mobile-plan')
})

test('选择新会话模型、刷新后保留原会话模型', async ({ page }) => {
  await start(page)
  const original = await page.evaluate(() => localStorage.getItem('aw-session'))
  await freshBrowserSession(page)
  await page.getByLabel('新会话配置').click()
  await chooseOption(page.getByRole('combobox', { name: '新会话模型' }), 'secondary')
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await expect(page.locator('#model')).toContainText('compatible / browser-secondary')
  const selected = await page.evaluate(() => localStorage.getItem('aw-session'))
  expect(selected).not.toBe(original)
  await page.reload()
  await expect(page.locator('#model')).toContainText('compatible / browser-secondary')
  expect(await page.evaluate(() => localStorage.getItem('aw-session'))).toBe(selected)
})

test('真实后台命令审批、状态刷新及输出持久化', async ({ page }) => {
  await start(page)
  await page.getByRole('textbox', { name: '输入消息' }).fill('后台检查')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('region', { name: '工具审批：start_job', exact: true })).toBeVisible({
    timeout: 15000,
  })
  await page.getByRole('button', { name: '批准', exact: true }).click()
  await expect(page.getByText('check · 已完成', { exact: true })).toBeVisible({ timeout: 15000 })
  await page.getByText('check · 已完成', { exact: true }).click()
  await expect(page.getByText(/browser-job-ok/)).toBeVisible()
  await page.reload()
  await expect(page.getByText('check · 已完成', { exact: true })).toBeVisible()
})

test('内置风格与模式独立切换，真实流式 Markdown 与安全渲染', async ({ page }) => {
  const errors: string[] = []
  const remote: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (r.url().includes('evil.example')) remote.push(r.url())
  })
  await start(page)
  await page.getByRole('button', { name: '外观', exact: true }).click()
  await page.getByRole('menuitem', { name: '主题设置' }).click()
  await page.getByText('经典与自定义主题', { exact: true }).click()
  await page.getByRole('button', { name: 'Claude 风格', exact: true }).click()
  await page.getByRole('button', { name: '深色', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'claude-dark')
  await page.getByRole('button', { name: '应用主题' }).click()
  await page.getByRole('textbox', { name: '输入消息' }).fill('展示 Markdown')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('heading', { name: 'Markdown 验证' })).toBeVisible({ timeout: 20000 })
  await expect(page.getByRole('table')).toBeVisible()
  await expect(page.getByText('const result = 42', { exact: false })).toBeVisible()
  await expect(page.locator('.katex')).toBeVisible({ timeout: 20000 })
  await expect(page.getByRole('img', { name: 'Mermaid chart' })).toBeVisible({ timeout: 20000 })
  await expect(page.getByText('远程图片', { exact: false })).toBeVisible()
  expect(remote).toEqual([])
  expect(errors).toEqual([])
  await screen(page, '05-markdown-claude')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Markdown 验证' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'claude-dark')
})

test('会话搜索、重命名、置顶、分支、归档、导入和导出', async ({ page }) => {
  await start(page)
  const previous = await page.evaluate(() => localStorage.getItem('aw-session'))
  await page.locator('#new-chat').click()
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('aw-session')))
    .not.toBe(previous)
  await page.getByRole('textbox', { name: '输入消息' }).fill('会话验收 alpha')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  const original = await page.evaluate(() => localStorage.getItem('aw-session'))
  await page.getByRole('button', { name: '会话操作 会话验收 alpha' }).click()
  await page.getByRole('menuitem', { name: '重命名' }).click()
  await page.getByRole('textbox', { name: '会话名称' }).fill('验收项目会话')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.getByRole('button', { name: '搜索会话', exact: true }).click()
  await page.getByRole('textbox', { name: '搜索会话' }).fill('验收项目')
  await expect(page.getByRole('option', { name: '验收项目会话', exact: true })).toBeVisible()
  await screen(page, '08-search')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: '会话操作 验收项目会话' }).click()
  await page.getByRole('menuitem', { name: '置顶', exact: true }).click()
  await page.getByRole('button', { name: '编辑并创建分支' }).click()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toHaveValue('会话验收 alpha')
  const branch = await page.evaluate(() => localStorage.getItem('aw-session'))
  expect(branch).not.toBe(original)
  await expect(page.getByRole('button', { name: '验收项目会话 · 分支', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '会话操作 验收项目会话 · 分支' }).click()
  await page.getByRole('menuitem', { name: '删除', exact: true }).click()
  await page.getByRole('button', { name: '删除会话' }).click()
  await expect(page.getByRole('button', { name: '验收项目会话 · 分支', exact: true })).toHaveCount(
    0
  )
  await page.getByRole('button', { name: '验收项目会话', exact: true }).click()
  await page.getByRole('button', { name: '会话操作 验收项目会话' }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: '导出 JSON' }).click()
  expect((await download).suggestedFilename()).toMatch(/\.json$/)
  await page.getByRole('button', { name: '会话操作 验收项目会话' }).click()
  await page.getByRole('menuitem', { name: '归档', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeDisabled()
  await page.getByRole('button', { name: '搜索会话', exact: true }).click()
  await page.getByRole('button', { name: '已归档', exact: true }).click()
  const archivedResult = page.getByRole('option', { name: '验收项目会话', exact: true })
  await expect(archivedResult).toBeVisible()
  await archivedResult.locator('..').getByRole('button', { name: '恢复', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(
    page.locator('#sidebar').getByRole('button', { name: '导入会话', exact: true })
  ).toHaveCount(0)
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '会话数据', exact: true }).click()
  await page.getByLabel('导入会话文件').setInputFiles({
    name: 'transcript.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        version: 1,
        title: '导入会话',
        messages: [
          { role: 'user', text: '导入内容' },
          { role: 'assistant', text: '导入回答' },
        ],
      })
    ),
  })
  await expect(page.getByText('导入回答', { exact: true })).toBeVisible()
  await expect(
    page
      .getByRole('navigation', { name: '历史会话' })
      .getByRole('button', { name: '导入会话', exact: true })
  ).toBeVisible()
})

test('真实设置保存新的模型和只读工作区，选择后创建运行会话', async ({ page }) => {
  await start(page)
  const original = await page.request.get('/api/settings').then((r) => r.json())
  const originalRoot = original.workspaces.workspaces[0].root
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '添加模型' }).click()
  const newIndex = original.models.profiles.length + 1
  await page.getByRole('textbox', { name: '模型名称 ' + newIndex }).fill('E2E 模型')
  await page.getByRole('textbox', { name: '模型标识 ' + newIndex }).fill('browser-third')
  await chooseOption(page.getByRole('combobox', { name: 'Provider ' + newIndex }), 'compatible')
  const card = page.getByRole('heading', { name: 'E2E 模型' }).locator('..').locator('..')
  await card.getByLabel('Base URL（可选）').fill(original.models.profiles[0].baseURL)
  await card.getByLabel('API Key 环境变量（可选）').fill(original.models.profiles[0].apiKeyEnv)
  await page.getByRole('button', { name: '保存设置' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 15000 })
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '工作区与权限', exact: true }).click()
  await page.getByRole('button', { name: '添加工作区' }).click()
  await page.getByRole('textbox', { name: '工作区名称 2' }).fill('只读项目')
  await page.getByRole('textbox', { name: '工作区路径 2' }).fill(originalRoot)
  await page.getByRole('button', { name: '保存设置' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 15000 })
  await freshBrowserSession(page)
  await page.getByLabel('新会话配置').click()
  await chooseOption(page.getByRole('combobox', { name: '新会话模型' }), { label: 'E2E 模型' })
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await chooseOption(page.getByRole('combobox', { name: '新会话工作区' }), {
    label: '只读项目 · 只读',
  })
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await expect(page.locator('#model')).toContainText('browser-third')
  await expect(page.locator('#model')).toContainText('browser-third')
  await page.getByRole('textbox', { name: '输入消息' }).fill('分析项目')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByText('任务完成：已处理', { exact: true })).toBeVisible()
})

test('附件上传、图片预览与 Agent 结构化提问在同一运行协议中生效', async ({ page }) => {
  await start(page)
  await freshBrowserSession(page)
  await page.getByLabel('新会话配置').click()
  await chooseOption(page.getByRole('combobox', { name: '新会话模型' }), 'browser')
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  const previous = await page.evaluate(() => localStorage.getItem('aw-session'))
  await page.locator('#new-chat').click()
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('aw-session')))
    .not.toBe(previous)
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/r1sAAAAASUVORK5CYII=',
    'base64'
  )
  await page.getByLabel('选择附件').setInputFiles([
    { name: '需求.md', mimeType: 'text/markdown', buffer: Buffer.from('制定方案') },
    { name: 'pixel.png', mimeType: 'image/png', buffer: png },
  ])
  await expect(page.getByRole('button', { name: '移除附件 需求.md' })).toBeVisible()
  await page.getByRole('textbox', { name: '输入消息' }).fill('分析附件')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled({ timeout: 15000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 15000 })
  await expect(page.getByText(/pixel\.png ·/)).toBeVisible()
  await page.getByText(/pixel\.png ·/).click()
  await expect(page.getByRole('img', { name: 'pixel.png' })).toBeVisible()
  await page.getByRole('textbox', { name: '输入消息' }).fill('需要我选择')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByText('请选择实施方案', { exact: true })).toBeVisible({ timeout: 15000 })
  await expect(page.getByRole('button', { name: '提交回答' })).toBeDisabled()
  await page.getByRole('radio', { name: '方案 B' }).check()
  await page.getByRole('button', { name: '提交回答' }).click()
  await expect(page.getByText('已选择：方案 B', { exact: true })).toBeVisible({ timeout: 15000 })
  await page.reload()
  await expect(page.getByText('已选择：方案 B', { exact: true })).toBeVisible()
  await expect(page.getByText(/pixel\.png ·/)).toBeVisible()
})

test('统一界面布局、桌面侧栏折叠、键盘搜索、附件拖放与剪贴板共用输入协议', async ({ page }) => {
  await start(page)
  const previous = await page.evaluate(() => localStorage.getItem('aw-session'))
  await page.locator('#new-chat').click()
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('aw-session')))
    .not.toBe(previous)
  await expect(page.getByRole('heading', { name: '今天想完成什么？' })).toBeVisible()
  const bounds = await page.locator('#composer').boundingBox()
  expect(bounds!.y).toBeLessThan(650)
  await screen(page, '06-unified-welcome')
  await page.getByRole('button', { name: '关闭侧栏', exact: true }).click()
  await expect(page.locator('#sidebar')).toBeHidden()
  await page.reload()
  await expect(page.locator('#sidebar')).toBeHidden()
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('textbox', { name: '搜索会话' })).toBeFocused()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '打开侧栏' }).click()
  await expect(
    page.getByRole('navigation', { name: '历史会话' }).getByRole('heading', { name: '今天' })
  ).toBeVisible()
  const input = page.getByRole('textbox', { name: '输入消息' })
  await input.fill('附件交互验证\n' + '换行测试\n'.repeat(5))
  const expanded = await input.boundingBox()
  expect(expanded!.height).toBeGreaterThan(80)
  await input.fill('附件交互验证')
  const data = await page.evaluateHandle(() => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['drag example'], '拖放.txt', { type: 'text/plain' }))
    return transfer
  })
  await page.locator('#composer').dispatchEvent('drop', { dataTransfer: data })
  await expect(page.getByRole('button', { name: '移除附件 拖放.txt' })).toBeVisible()
  await expect(page.getByRole('button', { name: '输入工具菜单' })).toBeEnabled()
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await expect(page.getByRole('menuitem', { name: '添加附件' })).toBeEnabled()
  await page.keyboard.press('Escape')
  // 使用浏览器原生 ClipboardEvent；通用 dispatchEvent 不保证携带 clipboardData。
  await input.evaluate((el) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['paste example'], '粘贴.txt', { type: 'text/plain' }))
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
    )
  })
  await expect(page.getByRole('button', { name: '移除附件 粘贴.txt' })).toBeVisible()
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(input).toBeEnabled({ timeout: 15000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 15000 })
  await expect(page.getByText(/拖放\.txt ·/)).toBeVisible()
  await expect(page.getByText(/粘贴\.txt ·/)).toBeVisible()
  await expect(page.locator('article[data-role="user"]')).toHaveCount(1)
  await expect(page.locator('article[data-role="assistant"]')).toBeVisible()
  const replyDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: '下载回复 Markdown' }).click()
  expect((await replyDownload).suggestedFilename()).toBe('agent-response.md')
  const light = await page.locator('#composer').boundingBox()
  await page.getByRole('button', { name: '外观', exact: true }).click()
  await page.getByRole('menuitem', { name: '主题设置' }).click()
  await page.getByText('经典与自定义主题', { exact: true }).click()
  await page.getByRole('button', { name: 'Kimi 风格', exact: true }).click()
  await page.getByRole('button', { name: '深色', exact: true }).click()
  await page.getByRole('button', { name: '应用主题' }).click()
  const dark = await page.locator('#composer').boundingBox()
  expect(dark!.width).toBeCloseTo(light!.width, 0)
  expect(dark!.height).toBeCloseTo(light!.height, 0)
  await screen(page, '07-unified-chat')
})
