import { test, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
import type { Session } from '../../apps/web/lib/api.ts'
import type { RunEvent } from '@agent-workbench/protocol/run'

test('真实 HTTP 临时限流与硬配额暂停，安全恢复及刷新', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await page.getByRole('textbox', { name: '输入消息' }).fill('恢复限流测试')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('button', { name: '恢复', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  const recovery = page.getByRole('region', { name: '安全恢复' })
  await expect(recovery).toContainText('供应商限流')
  await expect(recovery).toContainText('等待处理')
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/v11-b-recovery.png' })
  }
  await page.reload()
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  await expect(recovery).toContainText('供应商限流')
  // 此测试的独立合成 Run 保持暂停供验收；显式放弃后才交给共享测试工作区。
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '放弃', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')

  await freshBrowserSession(page)
  await page.getByRole('textbox', { name: '输入消息' }).fill('恢复配额测试')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('button', { name: '恢复', exact: true })).toBeVisible()
  await expect(page.getByText(/供应商配额或账单限制；请检查配额/)).toBeVisible()
  const id = await page.evaluate(() => localStorage.getItem('aw-session'))
  const session = (await (await page.request.get('/api/sessions/' + id)).json()) as Session
  expect(session.state.reason).toBe('provider_quota')
  const run = session.state.id
  const response = await page.request.get(`/api/sessions/${id}/runs/${run}/events`)
  expect(response.ok()).toBe(true)
  const events = (await response.json()) as RunEvent[]
  expect(events.filter((event) => event.type === 'model.started')).toHaveLength(1)
  expect(events.filter((event) => event.type === 'recovery.retry.claimed')).toHaveLength(0)
  expect(events.find((event) => event.type === 'model.rejected')?.data).toMatchObject({
    reason: 'provider_quota',
  })
  expect(JSON.stringify(events)).not.toContain('PRIVATE_QUOTA_MARKER')
  await page.reload()
  await expect(page.getByText(/供应商配额或账单限制；请检查配额/)).toBeVisible()
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  await expect(recovery).toContainText('供应商配额或账单限制')
  await expect(recovery).toContainText('等待处理')
  await expect(page.getByText('PRIVATE_QUOTA_MARKER', { exact: false })).toHaveCount(0)
  if (process.env.AW_SCREENSHOTS) {
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/runtime-d-quota.png' })
  }
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '放弃', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
})
