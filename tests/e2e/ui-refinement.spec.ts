import { chooseOption } from '../fixtures/select-field.ts'
import { test, expect, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { freshBrowserSession } from '../fixtures/browser-session.ts'

async function capture(page: Page, name: string) {
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/' + name + '.png' })
  }
}
/** 固定 Composer 最小高度时，工具行也必须与主按钮贴底并共用中心线。 */
async function assertComposerAlignment(page: Page) {
  const geometry = await page.locator('#composer').evaluate((form) => {
    const row = form.querySelector('.aw-composer-toolbar')!.getBoundingClientRect()
    const actions = form.querySelector('.aw-composer-actions')!.getBoundingClientRect()
    const send = form.querySelector('#send')!.getBoundingClientRect()
    const rect = form.getBoundingClientRect()
    return {
      bottomGap: rect.bottom - actions.bottom,
      centerDelta: Math.abs(row.y + row.height / 2 - (actions.y + actions.height / 2)),
      sendHeight: send.height,
      viewport: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }
  })
  expect(geometry.bottomGap).toBeGreaterThanOrEqual(10)
  expect(geometry.bottomGap).toBeLessThanOrEqual(12)
  expect(geometry.centerDelta).toBeLessThanOrEqual(1)
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.viewport)
  if (geometry.viewport < 768) expect(geometry.sendHeight).toBeGreaterThanOrEqual(44)
}
test('统一主按钮与单份审批、紧凑主题及移动端：停止、恢复、确认放弃', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await expect(
    page.locator('#sidebar').getByRole('button', { name: '导入会话', exact: true })
  ).toHaveCount(0)
  await assertComposerAlignment(page)
  await capture(page, '01-new-chat-desktop')
  await page.getByRole('textbox', { name: '输入消息' }).fill('使用工具修改文件')
  await page.getByRole('button', { name: '发送消息' }).click()
  const approval = page.getByRole('region', { name: '工具审批：replace_text', exact: true })
  await expect(approval).toBeVisible()
  await expect(approval.getByText('允许修改文件？')).toBeVisible()
  await expect(
    page.locator('#messages').getByRole('region', { name: '工具审批：replace_text', exact: true })
  ).toHaveCount(1)
  await expect(approval.getByText('sample.txt', { exact: true })).toBeVisible()
  await expect(page.locator('#send')).toHaveAccessibleName('放弃')
  await expect(page.getByRole('button', { name: '放弃', exact: true })).toHaveCount(1)
  await capture(page, '02-approval-desktop')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('#send')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await assertComposerAlignment(page)
  await capture(page, '03-approval-mobile')
  page.once('dialog', (dialog) => dialog.dismiss())
  await page.locator('#send').click()
  await expect(approval).toBeVisible()
  page.once('dialog', (dialog) => dialog.accept())
  await page.locator('#send').click()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await page.getByRole('textbox', { name: '输入消息' }).fill('停止测试')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('停止')
  await capture(page, '04-running-stop-mobile')
  await page.locator('#send').click()
  await expect(page.locator('#send')).toHaveAccessibleName('恢复', { timeout: 30000 })
  await expect(page.getByRole('button', { name: '放弃', exact: true })).toHaveCount(1)
  await page.setViewportSize({ width: 375, height: 812 })
  await assertComposerAlignment(page)
  await capture(page, '05-paused-mobile')
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '放弃', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
})
test('公开网络读取失败真实显示、Auto 无审批，关闭仍不注册工具', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await chooseOption(page.getByRole('combobox', { name: '联网搜索模式' }), 'auto')
  await page
    .getByRole('textbox', { name: '输入消息' })
    .fill('网页读取失败测试 http://127.0.0.1/fetch-test')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled({ timeout: 30000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30000 })
  await expect(page.getByRole('region', { name: '工具审批：web_fetch', exact: true })).toHaveCount(
    0
  )
  const failed = page.locator('[data-tool-state=output-error]')
  await expect(failed).toHaveCount(1)
  await expect(failed).toContainText('拒绝非公网地址')
  await expect(page.getByText('网页读取失败，未获得正文。', { exact: true })).toBeVisible()
  await capture(page, '06-failed-public-read')
  await page.reload()
  await expect(failed).toHaveCount(1)
  await expect(failed).toContainText('拒绝非公网地址')
})
