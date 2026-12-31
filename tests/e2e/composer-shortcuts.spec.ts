import { test, expect, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
async function shot(page: Page, name: string) {
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: join(process.env.AW_SCREENSHOTS, name + '.png') })
  }
}
test('@ 键盘选择真实文件、保存光标和草稿正文，普通发送只传相对路径与 SHA', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  const calls: string[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/chat')) calls.push(req.postData() ?? '')
  })
  await prompt.fill('分析 @reference-fixture/ 后续')
  for (let i = 0; i < ' 后续'.length; i++) await prompt.press('ArrowLeft')
  const suggestions = page.getByRole('listbox', { name: '文件建议' })
  await expect(suggestions.getByRole('option', { name: /index.ts/ })).toBeVisible()
  await expect(suggestions.getByRole('option', { name: /queue.txt/ })).toBeVisible()
  await shot(page, 'composer-mention')
  await prompt.press('ArrowDown')
  await expect(suggestions.getByRole('option', { name: /queue.txt/ })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  await prompt.press('ArrowUp')
  await prompt.press('Enter')
  await expect(
    page.getByRole('button', { name: '移除附件 reference-fixture/index.ts' })
  ).toBeVisible()
  await expect(prompt).toHaveValue('分析  后续')
  // controlled value 提交后实际恢复光标；等待真实位置，不放宽期望值。
  await expect.poll(() => prompt.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(3)
  expect(calls).toEqual([])
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  expect(calls).toHaveLength(1)
  expect(JSON.parse(calls[0]).workspaceReferences).toEqual([
    { path: 'reference-fixture/index.ts', sha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
  ])
  expect(JSON.parse(calls[0]).text).toBe('分析  后续')
  await expect(page.getByText(/reference-fixture\/index.ts.*工作区引用快照/).first()).toBeVisible()
})
test('斜杠打开设置、工作区/压缩确认等本地界面，不调用模型；未知命令正常发送', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  let chats = 0,
    compacts = 0
  page.on('request', (req) => {
    if (req.url().endsWith('/chat')) chats++
    if (req.url().includes('/compact')) compacts++
  })
  await prompt.fill('/')
  const commands = page.getByRole('listbox', { name: '指令建议' })
  await expect(commands.getByRole('option', { name: /skill-browser-skill/ })).toBeVisible()
  await expect(commands.getByRole('option', { name: /^\/skill\s+引用技能/ })).toBeVisible()
  await expect(commands.getByRole('option', { name: /^\/settings/ })).toBeVisible()
  await shot(page, 'composer-command')
  await prompt.press('Escape')
  await expect(commands).toHaveCount(0)
  await expect(prompt).toHaveValue('/')
  await prompt.fill('/skill')
  await prompt.press('Enter')
  await expect(page.getByRole('dialog', { name: '扩展管理' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Skills', exact: true })).toHaveAttribute(
    'data-state',
    'active'
  )
  expect(chats).toBe(0)
  await page.keyboard.press('Escape')
  await prompt.fill('/settings')
  await prompt.press('Enter')
  await expect(page.getByRole('dialog', { name: '工作台设置', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await prompt.fill('/files')
  await prompt.press('Enter')
  await expect(page.getByRole('region', { name: '工作区文件浏览' })).toBeVisible()
  await page.getByRole('button', { name: '关闭运行详情' }).click()
  await prompt.fill('/tasks')
  await expect(commands.getByText('任务中心')).toHaveCount(0)
  await expect(prompt).toHaveValue('/tasks')
  await expect(page.getByRole('dialog', { name: '任务中心', exact: true })).toHaveCount(0)
  await prompt.fill('/compact')
  await prompt.press('Enter')
  await expect(page.getByRole('dialog', { name: '压缩上下文？', exact: true })).toBeVisible()
  expect(compacts).toBe(0)
  expect(chats).toBe(0)
  const compact = page.getByRole('dialog', { name: '压缩上下文？', exact: true })
  await compact.getByRole('button', { name: '取消', exact: true }).click()
  await expect(compact).toHaveCount(0)
  await page.getByRole('button', { name: '关闭运行详情' }).click()
  await prompt.fill('/unknown')
  await expect(commands).toHaveCount(0)
  await prompt.press('Enter')
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  expect(chats).toBe(1)
  await page.getByRole('button', { name: /最近请求估算上下文/ }).click()
  await expect(page.getByText('上下文压缩', { exact: true })).toBeVisible()
  await expect(page.getByRole('dialog', { name: '压缩上下文？', exact: true })).toHaveCount(0)
})
test('移动端触摸引用、取消及 IME；延迟旧搜索响应不污染新草稿或会话', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  // 图标工具栏保留可访问名称且实际菜单仍展示当前状态；窄屏不换行。
  const composer = page.locator('#composer')
  const controls = [
    composer.getByRole('button', { name: '输入工具菜单' }),
    composer.getByRole('combobox', { name: '联网搜索模式' }),
    composer.getByRole('combobox', { name: '深度思考' }),
    composer.getByRole('combobox', { name: '对话模式' }),
    composer.getByRole('button', { name: '新会话配置' }),
  ]
  for (const width of [375, 390]) {
    await page.setViewportSize({ width, height: 844 })
    const boxes = await Promise.all(controls.map((control) => control.boundingBox()))
    for (const box of boxes) {
      expect(box?.width).toBeGreaterThanOrEqual(44)
      expect(box?.height).toBeGreaterThanOrEqual(44)
    }
    expect(new Set(boxes.map((box) => Math.round(box!.y))).size).toBe(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  const thinking = composer.getByRole('combobox', { name: '深度思考' })
  await expect(thinking).toHaveAccessibleDescription('当前：默认')
  await thinking.click()
  await expect(page.getByRole('option', { name: '默认', exact: true })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  await page.getByRole('option', { name: '高', exact: true }).click()
  await expect(thinking).toHaveAccessibleDescription('当前：高')
  await shot(page, 'composer-v3-mobile-icons')
  let oldSearch = 0
  await page.route('**/workspace/suggest?*', async (route) => {
    if (route.request().url().includes('index')) {
      oldSearch++
      await new Promise((r) => setTimeout(r, 800))
    }
    try {
      await route.continue()
    } catch {
      /* browser cancelled stale response */
    }
  })
  await prompt.fill('@index')
  await expect.poll(() => oldSearch).toBe(1)
  await prompt.fill('@reference-fixture/queue')
  const suggestions = page.getByRole('listbox', { name: '文件建议' })
  await expect(suggestions.getByRole('option', { name: /queue.txt/ })).toBeVisible()
  await expect(suggestions.getByRole('option', { name: /index.ts/ })).toHaveCount(0)
  await shot(page, 'composer-mention-mobile')
  await suggestions.getByRole('option', { name: /queue.txt/ }).click()
  await expect(
    page.getByRole('button', { name: '移除附件 reference-fixture/queue.txt' })
  ).toBeVisible()
  await page.getByRole('button', { name: '移除附件 reference-fixture/queue.txt' }).click()
  await prompt.fill('@reference-fixture/')
  await expect(suggestions.getByRole('option', { name: /index.ts/ })).toBeVisible()
  // 真浏览器事件模拟 IME；正在组合时 Enter 不执行快捷指令或发送。
  await prompt.dispatchEvent('compositionstart')
  await expect(suggestions).toHaveCount(0)
  await prompt.dispatchEvent('keydown', { key: 'Enter', isComposing: false })
  await prompt.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await prompt.dispatchEvent('compositionend')
  await expect(prompt).toHaveValue('@reference-fixture/')
  await prompt.fill('普通草稿')
  await expect(suggestions).toHaveCount(0)
  const before = await page.evaluate(() => localStorage.getItem('aw-session'))
  await prompt.fill('@index')
  await expect.poll(() => oldSearch).toBe(2)
  await prompt.fill('/new')
  await prompt.press('Enter')
  await expect.poll(() => page.evaluate(() => localStorage.getItem('aw-session'))).not.toBe(before)
  await expect(prompt).toHaveValue('')
  await expect(suggestions).toHaveCount(0)
})

test('仅引用文件也可发送；非折叠选择不触发补全', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  const suggestions = page.getByRole('listbox', { name: '文件建议' })
  await prompt.fill('@index')
  await expect(suggestions.getByRole('option', { name: /index.ts/ })).toBeVisible()
  await prompt.press('Shift+ArrowLeft')
  await expect(suggestions).toHaveCount(0)
  await prompt.press('ArrowRight')
  await expect(suggestions.getByRole('option', { name: /index.ts/ })).toBeVisible()
  await prompt.press('Enter')
  await expect(
    page.getByRole('button', { name: '移除附件 reference-fixture/index.ts' })
  ).toBeVisible()
  await expect(prompt).toHaveValue('')
  const submitted = page.waitForRequest((req) => req.url().endsWith('/chat'))
  await page.getByRole('button', { name: '发送消息' }).click()
  const body = (await submitted).postDataJSON()
  expect(body.workspaceReferences).toEqual([
    { path: 'reference-fixture/index.ts', sha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
  ])
  expect(body.text).toBe('')
  await expect(page.getByText(/reference-fixture\/index.ts.*工作区引用快照/).first()).toBeVisible()
})

test('选择文件后真实预览请求未完成，切换会话不应将引用写入新旧草稿', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  const before = await page.evaluate(() => localStorage.getItem('aw-session'))
  let requested = false
  let releasePreview!: () => void
  const gate = new Promise<void>((resolve) => {
    releasePreview = resolve
  })
  await page.route('**/workspace/file?*', async (route) => {
    requested = true
    await gate
    try {
      await route.continue()
    } catch {
      /* browser cancelled stale file preview */
    }
  })
  await prompt.fill('@index')
  await expect(page.getByRole('option', { name: /index.ts/ })).toBeVisible()
  await prompt.press('Enter')
  await expect.poll(() => requested).toBe(true)
  try {
    await freshBrowserSession(page)
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('aw-session')))
      .not.toBe(before)
    await prompt.fill('新会话草稿')
  } finally {
    releasePreview()
  }
  await expect(prompt).toHaveValue('新会话草稿')
  await expect(
    page.getByRole('button', { name: '移除附件 reference-fixture/index.ts' })
  ).toHaveCount(0)
  // 返回原会话时保留实际输入，不自动插入迟到的引用。
  await page
    .getByRole('navigation', { name: '历史会话' })
    .getByRole('button', { name: '新对话', exact: true })
    .nth(1)
    .click()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('aw-session'))).toBe(before)
  await expect(prompt).toHaveValue('@index')
  await expect(
    page.getByRole('button', { name: '移除附件 reference-fixture/index.ts' })
  ).toHaveCount(0)
})
