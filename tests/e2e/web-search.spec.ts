import { chooseOption } from '../fixtures/select-field.ts'
import { test, expect } from '@playwright/test'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
import { mkdirSync } from 'node:fs'
test('联网模式默认无反复审批、工具目录及来源刷新恢复', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled({ timeout: 30000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30000 })
  await freshBrowserSession(page)
  await page.getByLabel('新会话配置').click()
  await chooseOption(page.getByRole('combobox', { name: '新会话模型' }), 'native-fixture')
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled({ timeout: 30000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30000 })
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await page.getByRole('menuitem', { name: '扩展管理' }).click()
  await page.getByRole('tab', { name: '工具', exact: true }).click()
  await expect(page.getByText('web_search', { exact: true })).toBeVisible()
  await expect(page.getByText('ask_user', { exact: true })).toBeVisible()
  await expect(page.getByText('search_memory', { exact: true })).toBeVisible()
  await expect(page.getByText('artifact_create', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('tab', { name: '工具与扩展', exact: true }).click()
  await expect(page.getByLabel('搜索服务')).toHaveAttribute('data-value', 'native')
  await page.getByRole('button', { name: '检查模型能力' }).click()
  await expect(page.getByText(/未识别当前默认模型的原生搜索能力/)).toBeVisible()
  await page.keyboard.press('Escape')
  await chooseOption(page.getByRole('combobox', { name: '联网搜索模式' }), 'auto')
  await page.getByRole('textbox', { name: '输入消息' }).fill('联网检索资料')
  await page.getByRole('button', { name: '发送消息' }).click()

  await expect(page.getByRole('link', { name: /E2E 来源/ })).toHaveAttribute(
    'href',
    'https://example.com/source'
  )
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await expect(page.getByRole('region', { name: '工具审批：web_search', exact: true })).toHaveCount(
    0
  )
  const first = page.getByRole('button', { name: '查看来源 1：E2E 来源' })
  const second = page.getByRole('button', { name: '查看来源 2：第二来源' })
  await expect(first).toBeVisible()
  await expect(second).toBeVisible()
  await expect(page.getByRole('button', { name: /查看来源 3/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '未知链接', exact: true })).toHaveAttribute(
    'data-href',
    'https://example.com/not-a-source'
  )
  await first.click()
  await expect(page.getByRole('link', { name: /E2E 来源/ })).toBeFocused()
  await second.click()
  await expect(page.getByRole('link', { name: /第二来源/ })).toBeFocused()
  await page.reload()
  await expect(first).toBeVisible()
  await expect(second).toBeVisible()
  await expect(page.getByRole('link', { name: /E2E 来源/ })).toHaveAttribute(
    'href',
    'https://example.com/source'
  )
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  await expect(page.getByLabel('交付检查结果')).toContainText('供应商引用关联；原文未核实')
  await page.getByRole('button', { name: '关闭运行详情' }).click()
  await page
    .getByRole('textbox', { name: '输入消息' })
    .fill('联网核实小米汽车真实事实并注明原文证据')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('恢复')
  await page.reload()
  await expect(page.locator('#send')).toHaveAccessibleName('恢复')
  await page.getByRole('button', { name: '运行详情', exact: true }).click()
  await expect(page.getByLabel('交付检查结果')).toContainText('供应商引用关联；原文未核实')
  await expect(page.getByLabel('交付检查结果')).toContainText('交付受阻')
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/source-evidence-paused.png' })
  }
  await page.getByRole('button', { name: '关闭运行详情' }).click()
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '放弃', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await chooseOption(page.getByRole('combobox', { name: '联网搜索模式' }), 'off')
  await page.getByRole('textbox', { name: '输入消息' }).fill('联网检索但关闭')
  await page.getByRole('button', { name: '发送消息' }).click()
  // 请求明确联网，但用户关闭了工具；如实暂停，不因模型 stop 或上一轮来源误报交付。
  await expect(page.locator('#send')).toHaveAccessibleName('恢复')
  await expect(page.locator('#notice')).toContainText('当前工具或权限不足')
  await expect(page.locator('#notice')).not.toContainText('自动补救已使用')
  await expect(page.getByRole('region', { name: '工具审批：web_search', exact: true })).toHaveCount(
    0
  )
  await expect(page.getByText('原生搜索未启用', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.locator('#send')).toHaveAccessibleName('恢复')
  await expect(page.locator('#notice')).toContainText('当前工具或权限不足')
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '放弃', exact: true }).click()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
})
