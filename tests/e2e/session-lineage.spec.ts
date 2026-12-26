import { test, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import type { Session, Listing } from '@agent-workbench/protocol/api'
test('真实分支关系、模型分支、归档导航及删除父会话，桌面和移动端', async ({ page }) => {
  const create = await page.request.post('/api/sessions/import', {
    data: {
      profile: 'browser',
      transcript: {
        version: 1,
        title: '分支根会话验收',
        messages: [
          { role: 'user', text: '原始问题' },
          { role: 'assistant', text: '原始答案' },
        ],
      },
    },
  })
  expect(create.status()).toBe(201)
  const root = (await create.json()) as Session
  const listing = (await (await page.request.get('/api/sessions')).json()) as Listing
  const switched = await page.request.post('/api/sessions/' + root.id + '/switch-model', {
    data: {
      profile: 'secondary',
      confirmation: listing.profiles!.find((p) => p.id === 'secondary')!.switchKey,
    },
  })
  expect(switched.status()).toBe(201)
  const model = (await switched.json()) as Session
  const fork = await page.request.post('/api/sessions/' + model.id + '/fork', { data: {} })
  expect(fork.status()).toBe(201)
  const child = ((await fork.json()) as { session: Session }).session
  await page.request.post('/api/sessions/' + child.id + '/metadata', {
    data: { title: '归档的后代', archived: true },
  })
  await page.addInitScript((id) => localStorage.setItem('aw-session', id), model.id)
  await page.goto('/')
  await expect(page.getByText('原始答案', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '会话分支历史', exact: true }).click()
  let dialog = page.getByRole('dialog', { name: '会话分支历史' })
  await expect(dialog.getByText('分支根会话验收', { exact: true })).toBeVisible()
  await expect(dialog).toContainText('browser-secondary')
  await expect(dialog).toContainText('已归档')
  expect(await dialog.getByRole('listitem').count()).toBe(3)
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/v10-p1-e-branch-desktop.png' })
  }
  await dialog.getByRole('button', { name: '查看 归档的后代', exact: true }).click()
  await expect(page.locator('#title')).toHaveText('归档的后代')
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeDisabled()
  await page.setViewportSize({ width: 375, height: 812 })
  await page.getByRole('button', { name: '会话分支历史', exact: true }).click()
  dialog = page.getByRole('dialog', { name: '会话分支历史' })
  await expect(
    dialog.getByRole('button', { name: '打开 分支根会话验收', exact: true })
  ).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  if (process.env.AW_SCREENSHOTS)
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/v10-p1-e-branch-mobile.png' })
  await dialog.getByRole('button', { name: '打开 分支根会话验收', exact: true }).click()
  await expect(page.locator('#title')).toHaveText('分支根会话验收')
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  // 导航是纯读取，未创建、恢复或重放任何 Run。
  for (const id of [root.id, model.id, child.id]) {
    const session = (await (await page.request.get('/api/sessions/' + id)).json()) as Session
    expect(session.runs).toHaveLength(0)
  }
  expect((await page.request.post('/api/sessions/' + root.id + '/delete', { data: {} })).ok()).toBe(
    true
  )
  await page.reload()
  await page.getByRole('button', { name: '会话分支历史', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '会话分支历史' })).toContainText(
    '原父会话已删除或缺失'
  )
})

test('分支导航遵守未保存产物守卫，取消后仍留在原会话', async ({ page }) => {
  const create = await page.request.post('/api/sessions', { data: { profile: 'browser' } })
  const source = (await create.json()) as Session
  await page.addInitScript((id) => localStorage.setItem('aw-session', id), source.id)
  await page.goto('/')
  const input = page.getByRole('textbox', { name: '输入消息' })
  await input.fill('生成文本产物')
  await page.getByRole('button', { name: '发送消息' }).click()
  const approval = page.getByRole('region', { name: '工具审批：artifact_create' })
  await approval.getByRole('button', { name: '批准', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  const fork = await page.request.post('/api/sessions/' + source.id + '/fork', { data: {} })
  expect(fork.status()).toBe(201)
  const target = ((await fork.json()) as { session: Session }).session
  await page.request.post('/api/sessions/' + target.id + '/metadata', {
    data: { title: '守卫目标分支' },
  })
  await page.getByRole('button', { name: '会话产物' }).click()
  await page.getByRole('button', { name: '交付.md' }).click()
  await page.getByRole('button', { name: '源码', exact: true }).click()
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  await page.getByRole('textbox', { name: '编辑产物正文' }).fill('未保存正文')
  await page.getByRole('button', { name: '会话分支历史', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '会话分支历史' })
  page.once('dialog', (d) => d.dismiss())
  await dialog.getByRole('button', { name: '打开 守卫目标分支', exact: true }).click()
  await expect(dialog).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('aw-session'))).toBe(source.id)
  page.once('dialog', (d) => d.accept())
  await dialog.getByRole('button', { name: '打开 守卫目标分支', exact: true }).click()
  await expect(page.locator('#title')).toHaveText('守卫目标分支')
  const result = (await (await page.request.get('/api/sessions/' + target.id)).json()) as Session
  expect(result.runs).toHaveLength(0)
})
