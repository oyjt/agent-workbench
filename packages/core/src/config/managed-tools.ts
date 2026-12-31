import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { access, lstat, mkdir, open, realpath, readdir, unlink } from 'node:fs/promises'
import { constants } from 'node:fs'
import { z } from 'zod'
import { dataDirectory, writeCatalog } from './catalog-file.ts'
import { parseMcpConfig, readMcpConfig, type McpDefinition } from '../mcp/index.ts'
import { parseSkillText } from '../skills/index.ts'
import {
  preparePackage,
  packageContent,
  packageFilesInfo,
  skillCredential,
  type SkillPackage,
} from '../skills/package.ts'
import { randomUUID } from 'node:crypto'
import {
  preparePlugin,
  pluginSummary,
  pluginCommandId,
  type DeclarativePlugin,
} from '../extensions/declarative.ts'
import {
  pluginSourceSchema,
  skillFileSchema,
  skillSourceSchema,
} from '@agent-workbench/protocol/search'
import { readBoundedText } from '../tools/safe-files.ts'
import { stableHash } from '../agent/prompt.ts'
import type {
  InstallationChange,
  InstallationEntry,
  InstallationState,
  SkillInstallPreview,
  McpInstallPreview,
  PluginInstallPreview,
  PluginSummary,
} from '@agent-workbench/protocol/search'

const hash = z.string().regex(/^[a-f0-9]{64}$/)
const name = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
const base = { name, digest: hash }
const registryDefinition = z
  .object({
    name: z.string().regex(/^registry-[a-f0-9]{11}$/),
    transport: z.literal('http'),
    url: z.string().url().max(2048),
    headers: z.object({}).strict(),
    trust: z.literal('public'),
    workspace: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{0,63}$/)
      .optional(),
  })
  .strict()
const registrySource = z
  .object({ name: z.string().min(1).max(250), version: z.string().min(1).max(120) })
  .strict()

const pluginBinding = z.object({ name, digest: hash }).strict()
const pluginRecord = z
  .object({
    ...base,
    files: z.array(skillFileSchema).min(1).max(40),
    source: pluginSourceSchema,
    enabled: z.boolean().optional(),
    workspace: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{0,63}$/)
      .optional(),
    mcp: z.array(pluginBinding).max(8),
  })
  .strict()
type PluginRecord = z.infer<typeof pluginRecord>
const record = z
  .object({
    version: z.literal(1),
    plugins: z.array(pluginRecord).max(8).optional(),
    mcp: z
      .array(
        z
          .object({
            ...base,
            enabled: z.boolean().optional(),
            registry: z
              .object({ definition: registryDefinition, source: registrySource })
              .strict()
              .optional(),
          })
          .strict()
      )
      .max(8),
    skills: z
      .array(
        z.union([
          z
            .object({
              ...base,
              content: z.string().min(1).max(32_000),
              enabled: z.boolean().optional(),
            })
            .strict(),
          z
            .object({
              ...base,
              files: z.array(skillFileSchema).min(1).max(40),
              source: skillSourceSchema,
              enabled: z.boolean().optional(),
            })
            .strict(),
        ])
      )
      .max(8),
  })
  .strict()
  .refine(
    (v) =>
      new Set(v.mcp.map((x) => x.name)).size === v.mcp.length &&
      new Set(v.skills.map((x) => x.name)).size === v.skills.length
  )
type Catalog = z.infer<typeof record>
const empty = (): Catalog => ({ version: 1, mcp: [], skills: [] })
const maxBytes = 512 * 1024
const mcpDigest = (value: McpDefinition) => stableHash(value)
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
// 用户配置的数据目录可位于系统路径别名（macOS /tmp 等）；锁定实际目录，受管文件本身仍拒绝链接。
async function canonicalDirectory(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch (error) {
    if (!missing(error) || dirname(path) === path) throw error
    return join(await canonicalDirectory(dirname(path)), basename(path))
  }
}

export type ManagedRuntime = {
  mcp: McpDefinition[]
  skills: (string | SkillPackage)[]
  fingerprint?: string
  plugins?: (DeclarativePlugin & { workspace?: string; mcp: string[] })[]
}
function validateSkill(content: string, existing = false) {
  if (skillCredential.test(content)) throw Error('技能正文疑似包含敏感凭据')
  return parseSkillText(content, existing)
}
function validateCatalog(value: unknown) {
  const result = record.parse(value)
  for (const item of result.mcp)
    if (item.registry) {
      const checked = parseMcpConfig({ servers: [item.registry.definition] }).servers[0]
      if (checked.name !== item.name || stableHash([checked, item.registry.source]) !== item.digest)
        throw Error('Registry MCP 版本指纹无效')
    }
  for (const skill of result.skills) {
    const parsed =
      'content' in skill
        ? validateSkill(skill.content, true)
        : preparePackage(skill.files, skill.source, skill.name)
    if (parsed.name !== skill.name || parsed.digest !== skill.digest)
      throw Error('受管技能内容指纹不符')
  }
  const plugins = (result.plugins ?? []).map((item) => {
    const plugin = preparePlugin(item.files, item.source)
    if (
      plugin.manifest.id !== item.name ||
      stableHash([plugin.digest, item.workspace ?? null, item.mcp]) !== item.digest ||
      JSON.stringify(plugin.manifest.mcp) !== JSON.stringify(item.mcp.map((m) => m.name))
    )
      throw Error('受管插件内容或 MCP 授权指纹无效')
    return plugin
  })
  const duplicate = (names: string[]) => new Set(names).size !== names.length
  if (
    duplicate(plugins.map((p) => p.manifest.id)) ||
    duplicate([
      ...result.skills.map((s) => s.name),
      ...plugins.flatMap((p) => p.skills.map((s) => s.name)),
    ]) ||
    duplicate([
      ...result.mcp.map((m) => m.name),
      ...(result.plugins ?? []).flatMap((p) => p.mcp.map((m) => m.name)),
    ]) ||
    duplicate(
      plugins.flatMap((p) => p.manifest.commands.map((c) => pluginCommandId(p.manifest.id, c.name)))
    )
  )
    throw Error('插件贡献名称冲突')
  return result
}
/** 可信安装清单只从管理员显式设置的本地正常文件读取；不接受客户端路径。 */
async function loadManifest(env: NodeJS.ProcessEnv): Promise<McpDefinition[]> {
  if (!env.AGENT_MCP_INSTALL_FILE) return []
  const requested = resolve(env.AGENT_MCP_INSTALL_FILE)
  const root = await realpath(dirname(requested))
  const path = join(root, basename(requested))
  const definitions = parseMcpConfig(JSON.parse(await readBoundedText(root, path, 64_000))).servers
  for (const item of definitions) {
    if (item.transport === 'http' && item.oauth)
      throw Error('OAuth 当前只允许 AGENT_MCP_CONFIG 直接可信配置')
    if (
      item.transport === 'stdio' &&
      (!isAbsolute(item.command) ||
        /^(?:npx|npm|pnpm|pnpx|yarn|bunx|uvx|pipx|pip|git|curl|wget|sh|bash|zsh|fish|cmd|powershell|pwsh|wsl|env|sudo|doas|xargs|busybox|timeout|nice|nohup|su|script)(?:\.exe|\.cmd)?$/i.test(
          basename(item.command)
        ) ||
        item.args.some((arg) => /^(?:-e|-c|-p|--eval(?:=|$)|--print(?:=|$))/i.test(arg)))
    )
      throw Error('受管 stdio 仅接受可信清单中的已安装绝对路径程序，不支持安装器、Shell 或内联脚本')
  }
  for (const item of definitions)
    if (item.transport === 'stdio') {
      const actual = await realpath(item.command)
      if (actual !== resolve(item.command) || !(await lstat(actual)).isFile())
        throw Error('受管 stdio 必须使用实际已安装可执行文件路径')
      await access(actual, constants.X_OK)
    }
  return definitions
}
async function externalMcpNames(env: NodeJS.ProcessEnv) {
  return env.AGENT_MCP_CONFIG
    ? (await readMcpConfig(env.AGENT_MCP_CONFIG)).config.servers.map((s) => s.name)
    : []
}
async function externalSkillNames(env: NodeJS.ProcessEnv) {
  return env.AGENT_SKILLS_DIR ? await readdir(await realpath(env.AGENT_SKILLS_DIR)) : []
}
const mcSource = 'AGENT_MCP_INSTALL_FILE · 本地可信清单'
function pluginDefinitions(item: PluginRecord, manifest: McpDefinition[], external: string[]) {
  return item.mcp.map((binding) => {
    const def = manifest.find((m) => m.name === binding.name)
    if (
      !def ||
      mcpDigest(def) !== binding.digest ||
      external.includes(def.name) ||
      (def.workspace && def.workspace !== item.workspace)
    )
      throw Error('插件 MCP 独立授权来源已变化')
    return item.workspace ? { ...def, workspace: item.workspace } : def
  })
}
function pluginMcpSummary(
  bindings: PluginRecord['mcp'],
  definitions: McpDefinition[]
): PluginSummary['mcp'] {
  return bindings.map((binding) => {
    const def = definitions.find((m) => m.name === binding.name && mcpDigest(m) === binding.digest)
    return {
      ...binding,
      ...(def
        ? {
            transport: def.transport,
            ...(def.transport === 'http' ? { endpoint: new URL(def.url).hostname } : {}),
          }
        : {}),
    }
  })
}

export class ManagedInstallations {
  private readonly env: NodeJS.ProcessEnv
  private readonly root: string
  private runtime: ManagedRuntime
  private activeCatalog: Catalog
  private activationError?: string
  private mcpPreviews = new Map<
    string,
    {
      definition: z.infer<typeof registryDefinition>
      source: z.infer<typeof registrySource>
      digest: string
      revision: string
      expires: number
    }
  >()
  private pluginPreviews = new Map<
    string,
    { item: PluginRecord; revision: string; expires: number; previousDigest?: string }
  >()
  private previews = new Map<
    string,
    { pkg: SkillPackage; expires: number; revision: string; previousDigest?: string }
  >()
  private constructor(
    env: NodeJS.ProcessEnv,
    root: string,
    active: ManagedRuntime,
    activeCatalog: Catalog,
    activationError?: string
  ) {
    this.env = env
    this.root = root
    this.runtime = active
    this.activeCatalog = activeCatalog
    this.activationError = activationError
  }
  get active() {
    return this.runtime
  }
  get activationIssue() {
    return this.activationError
  }
  /** 启动阶段发现连接或扩展冲突时，关闭部分环境后仅允许一次外部配置回退。 */
  disableActive() {
    if (!this.runtime.fingerprint) return false
    this.runtime = { mcp: [], skills: [] }
    this.activeCatalog = empty()
    this.activationError = '受管集合启动失败，本次仅启用原外部配置；请核对、卸载或重新确认后重启'
    return true
  }
  static async open(env: NodeJS.ProcessEnv = process.env) {
    const root = await canonicalDirectory(resolve(dataDirectory(env))),
      initial = await ManagedInstallations.read(root)
    let active: ManagedRuntime = { mcp: [], skills: [] },
      activeCatalog = empty(),
      activationError: string | undefined
    try {
      if (initial.mcp.length || initial.skills.length || initial.plugins?.length) {
        const manifest =
          initial.mcp.some((m) => !m.registry && m.enabled !== false) ||
          initial.plugins?.some((p) => p.enabled !== false && p.mcp.length)
            ? await loadManifest(env)
            : []
        const extMcp = await externalMcpNames(env),
          extSkill = await externalSkillNames(env)
        const definitions = initial.mcp
          .filter((m) => m.enabled !== false)
          .map((item) => {
            const def = item.registry
              ? parseMcpConfig({ servers: [item.registry.definition] }).servers[0]
              : manifest.find((x) => x.name === item.name)
            if (
              !def ||
              (item.registry ? stableHash([def, item.registry.source]) : mcpDigest(def)) !==
                item.digest ||
              extMcp.includes(item.name)
            )
              throw Error('受管 MCP 来源已变化或名称冲突')
            return def
          })
        const enabledPlugins = (initial.plugins ?? []).filter((p) => p.enabled !== false)
        const plugins = enabledPlugins.map((item) => ({
          ...preparePlugin(item.files, item.source),
          workspace: item.workspace,
          mcp: item.mcp.map((m) => m.name),
        }))
        definitions.push(
          ...enabledPlugins.flatMap((item) => pluginDefinitions(item, manifest, extMcp))
        )
        if (
          plugins.some((p) => p.skills.some((s) => extSkill.includes(s.name))) ||
          definitions.length + extMcp.length > 8 ||
          initial.skills.some((item) => item.enabled !== false && extSkill.includes(item.name))
        )
          throw Error('受管工具与外部配置冲突')
        active = {
          mcp: definitions,
          skills: initial.skills
            .filter((s) => s.enabled !== false)
            .map((s) => ('content' in s ? s.content : preparePackage(s.files, s.source, s.name))),
          ...(plugins.length ? { plugins } : {}),
          fingerprint: stableHash(initial),
        }
        activeCatalog = initial
      }
    } catch {
      // 无法验证任一待激活项时，整个受管集合拒绝启动；外部配置仍不受影响。
      activationError =
        '受管安装来源已变化或名称冲突；本次未激活受管集合，请核对清单后重新安装或卸载'
    }
    return new ManagedInstallations({ ...env }, root, active, activeCatalog, activationError)
  }
  private static async assertRoot(root: string, create = false) {
    if (create) await mkdir(root, { recursive: true, mode: 0o700 })
    try {
      const info = await lstat(root)
      if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(root)) !== root)
        throw Error('受管安装目录不安全')
    } catch (error) {
      if (!create && missing(error)) return false
      throw error
    }
    return true
  }
  private static async read(root: string): Promise<Catalog> {
    if (!(await this.assertRoot(root))) return empty()
    const path = join(root, 'managed-tools.json')
    try {
      return validateCatalog(JSON.parse(await readBoundedText(root, path, maxBytes)))
    } catch (error) {
      if (missing(error)) return empty()
      throw error
    }
  }
  previewSkill(content: string): SkillInstallPreview {
    const parsed = validateSkill(content)
    return {
      kind: 'skill',
      name: parsed.name,
      digest: parsed.digest,
      description: parsed.description,
      source: 'SKILL.md',
      active: false,
      installed: false,
      content,
    }
  }
  async previewPackage(pkg: SkillPackage): Promise<SkillInstallPreview> {
    const checked = preparePackage(pkg.files, pkg.source, pkg.name)
    if (checked.digest !== pkg.digest) throw Error('技能包指纹不符')
    const pending = await ManagedInstallations.read(this.root)
    const existing = pending.skills.find((s) => s.name === pkg.name)
    const token = randomUUID(),
      now = Date.now()
    for (const [key, value] of this.previews) if (value.expires < now) this.previews.delete(key)
    if (this.previews.size >= 8) this.previews.delete(this.previews.keys().next().value!)
    this.previews.set(token, {
      pkg: checked,
      expires: now + 300_000,
      revision: stableHash(pending),
      previousDigest: existing?.digest,
    })
    const content = packageContent(checked)
    return {
      kind: 'skill',
      name: checked.name,
      digest: checked.digest,
      description: parseSkillText(content).description,
      source: checked.source.kind,
      skillSource: checked.source,
      files: packageFilesInfo(checked),
      active: false,
      installed: false,
      content,
      token,
      previousDigest: existing?.digest,
    }
  }
  async previewMcp(server: McpDefinition, candidateSource: unknown): Promise<McpInstallPreview> {
    const source = registrySource.parse(candidateSource)
    const definition = registryDefinition.parse(server)
    const checked = parseMcpConfig({ servers: [definition] }).servers[0]
    const digest = stableHash([checked, source]),
      pending = await ManagedInstallations.read(this.root)
    if (
      pending.mcp.some((m) => m.name === definition.name) ||
      (await externalMcpNames(this.env)).includes(definition.name)
    )
      throw Error('MCP 名称冲突，请先确认卸载旧版本')
    const token = randomUUID()
    for (const [key, value] of this.mcpPreviews)
      if (value.expires < Date.now()) this.mcpPreviews.delete(key)
    if (this.mcpPreviews.size >= 8) this.mcpPreviews.delete(this.mcpPreviews.keys().next().value!)
    this.mcpPreviews.set(token, {
      definition,
      source,
      digest,
      revision: stableHash(pending),
      expires: Date.now() + 300_000,
    })
    return {
      kind: 'mcp',
      name: definition.name,
      digest,
      source: '官方 MCP Registry',
      transport: 'http',
      endpoint: definition.url,
      workspace: definition.workspace,
      mcpRegistry: source,
      token,
      active: false,
      installed: false,
    }
  }
  async previewPlugin(
    plugin: DeclarativePlugin,
    workspace?: string,
    knownSkill?: (name: string) => boolean
  ): Promise<PluginInstallPreview> {
    const checked = preparePlugin(plugin.files, plugin.source)
    if (checked.digest !== plugin.digest) throw Error('插件包指纹不符')
    const pending = await ManagedInstallations.read(this.root)
    const existing = pending.plugins?.find((p) => p.name === checked.manifest.id)
    const previousSkills = existing
      ? preparePlugin(existing.files, existing.source).skills.map((s) => s.name)
      : []
    if (checked.skills.some((s) => knownSkill?.(s.name) && !previousSkills.includes(s.name)))
      throw Error('插件技能与现有目录冲突')
    const definitions = checked.manifest.mcp.length ? await loadManifest(this.env) : []
    const bindings = checked.manifest.mcp.map((name) => {
      const def = definitions.find((m) => m.name === name)
      if (!def || (def.workspace && def.workspace !== workspace))
        throw Error('插件只能引用管理员可信 MCP 清单')
      return { name, digest: mcpDigest(def) }
    })
    const item = pluginRecord.parse({
      name: checked.manifest.id,
      digest: stableHash([checked.digest, workspace ?? null, bindings]),
      source: checked.source,
      files: checked.files,
      workspace,
      mcp: bindings,
    })
    await this.checkPlugin(pending, item)
    const token = randomUUID(),
      now = Date.now()
    for (const [key, value] of this.pluginPreviews)
      if (value.expires < now) this.pluginPreviews.delete(key)
    if (this.pluginPreviews.size >= 8)
      this.pluginPreviews.delete(this.pluginPreviews.keys().next().value!)
    this.pluginPreviews.set(token, {
      item,
      expires: now + 300_000,
      revision: stableHash(pending),
      previousDigest: existing?.digest,
    })
    return {
      kind: 'plugin',
      name: item.name,
      digest: item.digest,
      source: item.source.kind,
      active: false,
      installed: false,
      description: checked.manifest.description,
      workspace,
      plugin: pluginSummary(checked, pluginMcpSummary(bindings, definitions)),
      files: packageFilesInfo({ ...checked, name: checked.manifest.id }),
      content: checked.skills
        .map((skill) => skill.name + '\n' + packageContent(skill))
        .join('\n\n'),
      token,
      previousDigest: existing?.digest,
    }
  }
  private async checkPlugin(pending: Catalog, item: PluginRecord) {
    const plugin = preparePlugin(item.files, item.source)
    const externalSkills = await externalSkillNames(this.env)
    if (plugin.skills.some((s) => externalSkills.includes(s.name))) throw Error('插件技能名称冲突')
    const external = await externalMcpNames(this.env)
    pluginDefinitions(item, item.mcp.length ? await loadManifest(this.env) : [], external)
    const plugins = [...(pending.plugins ?? []).filter((p) => p.name !== item.name), item]
    if (plugins.flatMap((p) => p.mcp).length + pending.mcp.length + external.length > 8)
      throw Error('插件 MCP 容量超限')
    validateCatalog({ ...pending, plugins })
  }
  async state(): Promise<InstallationState> {
    const pending = await ManagedInstallations.read(this.root)
    let manifest: McpDefinition[] = [],
      manifestError: string | undefined
    try {
      manifest = await loadManifest(this.env)
    } catch {
      manifestError = '可信 MCP 清单不可读取或校验失败'
    }
    const entry = (
      item: { name: string; digest: string },
      kind: 'mcp' | 'skill',
      installed: boolean,
      active: boolean
    ): InstallationEntry => {
      const mcp =
        kind === 'mcp'
          ? [...pending.mcp, ...this.activeCatalog.mcp].find(
              (m) => m.name === item.name && m.digest === item.digest
            )
          : undefined
      const def =
        mcp?.registry?.definition ??
        (kind === 'mcp'
          ? manifest.find((s) => s.name === item.name && mcpDigest(s) === item.digest)
          : undefined)
      const skill =
        kind === 'skill'
          ? [...pending.skills, ...this.activeCatalog.skills].find(
              (s) => s.name === item.name && s.digest === item.digest
            )
          : undefined
      return {
        kind,
        name: item.name,
        digest: item.digest,
        source:
          kind === 'mcp'
            ? mcp?.registry
              ? '官方 MCP Registry'
              : mcSource
            : skill && 'source' in skill
              ? skill.source.kind
              : 'SKILL.md',
        active,
        installed,
        ...(def
          ? {
              transport: def.transport,
              ...(def.workspace ? { workspace: def.workspace } : {}),
              ...(mcp?.registry ? { mcpRegistry: mcp.registry.source } : {}),
              ...(mcp
                ? {
                    enabled:
                      pending.mcp.find((m) => m.name === mcp.name && m.digest === mcp.digest)
                        ?.enabled !== false,
                  }
                : {}),
              ...(def.transport === 'http'
                ? { endpoint: mcp?.registry ? def.url : new URL(def.url).hostname }
                : {}),
            }
          : {}),
        ...(skill
          ? {
              description:
                'content' in skill
                  ? validateSkill(skill.content, true).description
                  : parseSkillText(packageContent(skill)).description,
              enabled:
                pending.skills.find((s) => s.name === skill.name && s.digest === skill.digest)
                  ?.enabled !== false,
              ...('source' in skill
                ? { skillSource: skill.source, files: packageFilesInfo(skill) }
                : {}),
            }
          : {}),
      }
    }
    const entries = (kind: 'mcp' | 'skill') => {
      const key = kind === 'mcp' ? 'mcp' : 'skills'
      const all = new Map(
        [...this.activeCatalog[key], ...pending[key]].map((x) => [x.name + ':' + x.digest, x])
      )
      return [...all.values()]
        .filter(
          (item) =>
            pending[key].some((v) => v.name === item.name && v.digest === item.digest) ||
            this.activeCatalog[key].some(
              (v) =>
                v.name === item.name &&
                v.digest === item.digest &&
                (!('enabled' in v) || v.enabled !== false)
            )
        )
        .map((item) =>
          entry(
            item,
            kind,
            pending[key].some((v) => v.name === item.name && v.digest === item.digest),
            this.activeCatalog[key].some(
              (v) =>
                v.name === item.name &&
                v.digest === item.digest &&
                (!('enabled' in v) || v.enabled !== false)
            )
          )
        )
    }
    const pluginEntries = [
      ...new Map(
        [...(this.activeCatalog.plugins ?? []), ...(pending.plugins ?? [])].map((item) => [
          item.name + ':' + item.digest + ':' + (item.workspace ?? ''),
          item,
        ])
      ).values(),
    ]
      .map((item) => {
        const desired = pending.plugins?.find(
          (p) => p.name === item.name && p.digest === item.digest && p.workspace === item.workspace
        )
        const active = !!this.activeCatalog.plugins?.some(
          (p) =>
            p.name === item.name &&
            p.digest === item.digest &&
            p.workspace === item.workspace &&
            p.enabled !== false
        )
        const plugin = preparePlugin(item.files, item.source)
        return {
          kind: 'plugin' as const,
          name: item.name,
          digest: item.digest,
          description: plugin.manifest.description,
          source: item.source.kind,
          workspace: item.workspace,
          installed: !!desired,
          active,
          enabled: desired?.enabled !== false,
          plugin: pluginSummary(plugin, pluginMcpSummary(item.mcp, manifest)),
        }
      })
      .filter((item) => item.active || item.installed)
    return {
      revision: stableHash(pending),
      restartRequired: stableHash(pending) !== stableHash(this.activeCatalog),
      manifestConfigured: !!this.env.AGENT_MCP_INSTALL_FILE,
      activationError: this.activationError,
      manifestError,
      mcp: entries('mcp'),
      skills: entries('skill'),
      plugins: pluginEntries,
      candidates: manifest
        .filter(
          (def) =>
            !pending.mcp.some((x) => x.name === def.name) &&
            !pending.plugins?.some((p) => p.mcp.some((m) => m.name === def.name))
        )
        .map((def) =>
          entry(
            { name: def.name, digest: mcpDigest(def) },
            'mcp',
            false,
            this.activeCatalog.mcp.some((x) => x.name === def.name && x.digest === mcpDigest(def))
          )
        ),
    }
  }
  async change(input: InstallationChange) {
    await ManagedInstallations.assertRoot(this.root, true)
    const lock = join(this.root, 'managed-tools.lock')
    const handle = await open(lock, 'wx', 0o600)
    try {
      const pending = await ManagedInstallations.read(this.root)
      if (stableHash(pending) !== input.revision) throw Error('受管安装清单已变化，请重新预览')
      const target = input.kind === 'mcp' ? pending.mcp : pending.skills
      if (input.kind === 'plugin') {
        const plugins = pending.plugins ?? []
        const existing = plugins.find((p) => p.name === input.name)
        if ('token' in input) {
          const preview = this.pluginPreviews.get(input.token)
          if (
            !preview ||
            preview.expires < Date.now() ||
            preview.revision !== input.revision ||
            preview.item.name !== input.name ||
            preview.item.digest !== input.digest ||
            (preview.item.mcp.length && input.mcpConfirmed !== true) ||
            (input.action === 'install'
              ? !!existing
              : !existing ||
                existing.digest !== input.previousDigest ||
                preview.previousDigest !== input.previousDigest)
          )
            throw Error('插件预览或 MCP 独立确认无效')
          await this.checkPlugin(pending, preview.item)
          pending.plugins = [
            ...plugins.filter((p) => p.name !== input.name),
            { ...preview.item, enabled: existing?.enabled },
          ]
          this.pluginPreviews.delete(input.token)
        } else {
          if (!existing || existing.digest !== input.digest) throw Error('插件版本已变化')
          if (input.action === 'uninstall')
            pending.plugins = plugins.filter((p) => p.name !== input.name)
          else {
            if (input.action === 'enable') {
              if (existing.mcp.length && input.mcpConfirmed !== true)
                throw Error('必须独立确认可信 MCP')
              await this.checkPlugin(pending, existing)
            }
            existing.enabled = input.action === 'enable'
          }
        }
      } else if (input.action === 'uninstall') {
        if (!target.some((v) => v.name === input.name && v.digest === input.digest))
          throw Error('只可卸载已确认的受管条目')
        if (input.kind === 'mcp') pending.mcp = pending.mcp.filter((v) => v.name !== input.name)
        else pending.skills = pending.skills.filter((v) => v.name !== input.name)
      } else if (
        input.kind === 'mcp' &&
        (input.action === 'enable' || input.action === 'disable')
      ) {
        const existing = pending.mcp.find((m) => m.name === input.name && m.digest === input.digest)
        if (!existing) throw Error('MCP 版本已变化')
        if (input.action === 'enable' && (await externalMcpNames(this.env)).includes(input.name))
          throw Error('MCP 名称冲突')
        existing.enabled = input.action === 'enable'
      } else if (input.kind === 'mcp' && 'token' in input) {
        const preview = this.mcpPreviews.get(input.token)
        if (
          !preview ||
          preview.expires < Date.now() ||
          preview.revision !== input.revision ||
          preview.definition.name !== input.name ||
          preview.digest !== input.digest ||
          pending.mcp.some((m) => m.name === input.name) ||
          (await externalMcpNames(this.env)).includes(input.name) ||
          pending.mcp.length +
            (pending.plugins ?? []).flatMap((p) => p.mcp).length +
            (await externalMcpNames(this.env)).length >=
            8
        )
          throw Error('Registry MCP 预览已失效')
        pending.mcp.push({
          name: input.name,
          digest: input.digest,
          registry: { definition: preview.definition, source: preview.source },
        })
        this.mcpPreviews.delete(input.token)
      } else if (
        input.kind === 'skill' &&
        (input.action === 'enable' || input.action === 'disable')
      ) {
        const existing = pending.skills.find(
          (s) => s.name === input.name && s.digest === input.digest
        )
        if (!existing) throw Error('技能版本已变化')
        if (input.action === 'enable' && (await externalSkillNames(this.env)).includes(input.name))
          throw Error('技能名称冲突')
        existing.enabled = input.action === 'enable'
      } else if (input.kind === 'skill' && 'token' in input) {
        const preview = this.previews.get(input.token)
        if (
          !preview ||
          preview.expires < Date.now() ||
          preview.revision !== input.revision ||
          preview.pkg.name !== input.name ||
          preview.pkg.digest !== input.digest ||
          (await externalSkillNames(this.env)).includes(input.name)
        )
          throw Error('技能包预览已失效')
        const existing = pending.skills.find((s) => s.name === input.name)
        if (input.action === 'update') {
          if (
            !existing ||
            input.previousDigest !== existing.digest ||
            preview.previousDigest !== existing.digest
          )
            throw Error('更新版本已变化')
          pending.skills = pending.skills.filter((s) => s.name !== input.name)
        } else if (existing) throw Error('拒绝覆盖现有安装')
        pending.skills.push({ ...preview.pkg, enabled: existing?.enabled })
        this.previews.delete(input.token)
      } else {
        if (target.some((v) => v.name === input.name)) throw Error('拒绝覆盖现有安装')
        if (input.kind === 'mcp') {
          const manifest = await loadManifest(this.env),
            external = await externalMcpNames(this.env)
          const def = manifest.find((v) => v.name === input.name)
          if (
            !def ||
            mcpDigest(def) !== input.digest ||
            external.includes(input.name) ||
            pending.mcp.length +
              (pending.plugins ?? []).flatMap((p) => p.mcp).length +
              external.length >=
              8
          )
            throw Error('MCP 可信来源、名称或容量校验失败')
          pending.mcp.push({ name: input.name, digest: input.digest })
        } else {
          if (!('content' in input)) throw Error('缺少技能正文')
          const preview = this.previewSkill(input.content)
          if (
            preview.name !== input.name ||
            preview.digest !== input.digest ||
            (await externalSkillNames(this.env)).includes(input.name)
          )
            throw Error('技能内容指纹或名称冲突')
          pending.skills.push({ name: input.name, digest: input.digest, content: input.content })
        }
      }
      validateCatalog(pending)
      if (Buffer.byteLength(JSON.stringify(pending, null, 2) + '\n') > maxBytes)
        throw Error('受管清单过大')
      await ManagedInstallations.assertRoot(this.root)
      writeCatalog(join(this.root, 'managed-tools.json'), pending)
    } finally {
      await handle.close()
      await unlink(lock)
    }
    return this.state()
  }
}
