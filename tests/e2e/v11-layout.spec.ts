import { chooseOption } from '../fixtures/select-field.ts'
import { test, expect, type Page, type Locator } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
import type { Session } from '@agent-workbench/protocol/api'

async function shot(page: Page, name: string) {
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/' + name + '.png' })
  }
}

/** 除页面外，同时验证实际操作区域没有越出视口或产生横向滚动。 */
async function checkLayout(page: Page, region: Locator) {
  await expect(region).toBeVisible()
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth + 1 &&
        document.body.scrollWidth <= innerWidth + 1
    )
  ).toBe(true)
  expect(
    await region.evaluate((element) => {
      const bounds = element.getBoundingClientRect()
      return (
        bounds.left >= -1 &&
        bounds.right <= innerWidth + 1 &&
        element.scrollWidth <= element.clientWidth + 1
      )
    })
  ).toBe(true)
}

test('v1.1 平板竖屏/横屏：真实运行、产物、输入与明暗布局', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'neutral-light')
  const input = page.getByRole('textbox', { name: '输入消息' })
  await chooseOption(page.getByRole('combobox', { name: '对话模式' }), 'agent')

  // 真实 SDK fixture 创建文件，经已有人工审批，不伪造面板状态。
  await input.fill('生成文本产物')
  await page.getByRole('button', { name: '发送消息' }).click()
  const approval = page.getByRole('region', { name: '工具审批：artifact_create' })
  await expect(approval).toBeVisible()
  await approval.getByRole('button', { name: '批准', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await input.fill('生成执行计划')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  const id = await page.evaluate(() => localStorage.getItem('aw-session'))
  const session = (await (await page.request.get('/api/sessions/' + id)).json()) as Session
  expect(session.runs).toHaveLength(2)
  expect(session.runs?.every((run) => run.status === 'completed')).toBe(true)
  expect(session.runs?.[0].plan.length).toBeGreaterThan(0)

  // 平板竖屏采用按需侧面板，而不是挤压输入框。
  await page.setViewportSize({ width: 768, height: 1024 })
  await checkLayout(page, page.locator('#composer'))
  await expect(page.getByRole('button', { name: '运行详情', exact: true })).toBeVisible()
  await input.fill('平板未发送草稿')
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: '运行详情' })
  await expect(sheet.getByText('运行状态：已完成')).toBeVisible()
  await expect(sheet.getByText('运行完成', { exact: true })).toBeVisible()
  await expect(sheet.getByText('当前计划', { exact: true })).toBeVisible()
  await checkLayout(page, sheet)
  await shot(page, 'v11-g-tablet-portrait-light-run')
  await sheet.getByRole('button', { name: '关闭运行详情' }).click()
  await expect(input).toHaveValue('平板未发送草稿')

  await page.getByRole('button', { name: '会话产物' }).click()
  await sheet.getByRole('button', { name: '交付.md', exact: true }).click()
  const portraitPreview = sheet.getByRole('region', { name: '产物预览' })
  await expect(portraitPreview.getByRole('heading', { name: '交付报告' })).toBeVisible()
  await expect(sheet.getByLabel('产物版本历史')).toHaveAttribute('data-value', '1')
  await checkLayout(page, sheet)
  await shot(page, 'v11-g-tablet-portrait-light-files')
  await sheet.getByRole('button', { name: '关闭运行详情' }).click()

  // 横屏达到桌面详情栏断点，切换真实 Neutral 深色，确认状态和草稿保留。
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.getByRole('button', { name: '外观', exact: true }).click()
  await page.getByRole('menuitemradio', { name: '深色', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'neutral-dark')
  await expect(input).toHaveValue('平板未发送草稿')
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  const panel = page.getByRole('complementary', { name: '运行面板' })
  await expect(panel.getByText('运行状态：已完成')).toBeVisible()
  await expect(panel.getByText('运行完成', { exact: true })).toBeVisible()
  await expect(sheet).toHaveCount(0)
  await checkLayout(page, panel)
  await checkLayout(page, page.locator('#composer'))
  await shot(page, 'v11-g-tablet-landscape-dark-run')
  await panel.getByRole('button', { name: '关闭运行详情' }).click()

  await page.getByRole('button', { name: '会话产物' }).click()
  await panel.getByRole('button', { name: '交付.md', exact: true }).click()
  await expect(
    panel.getByRole('region', { name: '产物预览' }).getByRole('heading', { name: '交付报告' })
  ).toBeVisible()
  await checkLayout(page, panel)
  await checkLayout(page, page.locator('#composer'))
  await shot(page, 'v11-g-tablet-landscape-dark-files')
  await panel.getByRole('button', { name: '关闭运行详情' }).click()
  await expect(input).toHaveValue('平板未发送草稿')
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
})
