import { it, expect } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { openMcp } from '@agent-workbench/core/mcp/index'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
it('MCP 真 stdio 握手与发现测试，不执行工具、不暴露默认值和原始错误；配置变化拒绝重连', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-mcp-management-')),
    path = join(dir, 'mcp.json'),
    marker = join(dir, 'calls')
  const config = {
    servers: [
      {
        name: 'fixture',
        transport: 'stdio',
        command: process.execPath,
        args: [fileURLToPath(new URL('./fixtures/management-mcp.ts', import.meta.url)), marker],
        env: { TEST_CREDENTIAL: 'PRIVATE_ENV' },
      },
    ],
  }
  await writeFile(path, JSON.stringify(config))
  const mcp = await openMcp(path)
  try {
    expect(mcp.servers[0].tools[0].schema).toContain('query')
    expect(JSON.stringify(mcp.servers)).not.toMatch(/PRIVATE_ENV|FIXTURE_PRIVATE_DEFAULT/)
    expect(await mcp.test('fixture')).toMatchObject({ status: 'connected', toolCount: 1 })
    expect(await mcp.test('missing')).toMatchObject({ status: 'unavailable' })
    await writeFile(marker + '.fail', 'fail')
    const failed = await mcp.test('fixture')
    expect(failed.status).toBe('failed')
    expect(JSON.stringify(failed)).not.toContain('FIXTURE_PRIVATE_ERROR')
    await writeFile(path, JSON.stringify({ ...config, servers: [] }))
    expect(await mcp.test('fixture')).toMatchObject({ status: 'changed' })
    expect(existsSync(marker)).toBe(false)
  } finally {
    await mcp.close()
    await rm(dir, { recursive: true, force: true })
  }
})
it('Skills 真文件预览、校验、越界链接及禁止规则', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-skills-management-'))
  await mkdir(join(dir, 'valid'))
  await mkdir(join(dir, 'broken'))
  await mkdir(join(dir, 'link'))
  await mkdir(join(dir, 'valid2'))
  const content = '---\nname: valid\ndescription: 描述\n---\n真实内容'
  await writeFile(join(dir, 'valid', 'SKILL.md'), content)
  await writeFile(join(dir, 'broken', 'SKILL.md'), '没有元数据')
  await symlink(join(dir, 'valid', 'SKILL.md'), join(dir, 'link', 'SKILL.md'))
  await writeFile(
    join(dir, 'valid2', 'SKILL.md'),
    '---\nname: valid2\ndescription: 描述\n---\n原始内容'
  )
  const env = await openEnvironment({ AGENT_SKILLS_DIR: dir })
  try {
    expect(env.harness.management.skills).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'valid',
          description: '描述',
          valid: true,
          digest: expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
        { name: 'broken', valid: false },
        { name: 'link', valid: false },
      ])
    )
    expect(await env.harness.management.previewSkill('valid')).toBe(content)
    await expect(env.harness.management.previewSkill('link')).rejects.toThrow()
    await rm(join(dir, 'valid2', 'SKILL.md'))
    await symlink(join(dir, 'valid', 'SKILL.md'), join(dir, 'valid2', 'SKILL.md'))
    await expect(env.harness.management.previewSkill('valid2')).rejects.toThrow()
    const denied = await openEnvironment({
      AGENT_SKILLS_DIR: dir,
      AGENT_PERMISSIONS: '{"tools":{"load_skill":"deny"}}',
    })
    try {
      expect(denied.harness.management.skills).toEqual([])
      await expect(denied.harness.management.previewSkill('valid')).rejects.toThrow()
    } finally {
      await denied.close()
    }
  } finally {
    await env.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('同名同正文的 Skills 从另一个真实目录加载时，冻结来源不同且旧正文校验仍有效', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-skills-source-'))
  try {
    const dirs = ['one', 'two'].map((name) => join(dir, name))
    for (const folder of dirs) {
      await mkdir(join(folder, 'summary'), { recursive: true })
      await writeFile(
        join(folder, 'summary', 'SKILL.md'),
        '---\nname: summary\ndescription: 描述\n---\n相同正文'
      )
    }
    const first = await openEnvironment({ AGENT_SKILLS_DIR: dirs[0], AGENT_DATA_DIR: dir })
    const second = await openEnvironment({ AGENT_SKILLS_DIR: dirs[1], AGENT_DATA_DIR: dir })
    try {
      expect(first.harness.scope).not.toBe(second.harness.scope)
      expect(await first.harness.management.previewSkill('summary')).toBe(
        await second.harness.management.previewSkill('summary')
      )
    } finally {
      await Promise.all([first.close(), second.close()])
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
