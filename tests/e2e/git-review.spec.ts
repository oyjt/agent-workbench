import { chooseOption } from '../fixtures/select-field.ts'
import { test, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { freshBrowserSession } from '../fixtures/browser-session.ts'

test('真实 Git 运行基线、原生写入及暂存/未跟踪审查，刷新后保留', async ({ page }) => {
  const root = await mkdtemp(join(tmpdir(), 'aw-browser-git-'))
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' })
  let original: unknown
  const save = (value: unknown) =>
    page.evaluate(async (body) => {
      const response = await fetch('/api/settings/workspaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      return response.status
    }, value)
  try {
    git('init', '-q')
    await writeFile(join(root, 'sample.txt'), 'version=1\n')
    await writeFile(join(root, 'preexisting.txt'), 'baseline\n')
    await writeFile(join(root, 'staged.txt'), 'staged-before\n')
    git('add', '.')
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-qm',
      'fixture baseline'
    )
    await writeFile(join(root, 'preexisting.txt'), 'user edit\n')
    await writeFile(join(root, 'staged.txt'), 'staged-after\n')
    git('add', 'staged.txt')
    await writeFile(join(root, 'untracked.txt'), 'untracked\n')
    await page.goto('/')
    await freshBrowserSession(page)
    const settings = await page.request.get('/api/settings').then((response) => response.json())
    original = settings.workspaces
    expect(
      await save({
        ...settings.workspaces,
        workspaces: [
          ...settings.workspaces.workspaces,
          { id: 'git-fixture', label: 'Git 审查测试', root, mode: 'edit' },
        ],
      })
    ).toBe(200)
    await page.reload()
    await freshBrowserSession(page)
    await page.getByLabel('新会话配置').click()
    await chooseOption(page.getByRole('combobox', { name: '新会话工作区' }), {
      label: 'Git 审查测试 · 编辑',
    })
    await page.getByRole('textbox', { name: '输入消息' }).fill('使用工具修改文件并审查 Git')
    await page.getByRole('button', { name: '发送消息' }).click()
    const approval = page.getByRole('region', { name: '工具审批：replace_text' })
    await expect(approval).toContainText('sample.txt')
    await approval.getByRole('button', { name: '批准' }).click()
    await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30000 })
    await page.getByRole('button', { name: '会话产物' }).click()
    const review = page.getByRole('region', { name: 'Git 变更审查' })
    await expect(review).toContainText('sample.txt')
    await expect(review).toContainText('已验证原生 Agent 贡献')
    await expect(review).toContainText('运行前已有变更')
    await expect(review).toContainText('staged.txt')
    await expect(review).toContainText('untracked.txt')
    await review.getByText('sample.txt', { exact: true }).click()
    await expect(review).toContainText('+version=2')
    if (process.env.AW_SCREENSHOTS) {
      mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
      await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/v11-c-git-review.png' })
    }
    await page.reload()
    await page.getByRole('button', { name: '会话产物' }).click()
    await expect(review).toContainText('已验证原生 Agent 贡献')
    await page.getByRole('button', { name: '刷新工作区' }).click()
    await expect(review).toContainText('当前工作区 · 不推断变更来源')
    await expect(review).toContainText('sample.txt')
    expect(git('status', '--porcelain')).toContain(' M sample.txt')
  } finally {
    if (original) {
      expect(await save(original)).toBe(200)
      // 恢复配置后原 Git 会话只读；给共享测试环境切回可用的新会话。
      await page.reload()
      await page.locator('#new-chat').click()
      await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
    }
    await rm(root, { recursive: true, force: true })
  }
})
