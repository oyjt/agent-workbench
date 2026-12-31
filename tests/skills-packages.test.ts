import { expect, it } from 'vitest'
import { MockLanguageModelV4 } from 'ai/test'
import { createAgent } from '@agent-workbench/core/agent/index'
import { mkdtemp, mkdir, rm, writeFile, readFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { parseSkillText, discoverSkills } from '@agent-workbench/core/skills/index'
import {
  preparePackage,
  hashBytes,
  readPackageResource,
} from '../packages/core/src/skills/package.ts'
import { SkillSources, skillSourceUrl } from '@agent-workbench/core/skills/sources'
import { ManagedInstallations } from '@agent-workbench/core/config/managed-tools'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { prepareUserContent, inspectUserMessage } from '@agent-workbench/core/agent/attachments'
import type { SkillFile } from '@agent-workbench/protocol/search'

const data = (path: string, text: string): SkillFile => ({
  path,
  data: Buffer.from(text).toString('base64'),
})
const body = (name = 'test-skill', extra = '') =>
  '---\nname: ' +
  name +
  '\ndescription: >-\n  真实技能\n  多行说明\nallowed-tools: Bash(git:*)\nmetadata:\n  author: contributor\n---\n仅参考内容' +
  extra
const packageOf = (extra = '') =>
  preparePackage(
    [
      data('SKILL.md', body('test-skill', extra)),
      data('references/source.md', '真实参考' + extra),
      data('scripts/run.sh', '#!/bin/sh\necho never'),
    ],
    { kind: 'local' },
    'test-skill'
  )

it('完整 YAML 多行与标准字段安全解析，拒绝重复、别名、tag、危险路径、同名、凭据，脚本不执行', () => {
  expect(parseSkillText(body())).toMatchObject({
    name: 'test-skill',
    description: '真实技能 多行说明',
    'allowed-tools': 'Bash(git:*)',
  })
  for (const content of [
    body('test--skill'),
    body('test_skill'),
    body().replace('name: test-skill', 'name: test-skill\nname: test-skill'),
    body().replace('author: contributor', 'author: &a contributor\n  other: *a'),
    body().replace('author: contributor', 'author: !evil contributor'),
  ])
    expect(() => parseSkillText(content)).toThrow()
  const base = [data('SKILL.md', body())]
  for (const x of [
    '../x',
    '/x',
    'references/../../x',
    'references/a\\b',
    'references/.env',
    'assets/NUL.txt',
    'references/a:foo',
    'references/.git/a',
  ])
    expect(() => preparePackage([...base, data(x, 'x')], { kind: 'local' })).toThrow()
  expect(() =>
    preparePackage([...base, data('references/X.md', 'x'), data('references/x.md', 'x')], {
      kind: 'local',
    })
  ).toThrow()
  expect(() =>
    preparePackage([...base, data('references/keys.md', 'API_KEY: sk-123456789012345')], {
      kind: 'local',
    })
  ).toThrow()
  const pkg = packageOf()
  expect(readPackageResource(pkg, 'references/source.md')).toBe('真实参考')
  expect(() => readPackageResource(pkg, 'scripts/run.sh')).toThrow()
  expect(() => readPackageResource(pkg, '../SKILL.md')).toThrow()
  expect(packageOf('new').digest).not.toBe(pkg.digest)
})
it('安装预览绑定服务端版本/摘要、待重启、禁用/更新失败保留/恢复/卸载及资源读取', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'skills-package-')),
    env = { AGENT_DATA_DIR: dir }
  try {
    let mgr = await ManagedInstallations.open(env)
    const pkg = packageOf(),
      preview = await mgr.previewPackage(pkg),
      state = await mgr.state()
    expect(state.skills).toEqual([])
    const change = {
      kind: 'skill' as const,
      confirmed: true as const,
      name: pkg.name,
      digest: pkg.digest,
      revision: state.revision,
      action: 'install' as const,
      token: preview.token!,
    }
    await expect(mgr.change({ ...change, digest: '0'.repeat(64) })).rejects.toThrow()
    let pending = await mgr.change(change)
    expect(pending.skills).toEqual([
      expect.objectContaining({ installed: true, active: false, digest: pkg.digest }),
    ])
    expect(mgr.active.skills).toEqual([])
    mgr = await ManagedInstallations.open(env)
    const runtime = await openEnvironment(env, mgr.active)
    try {
      expect(runtime.tools.read_skill_resource).toBeDefined()
      const metadata = runtime.harness.management.skills.find((s) => s.name === pkg.name)!
      expect(metadata.digest).toBe(pkg.digest)
      expect(runtime.tools.load_skill.description).not.toContain('仅参考内容')
      const usage = {
        inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 2, text: 2, reasoning: undefined },
      }
      const request = (toolName: string, input: unknown, toolCallId: string) => ({
        content: [
          { type: 'tool-call' as const, toolName, input: JSON.stringify(input), toolCallId },
        ],
        finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
        usage,
        warnings: [],
      })
      const model = new MockLanguageModelV4({
        doGenerate: [
          request('load_skill', { name: pkg.name }, 's1'),
          request('read_skill_resource', { name: pkg.name, path: 'references/source.md' }, 's2'),
          {
            content: [{ type: 'text' as const, text: '完成' }],
            finishReason: { unified: 'stop' as const, raw: 'stop' },
            usage,
            warnings: [],
          },
        ],
      })
      const actual = await createAgent(model, runtime.tools).generate({ prompt: '使用已注册技能' })
      expect(actual.steps[0].toolResults[0].output).toContain('仅参考内容')
      expect(actual.steps[1].toolResults[0].output).toEqual({
        untrusted: true,
        content: '真实参考',
      })
      expect(JSON.stringify(model.doGenerateCalls[2].prompt)).toContain('真实参考')
      const snapshot = await runtime.harness.management.skillSnapshot({
        name: pkg.name,
        digest: pkg.digest,
      })
      const content = await prepareUserContent('任务', [], false, [], [], [snapshot])
      expect(inspectUserMessage({ role: 'user', content }).attachments[0].skillReference).toEqual({
        name: pkg.name,
        digest: pkg.digest,
      })
      await expect(
        runtime.harness.management.skillSnapshot({ name: pkg.name, digest: '0'.repeat(64) })
      ).rejects.toThrow()
      const call = { toolCallId: 'r', messages: [], context: {} }
      expect(
        await runtime.tools.read_skill_resource.execute!(
          { name: pkg.name, path: 'references/source.md' },
          call
        )
      ).toEqual({ untrusted: true, content: '真实参考' })
      await expect(
        Promise.resolve(
          runtime.tools.read_skill_resource.execute!(
            { name: pkg.name, path: 'scripts/run.sh' },
            call
          )
        )
      ).rejects.toThrow()
      pending = await mgr.state()
      pending = await mgr.change({
        kind: 'skill',
        action: 'disable',
        confirmed: true,
        name: pkg.name,
        digest: pkg.digest,
        revision: pending.revision,
      })
      expect(pending.skills[0]).toMatchObject({ enabled: false, active: true })
      expect(await runtime.harness.management.previewSkill(pkg.name)).toContain('仅参考内容')
    } finally {
      await runtime.close()
    }
    mgr = await ManagedInstallations.open(env)
    expect(mgr.active.skills).toEqual([])
    const p2 = packageOf('new'),
      next = await mgr.previewPackage(p2)
    pending = await mgr.state()
    const update = {
      kind: 'skill' as const,
      action: 'update' as const,
      confirmed: true as const,
      token: next.token!,
      name: p2.name,
      digest: p2.digest,
      revision: pending.revision,
      previousDigest: pkg.digest,
    }
    const before = await readFile(join(dir, 'managed-tools.json'), 'utf8')
    await expect(mgr.change({ ...update, previousDigest: '0'.repeat(64) })).rejects.toThrow()
    expect(await readFile(join(dir, 'managed-tools.json'), 'utf8')).toBe(before)
    pending = await mgr.change(update)
    expect(pending.skills[0]).toMatchObject({ digest: p2.digest, enabled: false })
    pending = await mgr.change({
      kind: 'skill',
      action: 'enable',
      confirmed: true,
      name: p2.name,
      digest: p2.digest,
      revision: pending.revision,
    })
    mgr = await ManagedInstallations.open(env)
    expect(mgr.active.skills).toHaveLength(1)
    pending = await mgr.state()
    await mgr.change({
      kind: 'skill',
      action: 'uninstall',
      confirmed: true,
      name: p2.name,
      digest: p2.digest,
      revision: pending.revision,
    })
    expect((await ManagedInstallations.open(env)).active.skills).toEqual([])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
it('外部资源文件的真实变化、软链接与拒绝技能权限不绕过版本绑定', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'skill-source-'))
  try {
    const root = join(dir, 'test-skill'),
      refs = join(root, 'references')
    await mkdir(refs, { recursive: true })
    await writeFile(join(root, 'SKILL.md'), body())
    await writeFile(join(refs, 'r.md'), 'old')
    const source = await discoverSkills(dir)
    expect(await source.resource('test-skill', 'references/r.md')).toBe('old')
    const denied = await openEnvironment({
      AGENT_SKILLS_DIR: dir,
      AGENT_DATA_DIR: join(dir, 'state'),
      AGENT_PERMISSIONS: '{"tools":{"load_skill":"deny"}}',
    })
    try {
      expect(denied.tools.read_skill_resource).toBeUndefined()
      expect(denied.harness.management.skills).toEqual([])
    } finally {
      await denied.close()
    }
    await writeFile(join(refs, 'r.md'), 'new')
    await expect(source.resource('test-skill', 'references/r.md')).rejects.toThrow()
    await symlink(join(refs, 'r.md'), join(refs, 'link.md'))
    expect((await discoverSkills(dir)).validation).toEqual([{ name: 'test-skill', valid: false }])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
it('固定 GitHub commit 与 blob 实际字节校验、禁止软链接/任意地址与重定向', async () => {
  const commit = 'a'.repeat(40),
    tree = 'b'.repeat(40),
    bytes = Buffer.from(body())
  const sha = createHash('sha1')
    .update('blob ' + bytes.length + '\0')
    .update(bytes)
    .digest('hex')
  let mode = '100644',
    corrupt = false
  const reader = async (url: URL) => {
    if (url.hostname === 'raw.githubusercontent.com') return corrupt ? Buffer.from('wrong') : bytes
    if (url.pathname.includes('/git/commits/'))
      return Buffer.from(JSON.stringify({ sha: commit, tree: { sha: tree } }))
    return Buffer.from(
      JSON.stringify({
        truncated: false,
        tree: [{ path: 'skills/test-skill/SKILL.md', type: 'blob', mode, sha, size: bytes.length }],
      })
    )
  }
  const sources = new SkillSources(reader)
  const spec = {
    kind: 'github' as const,
    repository: 'example/skills',
    commit,
    path: 'skills/test-skill',
  }
  const pkg = await sources.remote(spec)
  expect(pkg.source).toMatchObject(spec)
  corrupt = true
  await expect(sources.remote(spec)).rejects.toThrow('指纹')
  corrupt = false
  mode = '120000'
  await expect(sources.remote(spec)).rejects.toThrow()
  expect(() => skillSourceUrl(new URL('https://127.0.0.1/'))).toThrow()
  expect(() => skillSourceUrl(new URL('https://api.skillhub.cn.example.net/'))).toThrow()
  expect(() =>
    skillSourceUrl(new URL('https://skillhub-123.cos.accelerate.myqcloud.com/'))
  ).toThrow()
  expect(
    skillSourceUrl(new URL('https://skillhub-123.cos.accelerate.myqcloud.com/'), true).hostname
  ).toContain('myqcloud.com')
})
it('SkillHub 实际 Ed25519 验签与原文 hash 绑定；篡改、命名空间错配、签名不能授予权限', async () => {
  const bytes = Buffer.from(body()),
    sha = hashBytes(bytes),
    digest = hashBytes('SKILL.md:' + sha + '\n')
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')
  const payload = JSON.stringify({
    issuer: 'skillhub.cn',
    skill_slug: 'test-skill',
    skill_version: '1.0',
    file_count: 1,
    content_hash: digest,
    v: 1,
  })
  let corrupted = false,
    badNamespace = false,
    badSignature = false
  const read = async (url: URL) => {
    if (url.pathname.endsWith('/files'))
      return Buffer.from(
        JSON.stringify({
          count: 1,
          namespace: { handle: badNamespace ? 'wrong' : 'author' },
          version: '1.0',
          files: [{ path: 'SKILL.md', size: bytes.length, sha256: sha }],
        })
      )
    if (url.pathname.endsWith('/signature'))
      return Buffer.from(
        JSON.stringify({
          content_hash: digest,
          hash_version: 1,
          key_id: 'official',
          payload,
          signature: badSignature
            ? Buffer.alloc(64).toString('base64')
            : sign(null, Buffer.from(payload), privateKey).toString('base64'),
          signed: true,
        })
      )
    if (url.pathname.endsWith('/keys'))
      return Buffer.from(
        JSON.stringify({
          keys: [
            {
              key_id: 'official',
              algorithm: 'Ed25519',
              public_key_raw_b64: raw,
              status: 'active',
              issuer: 'skillhub.cn',
            },
          ],
        })
      )
    return corrupted ? Buffer.from('wrong') : bytes
  }
  const sources = new SkillSources(read)
  const spec = {
    kind: 'skillhub' as const,
    slug: 'test-skill',
    namespace: 'author',
    version: '1.0',
  }
  expect((await sources.remote(spec)).source).toEqual({
    ...spec,
    contentHash: digest,
    keyId: 'official',
  })
  corrupted = true
  await expect(sources.remote(spec)).rejects.toThrow()
  corrupted = false
  badNamespace = true
  await expect(sources.remote(spec)).rejects.toThrow()
  badNamespace = false
  badSignature = true
  await expect(sources.remote(spec)).rejects.toThrow()
})

it('项目技能只从明确授权的真实注册工作区发现，不跨项目或静默覆盖', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-project-skills-'))
  try {
    const a = join(dir, 'a'),
      b = join(dir, 'b'),
      skills = join(a, '.agents', 'skills', 'test-skill')
    await mkdir(skills, { recursive: true })
    await mkdir(b)
    await writeFile(join(skills, 'SKILL.md'), body())
    const config = {
      AGENT_DATA_DIR: join(dir, 'state'),
      AGENT_WORKSPACE_MODE: 'read-only',
      AGENT_PERMISSIONS: '{"tools":{"load_skill":"allow"}}',
    }
    const off = await openEnvironment({ ...config, AGENT_WORKSPACE: a })
    const on = await openEnvironment({ ...config, AGENT_WORKSPACE: a, AGENT_PROJECT_SKILLS: '1' })
    const other = await openEnvironment({
      ...config,
      AGENT_WORKSPACE: b,
      AGENT_PROJECT_SKILLS: '1',
    })
    try {
      expect(off.harness.management.skills).toEqual([])
      expect(other.harness.management.skills).toEqual([])
      expect(on.harness.management.skills[0]).toMatchObject({
        name: 'test-skill',
        scope: 'project',
        manualAllowed: true,
      })
      expect(on.harness.scope).not.toBe(other.harness.scope)
    } finally {
      await Promise.all([off.close(), on.close(), other.close()])
    }
    await expect(
      openEnvironment({
        ...config,
        AGENT_WORKSPACE: a,
        AGENT_PROJECT_SKILLS: '1',
        AGENT_SKILLS_DIR: join(a, '.agents', 'skills'),
      })
    ).rejects.toThrow('名称冲突')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('外部发现忽略不支持的真实目录条目，而不丢弃其它可用结果', async () => {
  const sources = new SkillSources(async () =>
    Buffer.from(
      JSON.stringify({
        skills: [
          { source: 'not-a-github-repo', skillId: 'invalid', name: 'bad' },
          { source: 'owner/..', skillId: 'unsafe', name: 'bad' },
          { source: 'owner/repo', skillId: 'valid-skill', name: 'valid' },
        ],
      })
    )
  )
  expect(await sources.discover('skills.sh', 'valid')).toEqual([
    { source: 'skills.sh', name: 'valid-skill', repository: 'owner/repo' },
  ])
})
