import { test, expect } from '@playwright/test'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
test('联网模式默认无反复审批、工具目录及来源刷新恢复', async ({ page }) => {
  await page.goto('/')
  const original = await page.request.get('/api/settings').then((r) => r.json())
  const native = {
    id: 'native-fixture',
    label: '原生搜索测试模型',
    provider: 'openai-responses',
    model: 'gpt-5',
    baseURL: original.models.profiles[0].baseURL,
    apiKeyEnv: original.models.profiles[0].apiKeyEnv,
  }
  expect(
    (
      await page.request.post('/api/settings/models', {
        data: { default: native.id, profiles: [...original.models.profiles, native] },
      })
    ).ok()
  ).toBe(true)
  try {
    await page.reload()
    await page.getByRole('combobox', { name: '新会话模型' }).selectOption(native.id)
    await freshBrowserSession(page)
    await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled({ timeout: 30000 })
    await page.getByRole('button', { name: '工具管理' }).click()
    await expect(page.getByText('web_search', { exact: true })).toBeVisible()
    await expect(page.getByText('ask_user', { exact: true })).toBeVisible()
    await expect(page.getByText('search_memory', { exact: true })).toBeVisible()
    await expect(page.getByText('artifact_create', { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('button', { name: '联网搜索', exact: true }).click()
    await expect(page.getByLabel('搜索服务')).toHaveValue('native')
    await page.getByRole('button', { name: '检查模型能力' }).click()
    await expect(
      page.getByText('已识别原生搜索参数；实际能力由供应商或中转确认，未调用模型。')
    ).toBeVisible()
    await page.keyboard.press('Escape')
    await page.getByRole('combobox', { name: '联网搜索模式' }).selectOption('auto')
    await page.getByRole('textbox', { name: '输入消息' }).fill('联网检索资料')
    await page.getByRole('button', { name: '发送消息' }).click()

    await expect(page.getByRole('link', { name: /E2E 来源/ })).toHaveAttribute(
      'href',
      'https://example.com/source'
    )
    await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
    await expect(
      page.getByRole('region', { name: '工具审批：web_search', exact: true })
    ).toHaveCount(0)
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
    await page.getByRole('combobox', { name: '联网搜索模式' }).selectOption('off')
    await page.getByRole('textbox', { name: '输入消息' }).fill('联网检索但关闭')
    await page.getByRole('button', { name: '发送消息' }).click()
    await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
    await expect(
      page.getByRole('region', { name: '工具审批：web_search', exact: true })
    ).toHaveCount(0)
    await expect(page.getByText('原生搜索未启用', { exact: true })).toBeVisible()
  } finally {
    expect((await page.request.post('/api/settings/models', { data: original.models })).ok()).toBe(
      true
    )
  }
})
