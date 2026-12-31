import { test, expect, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { freshBrowserSession } from '../fixtures/browser-session.ts'

async function shot(page: Page, name: string) {
  if (!process.env.AW_SCREENSHOTS) return
  mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
  await page.screenshot({ path: join(process.env.AW_SCREENSHOTS, name + '.png') })
}

test('单一扩展入口、真实本地状态筛选与权限诊断；手机深色布局与 Composer 命令', async ({ page }) => {
  let chats = 0
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/chat')) chats++
  })
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  await prompt.fill('保留草稿')
  await expect(
    page.locator('#sidebar').getByRole('button', { name: '扩展管理', exact: true })
  ).toHaveCount(1)
  await page.locator('#sidebar').getByRole('button', { name: '扩展管理', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '扩展管理' })
  await expect(dialog.getByRole('tab', { name: 'Skills', exact: true })).toHaveAttribute(
    'data-state',
    'active'
  )
  await expect(dialog.getByRole('button', { name: '已安装', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  await expect(dialog.getByText('browser-skill', { exact: true })).toBeVisible()
  const filter = dialog.getByRole('textbox', { name: '筛选本地扩展' })
  await filter.fill('browser-skill')
  await expect(dialog.getByText('browser-skill', { exact: true })).toBeVisible()
  await expect(dialog.getByText('document-generation', { exact: true })).toHaveCount(0)
  await filter.fill('not-existing-extension')
  await expect(dialog.getByText('没有匹配的技能。')).toBeVisible()
  await filter.fill('')
  await shot(page, 'extension-e-desktop-skills')
  await dialog.getByRole('tab', { name: '工具', exact: true }).click()
  await filter.fill('ask_user')
  await expect(dialog.getByText('ask_user', { exact: true })).toBeVisible()
  await expect(dialog.getByText('artifact_create', { exact: true })).toHaveCount(0)
  await expect(dialog.getByText(/Run.*运行时绑定/)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(prompt).toHaveValue('保留草稿')
  expect(chats).toBe(0)
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('tab', { name: '外观', exact: true }).click()
  await page.getByRole('button', { name: '深色', exact: true }).click()
  await page.getByRole('button', { name: '应用主题' }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await page.getByRole('menuitem', { name: '扩展管理' }).click()
  await expect(dialog.getByText('browser-skill', { exact: true })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'neutral-dark')
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await shot(page, 'extension-e-mobile-dark')
  await page.keyboard.press('Escape')
  await prompt.fill('/')
  const options = page.getByRole('listbox', { name: '指令建议' })
  await expect(options.getByRole('option', { name: /skill-browser-skill/ })).toBeVisible()
  await prompt.fill('/browser')
  await expect(options.getByRole('option', { name: /skill-browser-skill/ })).toBeVisible()
  await shot(page, 'extension-e-mobile-command')
  await prompt.press('Enter')
  await expect(page.locator('#composer')).toContainText('技能 ·')
  expect(chats).toBe(0)
  await page.getByRole('button', { name: '移除附件 browser-skill' }).click()
  await expect(page.locator('#composer')).not.toContainText('技能 ·')
})

test('公开目录 UI 请求边界：成功、空、失败、分页失败重试和跨分类旧响应', async ({ page }) => {
  // 仅拦截公开索引 HTTP 响应以确定性测试边界；不调用网络来源、不伪造安装/授权。其余接口是真实工作台。
  const records: string[] = []
  let retry = false
  let resolveDelayed!: () => void
  const delayed = new Promise<void>((r) => (resolveDelayed = r))
  await page.route('**/api/tools/installations/mcp/discover?*', async (route) => {
    const url = new URL(route.request().url()),
      q = url.searchParams.get('q') ?? '',
      cursor = url.searchParams.get('cursor')
    records.push('m:' + q + ':' + (cursor ?? ''))
    const candidate = (name: string) => ({
      id: 'a'.repeat(64),
      name,
      version: '1.0.0',
      description: '公开索引测试元数据',
      endpoint: 'https://example.com/mcp',
      installable: true,
    })
    if (q === 'delay') {
      await delayed
      await route
        .fulfill({ json: { servers: [candidate('OLD_DELAYED_CANDIDATE')] } })
        .catch(() => {})
    } else if (q === 'fail' || (cursor && !retry))
      await route.fulfill({ status: 503, json: { error: 'fixture-network' } })
    else if (q === 'empty') await route.fulfill({ json: { servers: [] } })
    else if (cursor) await route.fulfill({ json: { servers: [candidate('第二页服务')] } })
    else await route.fulfill({ json: { servers: [candidate('第一页服务')], cursor: 'next' } })
  })
  await page.route('**/api/tools/installations/skills/discover?*', async (route) => {
    const url = new URL(route.request().url()),
      q = url.searchParams.get('q'),
      source = url.searchParams.get('source')
    records.push('s:' + source + ':' + q)
    if (q === 'fail') await route.fulfill({ status: 503, json: { error: 'fixture-network' } })
    else if (q === 'empty') await route.fulfill({ json: [] })
    else
      await route.fulfill({
        json: [
          { name: 'sample-skill', source, repository: 'owner/repo', description: '测试目录元数据' },
        ],
      })
  })
  try {
    await page.goto('/')
    await freshBrowserSession(page)
    await page.locator('#sidebar').getByRole('button', { name: '扩展管理', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '扩展管理' })
    const managed = dialog.getByRole('region', { name: '受管安装' })
    await expect(dialog.getByText('browser-skill', { exact: true })).toBeVisible()
    expect(records).toEqual([])
    await dialog.getByRole('button', { name: '发现', exact: true }).click()
    await expect(managed.getByRole('button', { name: '导入 SKILL.md' })).toBeVisible()
    const skillInput = managed.getByRole('textbox', { name: '技能目录搜索词' })
    await skillInput.fill('hello')
    await managed.getByRole('button', { name: '查找技能' }).click()
    await expect(managed.getByText('sample-skill', { exact: true })).toBeVisible()
    await managed.getByRole('combobox', { name: '技能目录来源' }).click()
    await page.getByRole('option', { name: '腾讯 SkillHub' }).click()
    await expect(managed.getByText('sample-skill', { exact: true })).toHaveCount(0)
    await skillInput.fill('empty')
    await managed.getByRole('button', { name: '查找技能' }).click()
    await expect(managed.getByText('没有找到匹配的公开技能。')).toBeVisible()
    await skillInput.fill('fail')
    await managed.getByRole('button', { name: '查找技能' }).click()
    await expect(managed.getByRole('alert')).toContainText('固定 GitHub 版本也需要网络')
    await expect(managed.getByRole('button', { name: '导入 SKILL.md' })).toBeEnabled()
    await dialog.getByRole('tab', { name: 'MCP', exact: true }).click()
    await dialog.getByRole('button', { name: '发现', exact: true }).click()
    const mcpInput = managed.getByRole('textbox', { name: '搜索官方 MCP Registry' })
    await mcpInput.fill('first')
    await managed.getByRole('button', { name: '查询 Registry' }).click()
    await expect(managed.getByText(/第一页服务/)).toBeVisible()
    await managed.getByRole('button', { name: '下一页' }).click()
    await expect(managed.getByRole('alert')).toContainText('加载下一页失败')
    await expect(managed.getByText(/第一页服务/)).toBeVisible()
    await expect(managed.getByRole('button', { name: '预览安装' })).toBeDisabled()
    await shot(page, 'extension-e-registry-stale')
    retry = true
    await managed.getByRole('button', { name: '重试下一页' }).click()
    await expect(managed.getByText(/第二页服务/)).toBeVisible()
    await expect(managed.getByRole('button', { name: '预览安装' })).toBeEnabled()
    await mcpInput.fill('fail')
    await expect(managed.getByText(/第二页服务/)).toHaveCount(0)
    await managed.getByRole('button', { name: '查询 Registry' }).click()
    await expect(managed.getByRole('alert')).toContainText('官方 MCP Registry 不可达')
    await expect(managed.getByRole('button', { name: '预览安装' })).toHaveCount(0)
    await expect(managed.getByRole('button', { name: '下一页' })).toHaveCount(0)
    await mcpInput.fill('empty')
    await managed.getByRole('button', { name: '查询 Registry' }).click()
    await expect(managed.getByText('没有找到匹配的公开 MCP 服务。')).toBeVisible()
    await mcpInput.fill('delay')
    await managed.getByRole('button', { name: '查询 Registry' }).click()
    await expect.poll(() => records.includes('m:delay:')).toBe(true)
    await dialog.getByRole('tab', { name: 'Plugins', exact: true }).click()
    resolveDelayed()
    await expect(managed.getByRole('button', { name: '导入插件目录' })).toBeVisible()
    await dialog.getByRole('tab', { name: 'MCP', exact: true }).click()
    await dialog.getByRole('button', { name: '发现', exact: true }).click()
    await expect(managed.getByText(/OLD_DELAYED_CANDIDATE/)).toHaveCount(0)
    expect(records).toEqual([
      's:skills.sh:hello',
      's:skillhub:empty',
      's:skillhub:fail',
      'm:first:',
      'm:first:next',
      'm:first:next',
      'm:fail:',
      'm:empty:',
      'm:delay:',
    ])
  } finally {
    resolveDelayed()
  }
})
