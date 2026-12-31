import { test, expect } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { freshBrowserSession } from '../fixtures/browser-session.ts'

test('声明式插件真实确认安装，MCP 必须独立确认；重启前命令不可用', async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), 'awb-plugin-browser-')),
    root = join(parent, 'browser-plugin')
  mkdirSync(join(root, 'skills', 'browser-review'), { recursive: true })
  writeFileSync(
    join(root, 'plugin.json'),
    JSON.stringify({
      id: 'browser-quality',
      version: '1.0.0',
      description: '浏览器质量插件',
      compatibility: '1',
      permissions: ['skills:read', 'mcp:request', 'run:audit'],
      skills: ['skills/browser-review'],
      mcp: ['managed-fixture'],
      commands: [{ name: 'review', description: '审查', skill: 'browser-review' }],
      hooks: [{ event: 'run:end', action: 'audit' }],
    })
  )
  writeFileSync(
    join(root, 'skills/browser-review/SKILL.md'),
    '---\nname: browser-review\ndescription: 测试插件技能\n---\n真实待安装技能'
  )
  try {
    await page.goto('/')
    await freshBrowserSession(page)
    await page.getByRole('button', { name: '输入工具菜单' }).click()
    await page.getByRole('menuitem', { name: '扩展管理' }).click()
    await page.getByRole('tab', { name: 'Plugins', exact: true }).click()
    await page.locator("input[aria-label='选择插件目录']").setInputFiles(root)
    const dialog = page.getByRole('dialog', { name: '确认安装受管工具' })
    await expect(dialog).toContainText('浏览器质量插件')
    await expect(dialog).toContainText('plugin-browser-quality-review')
    await expect(dialog).toContainText('managed-fixture')
    await expect(dialog.getByRole('button', { name: '确认安装' })).toBeDisabled()
    await dialog.getByRole('checkbox', { name: /我单独确认/ }).check()
    if (process.env.AW_SCREENSHOTS)
      await page.screenshot({
        path: join(process.env.AW_SCREENSHOTS, 'extension-d-plugin-confirm.png'),
      })
    await dialog.getByRole('button', { name: '确认安装' }).click()
    await expect(dialog).toHaveCount(0)
    const panel = page.getByRole('region', { name: '受管安装' })
    await expect(panel.getByText('browser-quality', { exact: true })).toBeVisible()
    const response = await page.request.get('/api/tools/management')
    expect(JSON.stringify(await response.json())).not.toContain('plugin-browser-quality-review')
    await panel.getByRole('button', { name: '卸载 browser-quality' }).click()
    await page
      .getByRole('dialog', { name: '确认卸载受管工具' })
      .getByRole('button', { name: '确认卸载' })
      .click()
    await expect(panel.getByText('browser-quality', { exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')
    const input = page.getByRole('textbox', { name: '输入消息' })
    await input.fill('/skill-browser')
    const list = page.getByRole('listbox', { name: '指令建议' })
    await expect(list.getByRole('option', { name: /skill-browser-skill/ })).toBeVisible()
    if (process.env.AW_SCREENSHOTS)
      await page.screenshot({ path: join(process.env.AW_SCREENSHOTS, 'extension-d-command.png') })
    await input.press('Enter')
    await expect(page.locator('#composer')).toContainText('技能 ·')
    const sent = page.waitForRequest(
      (req) => req.url().endsWith('/chat') && req.method() === 'POST'
    )
    await input.fill('技能审查')
    await input.press('Enter')
    expect((await sent).postDataJSON().skillReferences).toEqual([
      { name: 'browser-skill', digest: expect.stringMatching(/^[a-f0-9]{64}$/) },
    ])
    await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})
