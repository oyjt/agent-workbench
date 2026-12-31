import { expect, test, type Page } from '@playwright/test'
import type { InstallationState } from '@agent-workbench/protocol/search'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { freshBrowserSession } from '../fixtures/browser-session.ts'

const endpoint = '/api/tools/installations'
const content =
  '---\nname: managed-browser-skill\ndescription: 浏览器受管安装测试\n---\n仅作为文本预览 <script>doNotExecuteManaged()</script>\n'

async function state(page: Page): Promise<InstallationState> {
  const response = await page.request.get(endpoint)
  expect(response.ok()).toBe(true)
  return response.json()
}
async function shot(page: Page, name: string) {
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: join(process.env.AW_SCREENSHOTS, name + '.png') })
  }
}

test('MCP 可信清单核对指纹、明确确认与卸载：不热启动、不改现有外部服务', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const initial = await state(page)
  const candidate = initial.candidates.find((item) => item.name === 'managed-fixture')!
  expect(candidate).toMatchObject({ installed: false, active: false, transport: 'stdio' })
  const requests: unknown[] = []
  page.on('request', (req) => {
    if (req.url().endsWith(endpoint + '/change')) requests.push(req.postDataJSON())
  })
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await page.getByRole('menuitem', { name: '扩展管理' }).click()
  await page.getByRole('tab', { name: 'MCP', exact: true }).click()
  const managed = page.getByRole('region', { name: '受管安装' })
  await expect(page.getByText('fixture', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '卸载 fixture', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '发现', exact: true }).click()
  await expect(managed.getByRole('button', { name: '安装 managed-fixture' })).toBeVisible()
  await shot(page, 'v10-p1-d-mcp-candidates')
  await managed.getByRole('button', { name: '安装 managed-fixture' }).click()
  const confirm = page.getByRole('dialog', { name: '确认安装受管工具' })
  await expect(confirm).toContainText(candidate.digest)
  await expect(confirm).toContainText(initial.revision)
  await expect(confirm).toContainText(candidate.source)
  await shot(page, 'v10-p1-d-mcp-confirmation')
  await confirm.getByRole('button', { name: '取消' }).click()
  expect(requests).toEqual([])
  expect((await state(page)).revision).toBe(initial.revision)
  await managed.getByRole('button', { name: '安装 managed-fixture' }).click()
  await confirm.getByRole('button', { name: '确认安装' }).click()
  await expect(confirm).toHaveCount(0)
  await expect(managed.getByText('已暂存 · 待重启')).toBeVisible()
  await expect(managed.getByText(/待重启：当前启动快照/)).toBeVisible()
  expect(requests[0]).toEqual({
    kind: 'mcp',
    action: 'install',
    name: candidate.name,
    digest: candidate.digest,
    revision: initial.revision,
    confirmed: true,
  })
  const pending = await state(page)
  expect(pending.mcp.find((item) => item.name === candidate.name)).toMatchObject({
    installed: true,
    active: false,
  })
  expect(pending.restartRequired).toBe(true)
  await shot(page, 'v10-p1-d-mcp-pending')
  await managed.getByRole('button', { name: '卸载 managed-fixture' }).click()
  const uninstall = page.getByRole('dialog', { name: '确认卸载受管工具' })
  await expect(uninstall).toContainText(candidate.digest)
  await shot(page, 'v10-p1-d-mcp-uninstall-confirmation')
  await uninstall.getByRole('button', { name: '确认卸载' }).click()
  await expect(uninstall).toHaveCount(0)
  expect((await state(page)).mcp).toEqual(initial.mcp)
  expect((await state(page)).restartRequired).toBe(initial.restartRequired)
  await expect(
    page
      .locator('section')
      .filter({ has: page.getByText('fixture', { exact: true }) })
      .getByRole('button', { name: '测试连接' })
  ).toHaveCount(1)
  await page.getByRole('button', { name: '发现', exact: true }).click()
  await expect(managed.getByRole('button', { name: '安装 managed-fixture' })).toBeVisible()
  // 同一服务的另一个管理请求先更新清单；旧确认必须被真实服务器拒绝且不能自动重试。
  await managed.getByRole('button', { name: '安装 managed-fixture' }).click()
  const external = await page.request.post(endpoint + '/change', { data: requests[0] })
  expect(external.ok()).toBe(true)
  await confirm.getByRole('button', { name: '确认安装' }).click()
  await expect(managed.getByRole('alert')).toContainText('请刷新受管清单')
  expect(requests).toHaveLength(3) // 安装、卸载、过期确认；独立 API 请求不计入页面事件
  await managed.getByRole('button', { name: '刷新受管清单' }).click()
  await page.getByRole('button', { name: '已安装', exact: true }).click()
  await expect(managed.getByText('已暂存 · 待重启')).toBeVisible()
  await managed.getByRole('button', { name: '卸载 managed-fixture' }).click()
  await uninstall.getByRole('button', { name: '确认卸载' }).click()
  await page.getByRole('button', { name: '发现', exact: true }).click()
  await expect(managed.getByRole('button', { name: '安装 managed-fixture' })).toBeVisible()
  expect((await state(page)).revision).toBe(initial.revision)
})

test('SKILL.md 本地文件导入：拒绝其他格式，原文安全预览，确认暂存后可卸载', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const initial = await state(page)
  const writes: unknown[] = []
  let previews = 0
  page.on('request', (req) => {
    if (req.url().endsWith(endpoint + '/change')) writes.push(req.postDataJSON())
    if (req.url().endsWith(endpoint + '/skills/preview')) previews++
  })
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await page.getByRole('menuitem', { name: '扩展管理' }).click()
  await page.getByRole('tab', { name: 'Skills', exact: true }).click()
  const managed = page.getByRole('region', { name: '受管安装' })
  const input = managed.getByLabel('选择 SKILL.md')
  await expect(managed.getByRole('button', { name: '导入 SKILL.md' })).toBeEnabled()
  await input.setInputFiles({
    name: 'install.js',
    mimeType: 'text/javascript',
    buffer: Buffer.from(content),
  })
  await expect(managed.getByRole('alert')).toContainText('仅接受')
  expect(previews).toBe(0)
  await input.setInputFiles({
    name: 'SKILL.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('无有效元数据'),
  })
  await expect(managed.getByRole('alert')).toContainText('技能文件校验失败')
  expect(previews).toBe(1)
  await input.setInputFiles({
    name: 'SKILL.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(content),
  })
  const confirm = page.getByRole('dialog', { name: '确认安装受管工具' })
  await expect(confirm).toContainText('managed-browser-skill')
  await expect(confirm.locator('pre')).toHaveText(content.trimEnd())
  expect(await page.locator('script').filter({ hasText: 'doNotExecuteManaged()' }).count()).toBe(0)
  await expect(confirm).toContainText(initial.revision)
  await shot(page, 'v10-p1-d-skill-confirmation')
  await confirm.getByRole('button', { name: '取消' }).click()
  expect(writes).toEqual([])
  expect((await state(page)).revision).toBe(initial.revision)
  await input.setInputFiles({
    name: 'SKILL.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(content),
  })
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: '确认安装' }).click()
  await expect(confirm).toHaveCount(0)
  await expect(managed.getByText('已暂存 · 待重启')).toBeVisible()
  const pending = await state(page)
  const installed = pending.skills.find((item) => item.name === 'managed-browser-skill')!
  expect(installed).toMatchObject({ installed: true, active: false })
  expect(writes[0]).toEqual({
    kind: 'skill',
    action: 'install',
    name: installed.name,
    digest: installed.digest,
    revision: initial.revision,
    confirmed: true,
    content,
  })
  await expect(page.getByText('browser-skill', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '卸载 browser-skill', exact: true })).toHaveCount(0)
  await shot(page, 'v10-p1-d-skill-pending')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('dialog', { name: '扩展管理' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await shot(page, 'v10-p1-d-mobile')
  await managed.getByRole('button', { name: '卸载 managed-browser-skill' }).click()
  await page
    .getByRole('dialog', { name: '确认卸载受管工具' })
    .getByRole('button', { name: '确认卸载' })
    .click()
  await expect(managed.getByText('当前没有受管安装。')).toBeVisible()
  expect((await state(page)).skills).toEqual(initial.skills)
})
