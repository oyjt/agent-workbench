import { test, expect } from '@playwright/test'
import { join } from 'node:path'

test('模型能力诊断明确付费授权并展示真实 SDK 请求结果', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled({ timeout: 30000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30000 })
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '能力诊断', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: '模型能力诊断' })
  await expect(dialog).toContainText('可能产生费用')
  await expect(dialog.getByText('未测试', { exact: true }).first()).toBeVisible()
  const reasoning = dialog.getByRole('checkbox', { name: '推理', exact: true })
  await expect(reasoning).not.toBeChecked()
  await reasoning.click()
  await expect(reasoning).toBeChecked()
  await reasoning.click()
  await expect(reasoning).not.toBeChecked()
  if (process.env.AW_SCREENSHOTS)
    await page.screenshot({
      path: join(process.env.AW_SCREENSHOTS, 'v10-b-diagnostic-confirm.png'),
    })
  await dialog.getByRole('button', { name: '确认开始诊断' }).click()
  await expect(dialog.getByText('验证通过', { exact: true })).toHaveCount(4, { timeout: 30000 })
  await expect(dialog).toContainText('报告 Token')
  if (process.env.AW_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.AW_SCREENSHOTS, 'v10-b-diagnostic-result.png') })
  await dialog.getByRole('button', { name: '关闭', exact: true }).last().click()
  await expect(dialog).toHaveCount(0)
})
