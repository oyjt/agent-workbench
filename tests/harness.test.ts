import { afterEach, expect, it } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm, symlink, link } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Workspace, addWorkspaceTools } from '../src/harness/workspace.ts'
import { addSkillTools } from '../src/harness/skills.ts'
import { createTools } from '../src/harness/tools.ts'
import { connectMcp } from '../src/harness/mcp.ts'

const dirs: string[] = []
async function dir() {
  const path = await mkdtemp(join(tmpdir(), 'aw-harness-'))
  dirs.push(path)
  return path
}
afterEach(async () => { await Promise.all(dirs.splice(0).map(p => rm(p, { recursive: true, force: true }))) })

it('工作区只允许显式授权读取普通文本，阻止越界和密钥', async () => {
  const root = await dir()
  await writeFile(join(root, 'hello.txt'), 'hello')
  await writeFile(join(root, '.env'), 'SECRET')
  await writeFile(join(root, 'secret.key'), 'SECRET')
  await symlink(join(root, '.env'), join(root, 'alias.txt'))
  await link(join(root, '.env'), join(root, 'hard.txt'))
  const workspace = await Workspace.open(root)
  expect(await workspace.read('hello.txt')).toBe('hello')
  expect((await workspace.list('.')).map(e => e.name)).not.toContain('.env')
  for (const path of ['../etc/passwd', '.env', 'secret.key', 'alias.txt', 'hard.txt', '/etc/passwd']) await expect(workspace.read(path)).rejects.toThrow()
  const registry = createTools({})
  addWorkspaceTools(registry, workspace)
  const call = { id: 'call', tool: 'read_file', input: { path: 'hello.txt' } }
  const signal = new AbortController().signal
  expect((await registry.execute(call, undefined, signal)).ok).toBe(false)
  expect(await registry.execute(call, async () => true, signal)).toEqual({ ok: true, text: 'hello' })
})

it('技能按需加载且拒绝未注册名称', async () => {
  const root = await dir()
  await mkdir(join(root, 'demo'))
  await writeFile(join(root, 'demo/SKILL.md'), '技能说明')
  const registry = createTools({})
  await addSkillTools(registry, root)
  const signal = new AbortController().signal
  expect(await registry.execute({ id: 's', tool: 'load_skill', input: { name: 'demo' } }, undefined, signal)).toEqual({ ok: true, text: '技能说明' })
  expect((await registry.execute({ id: 's', tool: 'load_skill', input: { name: '../x' } }, undefined, signal)).ok).toBe(false)
})

it('真实 MCP stdio 工具注册、参数校验和审批', async () => {
  const root = await dir()
  const path = join(root, 'mcp.json')
  const server = fileURLToPath(new URL('./fixtures/mcp-server.ts', import.meta.url))
  await writeFile(path, JSON.stringify({ servers: { demo: { command: process.execPath, args: [server] } } }))
  const registry = createTools({})
  const close = await connectMcp(registry, path)
  try {
    expect(Object.keys(registry.definitions())).toContain('mcp_demo_echo')
    const signal = new AbortController().signal
    const call = { id: 'm', tool: 'mcp_demo_echo', input: { text: '你好 MCP' } }
    expect((await registry.execute(call, undefined, signal)).ok).toBe(false)
    expect((await registry.execute({ ...call, input: { text: 42 } }, async () => true, signal)).ok).toBe(false)
    expect(await registry.execute(call, async () => true, signal)).toEqual({ ok: true, text: JSON.stringify({ content: [{ type: 'text', text: '你好 MCP' }] }) })
  } finally { await close() }
}, 20_000)
