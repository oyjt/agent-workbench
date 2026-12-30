import { chooseOption } from '../fixtures/select-field.ts'
import { expect, test, type Page } from '@playwright/test'
import type {
  Artifact,
  ArtifactMeta,
  ArtifactVersionList,
} from '@agent-workbench/protocol/artifacts'
import type { Session } from '@agent-workbench/protocol/api'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
import { mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

async function shot(page: Page, name: string) {
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: join(process.env.AW_SCREENSHOTS, name + '.png') })
  }
}
async function createArtifact(page: Page) {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  await prompt.fill('生成文本产物')
  await page.getByRole('button', { name: '发送消息' }).click()
  const approval = page.getByRole('region', { name: '工具审批：artifact_create' })
  await expect(approval).toBeVisible()
  await approval.getByRole('button', { name: '批准', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  const session = await page.evaluate(() => localStorage.getItem('aw-session'))
  const sessionPath = '/api/sessions/' + session
  const root = sessionPath + '/artifacts'
  const list = (await (await page.request.get(root)).json()) as ArtifactMeta[]
  const endpoint = root + '/' + list[0].id
  const original = (await (await page.request.get(endpoint)).json()) as Artifact
  return { prompt, sessionPath, endpoint, original }
}

test('真实历史版本、未保存守卫、精确下载和显式引用；Agent 更新仍需审批', async ({ page }) => {
  const { prompt, sessionPath, endpoint, original } = await createArtifact(page)
  expect(original.version).toBe(1)
  const requests: Record<string, unknown>[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/chat') && request.method() === 'POST')
      requests.push(request.postDataJSON())
  })
  await page.getByRole('button', { name: '会话产物' }).click()
  await page.getByRole('button', { name: original.name, exact: true }).click()
  const versions = page.getByLabel('产物版本历史')
  await expect(versions).toHaveAttribute('data-value', '1')
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  const draft = page.getByRole('textbox', { name: '编辑产物正文' })
  await draft.fill('# 用户保存的第二版')
  await page.getByRole('button', { name: '保存产物' }).click()
  await expect(versions).toHaveAttribute('data-value', '2')
  const info = (await (
    await page.request.get(endpoint + '/versions')
  ).json()) as ArtifactVersionList
  expect(info.versions.map((item) => item.version)).toEqual([2, 1])
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  await draft.fill('待放弃但不得误保存的正文')
  page.once('dialog', (dialog) => dialog.dismiss())
  await chooseOption(versions, '1')
  await expect(draft).toHaveValue('待放弃但不得误保存的正文')
  await expect(versions).toHaveAttribute('data-value', '2')
  page.once('dialog', (dialog) => dialog.accept())
  await chooseOption(versions, '1')
  await expect(versions).toHaveAttribute('data-value', '1')
  await expect(page.getByRole('button', { name: '编辑', exact: true })).toBeDisabled()
  await expect(page.getByText('历史版本不可编辑；下载和引用始终使用此版本。')).toBeVisible()
  await page.getByRole('button', { name: '源码', exact: true }).click()
  await expect(page.getByLabel('产物正文')).toHaveText(original.content!)
  await shot(page, 'v10-p1-g-historical')
  const download = page.waitForEvent('download')
  const link = page.getByRole('link', { name: '下载' })
  await expect(link).toHaveAttribute('href', endpoint + '/versions/1/download')
  await link.click()
  expect(await readFile(await (await download).path(), 'utf8')).toBe(original.content)
  await page.getByRole('button', { name: '全屏', exact: true }).click()
  const fullscreen = page.getByRole('dialog', { name: /全屏产物/ })
  await expect(fullscreen.getByRole('link', { name: '下载' })).toHaveAttribute(
    'href',
    endpoint + '/versions/1/download'
  )
  await fullscreen.getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('button', { name: '引用 v1 到输入框', exact: true }).click()
  await expect(page.locator('#composer')).toContainText('产物引用 · 版本 v1')
  expect(requests).toEqual([])
  await expect(prompt).toHaveValue('')
  await shot(page, 'v10-p1-g-reference')
  // 引用固定旧版本；在当前版本前进后，旧快照的正文和请求 ID/version 不改变。
  expect(
    (
      await page.request.post(endpoint, { data: { expectedVersion: 2, content: '# 当前第三版' } })
    ).ok()
  ).toBe(true)
  await prompt.fill('产物引用更新验收 ' + original.id)
  await page.getByRole('button', { name: '发送消息' }).click()
  const update = page.getByRole('region', { name: '工具审批：artifact_update' })
  await expect(update).toBeVisible({ timeout: 15000 })
  await expect(update).toContainText('经人工审批的更新')
  await expect(update).toContainText('expectedVersion')
  const current = (await (await page.request.get(endpoint)).json()) as Artifact
  expect(current).toMatchObject({ version: 3, content: '# 当前第三版' })
  expect(requests[0].artifactReferences).toEqual([{ id: original.id, version: 1 }])
  expect(requests[0].attachments).toEqual([])
  expect(JSON.stringify(requests[0])).not.toContain('# 交付报告')
  await shot(page, 'v10-p1-g-update-approval')
  await update.getByRole('button', { name: '批准', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  expect(await (await page.request.get(endpoint)).json()).toMatchObject({
    version: 4,
    content: '# 经人工审批的更新',
  })
  const result = (await (await page.request.get(sessionPath)).json()) as Session
  const snapshot = result.history
    .flatMap((entry) => entry.attachments ?? [])
    .find((file) => file.artifactReference)
  expect(snapshot?.artifactReference).toEqual({ id: original.id, version: 1 })
  expect(snapshot?.textPreview).toBe(original.content)
  await page.reload()
  await expect(page.getByText(/交付.md.*产物引用快照.*版本 v1/).first()).toBeVisible()
  await page.getByRole('button', { name: '会话产物' }).click()
  await page.getByRole('button', { name: original.name, exact: true }).click()
  await expect(versions).toHaveAttribute('data-value', '4')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('dialog', { name: '运行详情' })).toBeVisible()
  await page.getByRole('button', { name: original.name, exact: true }).click()
  await expect(versions).toHaveAttribute('data-value', '4')
  await chooseOption(versions, '1')
  await expect(versions).toHaveAttribute('data-value', '1')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await shot(page, 'v10-p1-g-mobile-history')
  await page.getByRole('button', { name: '引用 v1 到输入框' }).click()
  await expect(page.locator('#composer')).toContainText('产物引用 · 版本 v1')
})

test('审批阻断自动队列；当前产物前进后仍手动发送排队中的精确旧版', async ({ page }) => {
  const { prompt, sessionPath, endpoint, original } = await createArtifact(page)
  await prompt.fill('队列慢请求 引用 需要我选择')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('停止')
  await page.getByRole('button', { name: '会话产物' }).click()
  await page.getByRole('button', { name: original.name, exact: true }).click()
  await page.getByRole('button', { name: '引用 v1 到输入框' }).click()
  await prompt.fill('排队历史产物验证')
  await page.getByRole('button', { name: '发送补充消息', exact: true }).click()
  const queue = page.getByRole('region', { name: '待发送队列' })
  await expect(queue).toContainText('产物版本 v1')
  await expect(page.getByRole('radio', { name: '方案 B' })).toBeVisible({ timeout: 15000 })
  await expect(queue).toContainText('已暂停自动发送')
  await page.getByRole('radio', { name: '方案 B' }).check()
  await page.getByRole('button', { name: '提交回答' }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  expect(
    (
      await page.request.post(endpoint, {
        data: { expectedVersion: 1, content: '# 最新版本已前进' },
      })
    ).ok()
  ).toBe(true)
  await shot(page, 'v10-p1-g-queue')
  const sent = page.waitForRequest(
    (request) => request.url().endsWith('/chat') && request.method() === 'POST'
  )
  await queue.getByRole('button', { name: '手动发送' }).click()
  expect((await sent).postDataJSON().artifactReferences).toEqual([{ id: original.id, version: 1 }])
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await expect(queue).toHaveCount(0)
  const session = (await (await page.request.get(sessionPath)).json()) as Session
  const snapshot = session.history
    .flatMap((entry) => entry.attachments ?? [])
    .find((file) => file.artifactReference)
  expect(snapshot?.artifactReference).toEqual({ id: original.id, version: 1 })
  expect(snapshot?.textPreview).toBe(original.content)
  expect(await (await page.request.get(endpoint)).json()).toMatchObject({
    version: 2,
    content: '# 最新版本已前进',
  })
})
