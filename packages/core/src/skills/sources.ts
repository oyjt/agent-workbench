import { createHash, createPublicKey, verify } from 'node:crypto'
import { Agent } from 'undici'
import { z } from 'zod'
import type { SkillDiscovery, SkillRemote, SkillFile } from '@agent-workbench/protocol/search'
import { publicAddresses, publicUrl } from '../tools/web-fetch.ts'
import { abortable } from '../agent/abortable.ts'
import {
  hashBytes,
  packageBytes,
  packageFiles,
  preparePackage,
  skillBytes,
  strictText,
  validPackagePath,
  validatePackageFiles,
  type SkillPackage,
} from './package.ts'

const fixedHosts = new Set([
  'skills.sh',
  'api.github.com',
  'raw.githubusercontent.com',
  'api.skillhub.cn',
])
const cosHost = /^skillhub-[0-9]+\.cos(?:\.[a-z0-9-]+)?\.myqcloud\.com$/
const limitJson = 2 * 1024 * 1024
const repoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const slugPattern = /^[a-zA-Z0-9_-]{1,120}$/
const versionPattern = /^[a-zA-Z0-9_.+-]{1,80}$/
const hex40 = z.string().regex(/^[a-f0-9]{40}$/)
const hex64 = z.string().regex(/^[a-f0-9]{64}$/)
const namespace = z.object({ handle: z.string().regex(slugPattern) })
const remoteSkill = z.object({
  slug: z.string().regex(slugPattern),
  namespace,
  version: z.string().regex(versionPattern),
  name: z.string().max(300),
  description_zh: z.string().max(2000).nullish(),
  description: z.string().max(2000).nullish(),
  isServiceized: z.boolean().optional(),
})
type Reader = (url: URL, limit: number, signal: AbortSignal, allowCos?: boolean) => Promise<Buffer>

export function skillSourceUrl(value: URL, allowCos = false) {
  const url = publicUrl(value.href)
  if (
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    (!fixedHosts.has(url.hostname) && !(allowCos && cosHost.test(url.hostname)))
  )
    throw Error('拒绝不受信的技能来源地址')
  return url
}
/** 只有固定来源及 SkillHub 单次签名下载地址，DNS 检查绑定实际 HTTPS 连接。无认证头、Cookie 或用户上下文。 */
async function fetchBytes(
  value: URL,
  limit: number,
  signal: AbortSignal,
  allowCos = false
): Promise<Buffer> {
  let url = skillSourceUrl(value)
  for (let hop = 0; hop < 2; hop++) {
    const addresses = await abortable(signal, () => publicAddresses(url))
    signal.throwIfAborted()
    const dispatcher = new Agent({
      connect: {
        lookup: (_hostname, opts, callback) => {
          if (opts.all) callback(null, addresses)
          else callback(null, addresses[0].address, addresses[0].family)
        },
      },
    })
    try {
      const response = await fetch(url, {
        signal,
        redirect: 'manual',
        dispatcher,
        headers: { accept: '*/*', 'user-agent': 'AgentWorkbench/1.1' },
      } as RequestInit & { dispatcher: Agent })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location')
        await response.body?.cancel()
        if (!location || hop !== 0 || !allowCos || url.hostname !== 'api.skillhub.cn')
          throw Error('技能来源重定向不允许')
        url = skillSourceUrl(new URL(location, url), true)
        if (!cosHost.test(url.hostname)) throw Error('技能下载跳转地址不受信')
        continue
      }
      if (
        !response.ok ||
        !response.body ||
        Number(response.headers.get('content-length') ?? 0) > limit
      ) {
        await response.body?.cancel()
        throw Error('技能来源请求失败或超限（HTTP ' + response.status + '）')
      }
      const reader = response.body.getReader(),
        chunks: Uint8Array[] = []
      let size = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if ((size += value.length) > limit) throw Error('技能来源响应超限')
          chunks.push(value)
        }
        return Buffer.concat(chunks)
      } finally {
        await reader.cancel().catch(() => {})
        reader.releaseLock()
      }
    } finally {
      await dispatcher.destroy().catch(() => {})
    }
  }
  throw Error('技能下载重定向超限')
}
const urlOf = (host: string, path: string, query?: Record<string, string>) => {
  const url = new URL('https://' + host + path)
  if (query) url.search = new URLSearchParams(query).toString()
  return url
}
const deadline = (signal?: AbortSignal) =>
  AbortSignal.any([AbortSignal.timeout(45_000), ...(signal ? [signal] : [])])
function json(bytes: Buffer): unknown {
  return JSON.parse(strictText(bytes))
}
function repositoryParts(repository: string) {
  if (
    !repoPattern.test(repository) ||
    repository.length > 150 ||
    repository.split('/').some((s) => s === '.' || s === '..')
  )
    throw Error('GitHub 仓库坐标无效')
  return repository.split('/').map(encodeURIComponent).join('/')
}
function relativePath(path: string) {
  if (
    path &&
    (!path
      .split('/')
      .every(
        (p) => ['.agents', '.claude', '.codex', '.github'].includes(p) || validPackagePath(p)
      ) ||
      path.split('/').length > 10)
  )
    throw Error('技能目录路径无效')
  return path
}
const treeSchema = z.object({
  truncated: z.literal(false),
  tree: z
    .array(
      z.object({
        path: z.string().max(500),
        type: z.enum(['tree', 'blob', 'commit']),
        mode: z.string(),
        sha: hex40,
        size: z.number().int().nonnegative().optional(),
      })
    )
    .max(15000),
})

export class SkillSources {
  private readonly read: Reader
  constructor(read: Reader = fetchBytes) {
    this.read = read
  }
  private async get(url: URL, signal: AbortSignal) {
    return json(await this.read(url, limitJson, signal))
  }
  async discover(
    source: 'skills.sh' | 'skillhub',
    query: string,
    signal?: AbortSignal
  ): Promise<SkillDiscovery[]> {
    const q = z.string().trim().min(1).max(100).parse(query),
      abort = deadline(signal)
    if (source === 'skills.sh') {
      const data = z
        .object({ skills: z.array(z.unknown()).max(500) })
        .parse(await this.get(urlOf('skills.sh', '/api/search', { q }), abort))
      const result = z.object({
        source: z.string().regex(repoPattern).max(150),
        skillId: z
          .string()
          .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
          .max(64),
        name: z.string().max(200),
      })
      return data.skills
        .flatMap((item) => {
          const parsed = result.safeParse(item)
          if (!parsed.success) return []
          try {
            repositoryParts(parsed.data.source)
            return [
              {
                source: 'skills.sh' as const,
                name: parsed.data.skillId,
                repository: parsed.data.source,
              },
            ]
          } catch {
            return []
          }
        })
        .slice(0, 20)
    }
    const data = z
      .object({ code: z.literal(0), data: z.object({ skills: z.array(z.unknown()).max(500) }) })
      .parse(
        await this.get(
          urlOf('api.skillhub.cn', '/api/skills', { q, page: '1', pageSize: '20' }),
          abort
        )
      )
    return data.data.skills
      .flatMap((item) => {
        const s = remoteSkill.safeParse(item)
        if (!s.success || s.data.isServiceized) return []
        const v = s.data
        return [
          {
            source: 'skillhub' as const,
            name: v.name,
            description: v.description_zh ?? v.description ?? undefined,
            slug: v.slug,
            namespace: v.namespace.handle,
            version: v.version,
          },
        ]
      })
      .slice(0, 20)
  }
  private async githubTree(repo: string, commit: string, signal: AbortSignal) {
    const info = z
      .object({ sha: hex40, tree: z.object({ sha: hex40 }) })
      .parse(
        await this.get(urlOf('api.github.com', '/repos/' + repo + '/git/commits/' + commit), signal)
      )
    if (info.sha !== commit) throw Error('GitHub commit 不匹配')
    return treeSchema.parse(
      await this.get(
        urlOf('api.github.com', '/repos/' + repo + '/git/trees/' + info.tree.sha, {
          recursive: '1',
        }),
        signal
      )
    ).tree
  }
  /** 搜索结果不等于安装版本；仅在用户点击预览后解析固定 commit，歧义目录拒绝。 */
  async fromDiscovery(repository: string, name: string, signal?: AbortSignal) {
    const repo = repositoryParts(repository),
      abort = deadline(signal)
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) throw Error('技能名称无效')
    const head = z
      .array(z.object({ sha: hex40 }))
      .length(1)
      .parse(
        await this.get(
          urlOf('api.github.com', '/repos/' + repo + '/commits', { per_page: '1' }),
          abort
        )
      )[0].sha
    const tree = await this.githubTree(repo, head, abort)
    const candidates = tree
      .filter((e) => e.type === 'blob' && e.path.endsWith('/' + name + '/SKILL.md'))
      .map((e) => e.path.slice(0, -'/SKILL.md'.length))
    if (tree.some((e) => e.path === 'SKILL.md') && repo.split('/').at(-1) === name)
      candidates.push('')
    if (tree.some((e) => e.path === name + '/SKILL.md')) candidates.push(name)
    const paths = [...new Set(candidates)]
    if (paths.length !== 1) throw Error('GitHub 技能目录未唯一定位，请指定 commit 与目录')
    return this.github(repository, head, paths[0], abort, tree)
  }
  private async githubFiles(
    repository: string,
    commit: string,
    path: string,
    signal: AbortSignal,
    existingTree?: Awaited<ReturnType<SkillSources['githubTree']>>
  ) {
    const repo = repositoryParts(repository),
      fixed = hex40.parse(commit),
      prefix = relativePath(path)
    const tree = existingTree ?? (await this.githubTree(repo, fixed, signal))
    const branch = tree.filter((e) => (prefix ? e.path.startsWith(prefix + '/') : true))
    const entries = branch.filter((e) => e.type !== 'tree')
    if (
      !entries.length ||
      entries.length > packageFiles ||
      entries.some(
        (e) =>
          e.type !== 'blob' ||
          !['100644', '100755'].includes(e.mode) ||
          e.size === undefined ||
          e.size > skillBytes
      ) ||
      entries.reduce((n, e) => n + (e.size ?? 0), 0) > packageBytes
    )
      throw Error('GitHub 技能包超限或含链接、子模块')
    const files: SkillFile[] = []
    for (const e of entries) {
      const relative = prefix ? e.path.slice(prefix.length + 1) : e.path
      if (!validPackagePath(relative)) throw Error('GitHub 包含非法路径')
      const data = await this.read(
        urlOf(
          'raw.githubusercontent.com',
          '/' + repo + '/' + fixed + '/' + e.path.split('/').map(encodeURIComponent).join('/')
        ),
        skillBytes,
        signal
      )
      // GitHub tree blob SHA 是 Git 对象摘要，实际 bytes 同时参加 SHA256 包快照。
      if (
        data.length !== e.size ||
        createHash('sha1')
          .update('blob ' + data.length + '\0')
          .update(data)
          .digest('hex') !== e.sha
      )
        throw Error('GitHub 文件指纹不符')
      files.push({ path: relative, data: data.toString('base64') })
    }
    validatePackageFiles(files)
    return { files, source: { kind: 'github' as const, repository, commit: fixed, path: prefix } }
  }
  private async github(
    repository: string,
    commit: string,
    path: string,
    signal: AbortSignal,
    tree?: Awaited<ReturnType<SkillSources['githubTree']>>
  ): Promise<SkillPackage> {
    const { files, source } = await this.githubFiles(repository, commit, path, signal, tree)
    return preparePackage(files, source, source.path ? source.path.split('/').at(-1) : undefined)
  }
  /** 插件复用固定 commit 下载、blob SHA 与整包路径校验；不运行或解压文件。 */
  async pluginFiles(repository: string, commit: string, path: string, signal?: AbortSignal) {
    return this.githubFiles(repository, commit, path, deadline(signal))
  }
  async remote(source: SkillRemote, signal?: AbortSignal) {
    const abort = deadline(signal)
    if (source.kind === 'github')
      return this.github(source.repository, source.commit, source.path, abort)
    const slug = z.string().regex(slugPattern).parse(source.slug),
      selected = z.string().regex(slugPattern).parse(source.namespace),
      version = z.string().regex(versionPattern).parse(source.version)
    const base = '/api/v1/skills/' + encodeURIComponent(slug)
    const query = { namespace: selected, version }
    const fileList = z.object({
      count: z
        .number()
        .int()
        .min(1)
        .max(packageFiles + 1),
      namespace,
      version: z.string(),
      files: z
        .array(
          z.object({
            path: z.string().max(240),
            size: z.number().int().nonnegative().max(skillBytes),
            sha256: hex64,
          })
        )
        .max(packageFiles + 1),
    })
    const list = fileList.parse(
      await this.get(urlOf('api.skillhub.cn', base + '/files', query), abort)
    )
    if (
      list.namespace.handle !== selected ||
      list.version !== version ||
      list.count !== list.files.length
    )
      throw Error('SkillHub 版本或命名空间不符')
    const included = list.files.filter((f) => f.path !== '_meta.json')
    if (
      included.some((f) => !validPackagePath(f.path)) ||
      included.reduce((n, f) => n + f.size, 0) > packageBytes
    )
      throw Error('SkillHub 技能包路径或大小不符')
    const signature = z
      .object({
        content_hash: hex64,
        hash_version: z.literal(1),
        key_id: z.string().min(1).max(120),
        payload: z.string().max(8000),
        signature: z.string().max(256),
        signed: z.literal(true),
      })
      .parse(
        await this.get(
          urlOf(
            'api.skillhub.cn',
            '/api/v1/open/skills/' +
              encodeURIComponent(slug) +
              '/versions/' +
              encodeURIComponent(version) +
              '/signature',
            { namespace: selected }
          ),
          abort
        )
      )
    const keys = z
      .object({
        keys: z
          .array(
            z.object({
              key_id: z.string(),
              algorithm: z.literal('Ed25519'),
              public_key_raw_b64: z.string(),
              status: z.string(),
              issuer: z.literal('skillhub.cn'),
            })
          )
          .max(16),
      })
      .parse(await this.get(urlOf('api.skillhub.cn', '/api/v1/open/platform/keys'), abort))
    const key = keys.keys.find((k) => k.key_id === signature.key_id && k.status === 'active')
    if (!key) throw Error('SkillHub 签名公钥不可用')
    const raw = Buffer.from(key.public_key_raw_b64, 'base64'),
      signed = Buffer.from(signature.signature, 'base64')
    if (
      raw.length !== 32 ||
      signed.length !== 64 ||
      !verify(
        null,
        Buffer.from(signature.payload),
        createPublicKey({
          key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]),
          format: 'der',
          type: 'spki',
        }),
        signed
      )
    )
      throw Error('SkillHub 签名无效')
    const payload = z
      .object({
        issuer: z.literal('skillhub.cn'),
        skill_slug: z.literal(slug),
        skill_version: z.literal(version),
        file_count: z.literal(included.length),
        content_hash: hex64,
        v: z.literal(1),
      })
      .parse(JSON.parse(signature.payload))
    const files: SkillFile[] = []
    const verifiedHashes: string[] = []
    for (const f of included.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
      const bytes = await this.read(
        urlOf('api.skillhub.cn', base + '/file', { ...query, path: f.path }),
        skillBytes,
        abort,
        true
      )
      const actual = hashBytes(bytes)
      if (bytes.length !== f.size || actual !== f.sha256) throw Error('SkillHub 文件指纹不符')
      verifiedHashes.push(f.path + ':' + actual + '\n')
      files.push({ path: f.path, data: bytes.toString('base64') })
    }
    const contentHash = hashBytes(verifiedHashes.join(''))
    if (contentHash !== signature.content_hash || contentHash !== payload.content_hash)
      throw Error('SkillHub 签名内容摘要不符')
    // 只记录平台验证过的内容完整性。目录标签、签名不提供执行权限。
    return preparePackage(files, {
      kind: 'skillhub',
      slug,
      namespace: selected,
      version,
      keyId: signature.key_id,
      contentHash,
    })
  }
}
