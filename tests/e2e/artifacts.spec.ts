import { chooseOption } from '../fixtures/select-field.ts'
import { test, expect } from '@playwright/test'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
import { readFile } from 'node:fs/promises'
import { mkdirSync } from 'node:fs'

test('真实产物工具审批、纯文本预览、编辑冲突、下载及刷新恢复', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  await expect(prompt).toBeEnabled({ timeout: 30000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30000 })
  await prompt.fill('生成文本产物')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(
    page.getByRole('region', { name: '工具审批：artifact_create', exact: true })
  ).toBeVisible({ timeout: 15000 })
  const session = await page.evaluate(() => localStorage.getItem('aw-session'))
  const root = '/api/sessions/' + session + '/artifacts'
  expect(await (await page.request.get(root)).json()).toEqual([])
  await page.getByRole('button', { name: '批准', exact: true }).click()
  await expect(prompt).toBeEnabled({ timeout: 15000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 15000 })
  await expect(page.getByText('任务完成：已处理', { exact: true })).toBeVisible()
  let hostileRequest = false
  await page.route('https://evil.example/**', async (route) => {
    hostileRequest = true
    await route.abort()
  })
  await page.getByRole('button', { name: '会话产物' }).click()
  await page.getByRole('button', { name: '交付.md' }).click()
  const rendered = page.getByRole('region', { name: '产物预览' })
  await expect(rendered.getByRole('heading', { name: '交付报告' })).toBeVisible()
  await expect(rendered.locator('img, a, iframe, script')).toHaveCount(0)
  await expect(rendered).toContainText('外部链接')
  await expect(rendered).toContainText('未自动加载')
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/artifact-markdown.png' })
  }
  await page.getByRole('button', { name: '源码', exact: true }).click()
  const preview = page.getByLabel('产物正文')
  await expect(preview).toContainText('<img src=')
  await expect(preview.locator('img')).toHaveCount(0)
  expect(hostileRequest).toBe(false)
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  await page.getByRole('textbox', { name: '编辑产物正文' }).fill('# 用户编辑的报告')
  await page.getByRole('button', { name: '保存产物' }).click()
  await expect(preview).toHaveText('# 用户编辑的报告')
  await expect(page.getByText(/版本 2 ·/)).toBeVisible()
  const list = (await (await page.request.get(root)).json()) as { id: string }[]
  const endpoint = root + '/' + list[0].id
  expect(
    (
      await page.request.post(endpoint, { data: { expectedVersion: 1, content: '旧窗口内容' } })
    ).status()
  ).toBe(409)
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: '下载' }).click()
  const file = await download
  expect(file.suggestedFilename()).toBe('交付.md')
  expect(await readFile(await file.path(), 'utf8')).toBe('# 用户编辑的报告')
  await page.reload()
  await page.getByRole('button', { name: '会话产物' }).click()
  await page.getByRole('button', { name: '交付.md' }).click()
  await page.getByRole('button', { name: '源码', exact: true }).click()
  await expect(preview).toHaveText('# 用户编辑的报告')
  const next = (await (await page.request.post('/api/sessions', { data: {} })).json()) as {
    id: string
  }
  const denied = await page.request.get('/api/sessions/' + next.id + '/artifacts/' + list[0].id)
  expect(denied.ok()).toBe(false)
})

test('通过实际工具审批生成 JSON、CSV、代码与无效文件，并保留安全源码预览', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  for (const type of ['JSON', 'CSV', '代码', '无效']) {
    await prompt.fill('生成文本产物' + type)
    await page.getByRole('button', { name: '发送消息' }).click()
    const approval = page.getByRole('region', { name: '工具审批：artifact_create' }).last()
    await expect(approval.getByRole('button', { name: '批准', exact: true })).toBeVisible()
    await approval.getByRole('button', { name: '批准', exact: true }).click()
    await expect(prompt).toBeEnabled()
    await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  }
  let hostileRequest = false
  await page.route('https://evil.example/**', async (route) => {
    hostileRequest = true
    await route.abort()
  })
  await page.getByRole('button', { name: '会话产物' }).click()
  const preview = page.getByRole('region', { name: '产物预览' })
  async function screenshot(name: string) {
    if (process.env.AW_SCREENSHOTS) {
      mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
      await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/' + name + '.png' })
    }
  }
  await page.getByRole('button', { name: '数据.json' }).click()
  await expect(preview.locator('pre')).toHaveText('{\n  "name": "交付",\n  "count": 2\n}', {
    useInnerText: true,
  })
  await screenshot('artifact-json')
  await page.getByRole('button', { name: '源码', exact: true }).click()
  await expect(page.getByLabel('产物正文')).toHaveText('{"name":"交付","count":2}')
  await page.getByRole('button', { name: '清单.csv' }).click()
  const table = preview.getByRole('table', { name: 'CSV 数据' })
  await expect(table.getByRole('row')).toHaveCount(3)
  await expect(table.getByRole('cell', { name: '项目,一' })).toBeVisible()
  await expect(table.getByRole('cell', { name: '多行 备注' })).toBeVisible()
  await expect(table.getByRole('cell', { name: '=1+1' })).toBeVisible()
  await expect(table.locator('img')).toHaveCount(0)
  expect(hostileRequest).toBe(false)
  await screenshot('artifact-csv')
  await page.getByRole('button', { name: '示例.ts' }).click()
  await expect(preview).toContainText('const result = "交付完成";')
  await expect(preview).toContainText('console.log(result);')
  await expect(preview.locator('span[style*="--sdm-c"]').first()).toBeVisible({ timeout: 15000 })
  await screenshot('artifact-code')
  await page.getByRole('button', { name: '无效.json' }).click()
  await expect(preview.getByRole('status')).toContainText('无法解析')
  await expect(preview.getByLabel('产物正文')).toHaveText('{"name":')
})

test('隔离 HTML/SVG 静态产物与全屏预览：无宿主访问、外网请求、导航或执行', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  for (const type of ['HTML', 'SVG', 'JS', 'CSS']) {
    await prompt.fill('生成文本产物' + type)
    await page.getByRole('button', { name: '发送消息' }).click()
    const approval = page.getByRole('region', { name: '工具审批：artifact_create' }).last()
    await expect(approval.getByRole('button', { name: '批准', exact: true })).toBeVisible()
    await approval.getByRole('button', { name: '批准', exact: true }).click()
    await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  }
  const requests: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('artifact-probe')) requests.push(r.url())
  })
  const navigation: string[] = []
  page.on('framenavigated', (frame) => {
    if (frame.url().includes('artifact-probe') || frame.url().startsWith('file:'))
      navigation.push(frame.url())
  })
  const popups: string[] = []
  page.on('popup', (popup) => popups.push(popup.url()))
  await page.getByRole('button', { name: '会话产物' }).click()
  const iframe = page.locator('iframe[title="隔离产物预览"]')
  const frame = page.frameLocator('iframe[title="隔离产物预览"]')
  const snap = async (name: string) => {
    if (process.env.AW_SCREENSHOTS) {
      mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
      await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/' + name + '.png' })
    }
  }
  await page.getByRole('button', { name: '交付报告.html', exact: true }).click()
  await expect(frame.getByRole('heading', { name: '项目交付报告' })).toBeVisible()
  await expect(frame.getByRole('heading', { name: '项目交付报告' })).toHaveCSS(
    'color',
    'rgb(37, 99, 235)'
  )
  await expect(
    frame.locator('script,img,iframe,form,a,base,link,meta[http-equiv="refresh"]')
  ).toHaveCount(0)
  await expect(iframe).toHaveAttribute('sandbox', '')
  expect(await iframe.evaluate((node: HTMLIFrameElement) => node.contentDocument === null)).toBe(
    true
  )
  await expect(frame.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute(
    'content',
    /default-src 'none'.*script-src 'none'.*connect-src 'none'/
  )
  await frame.getByText('更多结果').click()
  await expect(frame.getByText('静态详情')).toBeVisible()
  await frame.getByText('外部地址').click()
  await frame.getByText('本地地址').click()
  await expect(prompt).toBeVisible()
  await snap('artifact-html-safe')
  await page.getByRole('button', { name: '全屏', exact: true }).click()
  await expect(page.getByRole('dialog', { name: /交付报告.html · 全屏产物/ })).toBeVisible()
  await expect(frame.getByRole('heading', { name: '项目交付报告' })).toBeVisible()
  await expect(iframe).toHaveAttribute('sandbox', '')
  expect(await iframe.evaluate((node: HTMLIFrameElement) => node.contentDocument === null)).toBe(
    true
  )
  await snap('artifact-html-fullscreen')
  const modal = page.getByRole('dialog', { name: /交付报告.html · 全屏产物/ })
  await modal.getByRole('button', { name: '源码', exact: true }).click()
  await expect(modal.getByLabel('产物正文')).toContainText('<script>')
  await expect(iframe).toHaveCount(0)
  const download = page.waitForEvent('download')
  const href = await modal.getByRole('link', { name: '下载' }).getAttribute('href')
  const headers = (await page.request.get(href!)).headers()
  expect(headers['content-type']).toContain('text/plain')
  expect(headers['content-disposition']).toContain('attachment')
  expect(headers['content-security-policy']).toContain('sandbox')
  expect(headers['x-content-type-options']).toBe('nosniff')
  await modal.getByRole('link', { name: '下载' }).click()
  const { htmlArtifact } = await import('../fixtures/static-artifacts.ts')
  const file = await download
  expect(file.suggestedFilename()).toBe(htmlArtifact.name)
  expect(await readFile(await file.path(), 'utf8')).toBe(htmlArtifact.content)
  await modal.getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('button', { name: '指标图.svg', exact: true }).click()
  await expect(frame.getByText('指标趋势')).toBeVisible()
  await expect(frame.locator('svg rect')).toHaveCount(4)
  await expect(frame.locator('image,use,a,foreignObject,animate,script,iframe')).toHaveCount(0)
  await snap('artifact-svg-safe')
  await page.getByRole('button', { name: '交互.js' }).click()
  await expect(page.getByRole('button', { name: '预览', exact: true })).toBeDisabled()
  await expect(page.getByLabel('产物正文')).toContainText('location.href')
  await expect(page.getByText(/JavaScript 执行无法确保/)).toBeVisible()
  await expect(iframe).toHaveCount(0)
  await snap('artifact-js-source')
  await page.getByRole('button', { name: '样式.css' }).click()
  await expect(page.getByRole('button', { name: '预览', exact: true })).toBeDisabled()
  await expect(page.getByLabel('产物正文')).toContainText('@import')
  await expect(iframe).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  // 移动端复用同一文件面板和 Radix 全屏对话框。
  const htmlButton = page.getByRole('button', { name: '交付报告.html', exact: true })
  await expect(htmlButton).toBeVisible()
  await htmlButton.click()
  await expect(frame.getByRole('heading', { name: '项目交付报告' })).toBeVisible()
  await page.getByRole('button', { name: '全屏', exact: true }).click()
  await expect(modal).toBeVisible()
  await expect(iframe).toHaveAttribute('sandbox', '')
  expect(await iframe.evaluate((node: HTMLIFrameElement) => node.contentDocument === null)).toBe(
    true
  )
  await snap('artifact-html-fullscreen-mobile')
  await modal.getByRole('button', { name: '关闭', exact: true }).click()
  expect(requests).toEqual([])
  expect(navigation).toEqual([])
  expect(popups).toEqual([])
  await page.getByRole('button', { name: '关闭运行详情', exact: true }).click()
  await expect(prompt).toBeVisible()
})

test('真实网页交付卡片打开右侧面板，按审批更新最新版本且历史与编辑不被覆盖', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  await prompt.fill('生成文本产物HTML')
  await page.getByRole('button', { name: '发送消息' }).click()
  const approval = page.getByRole('region', { name: '工具审批：artifact_create' })
  await expect(approval).toBeVisible()
  const card = page.getByRole('button', { name: '预览网页产物：交付报告.html' })
  await expect(card).toHaveCount(0)
  await approval.getByRole('button', { name: '批准', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await expect(card).toBeVisible()
  const session = await page.evaluate(() => localStorage.getItem('aw-session'))
  const root = '/api/sessions/' + session + '/artifacts'
  const [item] = await (await page.request.get(root)).json()
  const endpoint = root + '/' + item.id
  const hostile: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('artifact-probe')) hostile.push(r.url())
  })
  const frame = page.frameLocator('iframe[title="隔离产物预览"]')
  const versions = page.getByLabel('产物版本历史')
  await card.click()
  await expect(frame.getByRole('heading', { name: '项目交付报告' })).toBeVisible()
  await expect(versions).toHaveAttribute('data-value', '1')
  if (process.env.AW_SCREENSHOTS)
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/web-artifact-card.png' })
  await prompt.fill('网页产物更新验收 ' + item.id)
  await page.getByRole('button', { name: '发送消息' }).click()
  const update = page.getByRole('region', { name: '工具审批：artifact_update' })
  await expect(update).toBeVisible({ timeout: 15000 })
  await expect(versions).toHaveAttribute('data-value', '1')
  await update.getByRole('button', { name: '批准', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await expect(versions).toHaveAttribute('data-value', '2')
  await expect(frame.getByRole('heading', { name: '网页更新第二版' })).toBeVisible()
  await expect(frame.locator('script')).toHaveCount(0)
  if (process.env.AW_SCREENSHOTS)
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/web-artifact-live-v2.png' })
  await chooseOption(versions, '1')
  await expect(frame.getByRole('heading', { name: '项目交付报告' })).toBeVisible()
  expect(
    (
      await page.request.post(endpoint, {
        data: { expectedVersion: 2, content: '<h1>第三版</h1>' },
      })
    ).ok()
  ).toBe(true)
  await expect(page.getByText(/当前 v3/)).toBeVisible({ timeout: 15000 })
  await expect(versions).toHaveAttribute('data-value', '1')
  await expect(frame.getByRole('heading', { name: '项目交付报告' })).toBeVisible()
  await chooseOption(versions, '3')
  await expect(frame.getByRole('heading', { name: '第三版' })).toBeVisible()
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  const draft = page.getByRole('textbox', { name: '编辑产物正文' })
  await draft.fill('<h1>未保存的用户草稿</h1>')
  expect(
    (
      await page.request.post(endpoint, {
        data: { expectedVersion: 3, content: '<h1>第四版</h1>' },
      })
    ).ok()
  ).toBe(true)
  await expect(page.getByText(/已有新版本，保留/)).toBeVisible({ timeout: 15000 })
  await expect(draft).toHaveValue('<h1>未保存的用户草稿</h1>')
  await expect(page.getByRole('button', { name: '保存产物' })).toBeDisabled()
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await expect(frame.getByRole('heading', { name: '第四版' })).toBeVisible()
  await expect(versions).toHaveAttribute('data-value', '4')
  await expect(page.locator('iframe[title="隔离产物预览"]')).toHaveAttribute('sandbox', '')
  expect(hostile).toEqual([])
  await page.reload()
  await expect(card.first()).toBeVisible()
  await card.first().click()
  await expect(frame.getByRole('heading', { name: '第四版' })).toBeVisible()
  await page.getByRole('button', { name: '关闭运行详情', exact: true }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await card.first().click()
  await expect(frame.getByRole('heading', { name: '第四版' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  if (process.env.AW_SCREENSHOTS)
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/web-artifact-mobile.png' })
  await page.getByRole('button', { name: '关闭运行详情', exact: true }).click()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.locator('#new-chat').click()
  await expect(card).toHaveCount(0)
  await expect(page.locator('iframe[title="隔离产物预览"]')).toHaveCount(0)
})
