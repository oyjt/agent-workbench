import { realpath, readFile, stat } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import type { Tool, ToolSet } from 'ai'
import { createHash } from 'node:crypto'
import { abortable } from '../agent/abortable.ts'
import type { ContextSection, PromptSection } from '../agent/prompt.ts'
import { parseCustomTheme, type Theme } from '@agent-workbench/protocol/theme'
import { pluginCommandId, type DeclarativePlugin } from './declarative.ts'
import type { SkillInfo, SkillCommand } from '@agent-workbench/protocol/search'
import { addTools, runToolDescriptions } from '../tools/catalog.ts'

const identifier = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)
const reserved = new Set([
  ...Object.keys(runToolDescriptions),
  'current_time',
  'load_skill',
  'read_skill_resource',
  'search_tools',
  'list_files',
  'read_file',
  'search_files',
  'glob_files',
  'web_search',
  'web_fetch',
  'git_status',
  'git_diff',
  'git_log',
  'git_branch',
  'git_show',
  'read_project_rules',
  'project_tests',
  'replace_text',
  'create_file',
  'project_command',
  'jobs',
  'plan',
  'runs',
  'exit',
  'new',
  'history',
  'resume',
  'abandon',
  'compact',
  'usage',
  'models',
  'cancel-job',
  'auto-compact',
  'commands',
  'skill',
  'files',
  'tools',
  'memory',
  'settings',
  'restore-context',
])
const lifecycle = z.enum(['run:start', 'run:step', 'run:end', 'close'])
export type Lifecycle = z.infer<typeof lifecycle>
export type ExtensionEvent = {
  session?: string
  run?: string
  status?: string
  attempt?: number
  signal?: AbortSignal
}
export type Hook = (event: ExtensionEvent) => void | Promise<void>
export type Command = (
  args: string,
  ctx: { session: string; signal?: AbortSignal }
) => string | Promise<string>
export type ContextContribution = (ctx: {
  session: string
  signal?: AbortSignal
}) => string | Promise<string>
export interface ExtensionAPI {
  readonly signal: AbortSignal
  registerTool(name: string, definition: Tool): void
  registerCommand(name: string, handler: Command): void
  on(event: Lifecycle, handler: Hook): void
  addPromptSection(section: PromptSection): void
  addContext(id: string, contribute: ContextContribution): void
  registerSkillDirectory(directory: string): void
  registerTheme(theme: unknown): void
  registerUI(id: string, text: string): void
}
export type WorkbenchExtension = { id: string; setup(api: ExtensionAPI): void | Promise<void> }
export function defineExtension(extension: WorkbenchExtension) {
  return extension
}

const setupMs = 5000,
  callbackMs = 5000,
  cleanupMs = 1000
/** ref'ed timer 即使单次 CLI 只有挂起 Promise 也会到达期限；无法强杀宿主 JS。 */
async function bounded<T>(
  ms: number,
  work: (signal: AbortSignal) => T | Promise<T>,
  outer?: AbortSignal
): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(new DOMException('本地扩展等待超时', 'TimeoutError')),
    ms
  )
  try {
    const signal = outer ? AbortSignal.any([outer, controller.signal]) : controller.signal
    return await abortable(signal, async () => work(signal))
  } finally {
    clearTimeout(timer)
  }
}
function callback<T>(fn: T) {
  if (typeof fn !== 'function') throw Error('扩展回调无效')
  return fn
}

/** 每个 cleanup 同时起跑，共享有界等待；一项失败不能跳过别的持有者。
 * 仅提供给可信本地模块；不承诺强行终止不合作的 JS 或撤销既有宿主副作用。
 */
async function cleanup(hooks: readonly Hook[]) {
  const result = await Promise.allSettled(
    hooks.map((fn) => bounded(cleanupMs, (signal) => fn({ signal })))
  )
  if (result.some((item) => item.status === 'rejected'))
    console.warn('本地扩展关闭失败或超时，宿主资源释放未确认')
}

export class ExtensionRegistry {
  readonly tools: ToolSet = Object.create(null)
  readonly commands = new Map<string, Command>()
  readonly prompts: PromptSection[] = []
  readonly themes: Theme[] = []
  readonly skillDirectories: string[] = []
  readonly ui: { id: string; text: string }[] = []
  readonly fingerprints: string[] = []
  private readonly contexts = new Map<string, ContextContribution>()
  private readonly hooks = new Map<Lifecycle, Hook[]>()
  private readonly toolOwners = new Map<string, string>()
  private readonly ids = new Set<string>()
  private readonly declared: DeclarativePlugin[] = []
  private sealed = false
  private adding?: Promise<void>
  private closing?: Promise<void>

  /** 局部收集；只有 setup 正常完成且全量校验通过后才暴露任何注册。 */
  async add(extension: WorkbenchExtension, fingerprint: string) {
    if (this.sealed || this.closing) throw Error('扩展注册已关闭')
    if (this.adding) throw Error('扩展正在注册')
    const work = Promise.resolve().then(() => this.stage(extension, fingerprint))
    this.adding = work
    try {
      await work
    } finally {
      this.adding = undefined
    }
  }
  private async stage(extension: WorkbenchExtension, fingerprint: string) {
    const id = identifier.parse(extension.id)
    if (this.ids.has(id)) throw Error('扩展 ID 冲突：' + id)
    const stagedTools: ToolSet = Object.create(null)
    const commands = new Map<string, Command>(),
      contexts = new Map<string, ContextContribution>()
    const hooks = new Map<Lifecycle, Hook[]>()
    const prompts: PromptSection[] = [],
      themes: Theme[] = [],
      skillDirectories: string[] = []
    const ui: { id: string; text: string }[] = []
    let accepting = true
    let invalid: unknown
    const active = () => {
      if (!accepting || this.sealed || this.closing) throw Error('扩展注册窗口已关闭')
    }
    const check = (fn: () => void) => {
      active()
      try {
        fn()
      } catch (error) {
        // 即使 setup 自行捕获校验异常，也不提交半有效注册。
        invalid ??= error
        throw error
      }
    }
    const once = (name: string, exists: boolean) => {
      identifier.parse(name)
      if (reserved.has(name) || name.startsWith('mcp_') || exists)
        throw Error('扩展名称冲突：' + name)
    }
    const sectionId = (name: string) => id + '-' + identifier.parse(name)
    try {
      await bounded(setupMs, (signal) =>
        extension.setup({
          signal,
          registerTool: (name, definition) =>
            check(() => {
              once(
                name,
                Object.hasOwn(this.tools, name) ||
                  Object.hasOwn(stagedTools, name) ||
                  this.commands.has(name) ||
                  commands.has(name)
              )
              if (typeof definition.execute !== 'function' || definition.type === 'provider')
                throw Error('扩展必须注册本地执行器工具')
              stagedTools[name] = { ...definition }
            }),
          registerCommand: (name, handler) =>
            check(() => {
              once(
                name,
                this.commands.has(name) ||
                  commands.has(name) ||
                  Object.hasOwn(this.tools, name) ||
                  Object.hasOwn(stagedTools, name)
              )
              commands.set(name, callback(handler))
            }),
          on: (event, handler) =>
            check(() => {
              lifecycle.parse(event)
              const list = hooks.get(event) ?? []
              list.push(callback(handler))
              hooks.set(event, list)
            }),
          addPromptSection: (section) =>
            check(() => {
              const key = sectionId(section.id)
              if (
                key.startsWith('preset-') ||
                this.prompts.some((s) => s.id === key) ||
                prompts.some((s) => s.id === key)
              )
                throw Error('提示词重复或使用保留段名')
              prompts.push({
                id: key,
                order: z.number().finite().parse(section.order),
                text: z.string().trim().min(1).max(16_000).parse(section.text),
              })
            }),
          addContext: (name, handler) =>
            check(() => {
              const key = sectionId(name)
              if (
                ['global-project-rules', 'workspace-project-rules'].includes(key) ||
                this.contexts.has(key) ||
                contexts.has(key)
              )
                throw Error('上下文段重复或使用保留段名')
              contexts.set(key, callback(handler))
            }),
          registerSkillDirectory: (directory) =>
            check(() => {
              skillDirectories.push(z.string().min(1).max(1024).parse(directory))
            }),
          registerTheme: (value) =>
            check(() => {
              const theme = parseCustomTheme(value)
              if (
                this.themes.some((t) => t.id === theme.id) ||
                themes.some((t) => t.id === theme.id)
              )
                throw Error('主题 ID 冲突')
              themes.push(theme)
            }),
          registerUI: (name, text) =>
            check(() => {
              const key = sectionId(name)
              if (this.ui.some((u) => u.id === key) || ui.some((u) => u.id === key))
                throw Error('UI ID 冲突')
              ui.push({ id: key, text: z.string().max(400).parse(text) })
            }),
        })
      )
      active()
      if (invalid) throw invalid
      // 同步提交：add 期间禁止另一个 add，实际工具一次合并检查，无注册中间状态。
      addTools(this.tools, stagedTools)
      for (const name of Object.keys(stagedTools)) this.toolOwners.set(name, id)
      for (const [name, fn] of commands)
        this.commands.set(name, async (args, ctx) => {
          if (this.closing) throw Error('扩展已关闭')
          try {
            return z
              .string()
              .max(32_000)
              .parse(
                await bounded(
                  callbackMs,
                  (signal) => fn(args, { session: ctx.session, signal }),
                  ctx.signal
                )
              )
          } catch {
            throw Error('本地扩展命令失败或超时：' + id)
          }
        })
      for (const [key, fn] of contexts) this.contexts.set(key, fn)
      for (const [event, list] of hooks)
        this.hooks.set(event, [...(this.hooks.get(event) ?? []), ...list])
      this.prompts.push(...prompts)
      this.themes.push(...themes)
      this.skillDirectories.push(...skillDirectories)
      this.ui.push(...ui)
      this.ids.add(id)
      this.fingerprints.push(id + ':' + fingerprint)
    } catch (error) {
      accepting = false
      await cleanup(hooks.get('close') ?? [])
      throw error
    } finally {
      accepting = false
    }
  }
  /** 数据声明只公开已冻结的贡献，不运行插件模块或回调。 */
  declare(plugin: DeclarativePlugin) {
    const id = plugin.manifest.id
    if (this.sealed || this.ids.has(id)) throw Error('扩展 ID 冲突：' + id)
    const commands = plugin.manifest.commands.map((c) => pluginCommandId(id, c.name))
    if (
      commands.some(
        (name) =>
          reserved.has(name) ||
          this.commands.has(name) ||
          Object.hasOwn(this.tools, name) ||
          this.declared.some((p) =>
            p.manifest.commands.some((c) => pluginCommandId(p.manifest.id, c.name) === name)
          )
      )
    )
      throw Error('插件命令名称冲突')
    this.ids.add(id)
    this.declared.push(plugin)
    this.fingerprints.push(id + ':' + plugin.digest)
  }
  skillCommands(skills: readonly SkillInfo[]): SkillCommand[] {
    const allowed = skills.filter((s) => s.valid && s.manualAllowed && s.digest)
    const commands: SkillCommand[] = allowed.map((s) => ({
      id: 'skill-' + s.name,
      description: s.description ?? s.name,
      skill: { name: s.name, digest: s.digest! },
    }))
    for (const p of this.declared)
      for (const c of p.manifest.commands) {
        const found = allowed.find((s) => s.name === c.skill && s.plugin === p.manifest.id)
        if (found)
          commands.push({
            id: pluginCommandId(p.manifest.id, c.name),
            description: c.description,
            skill: { name: found.name, digest: found.digest! },
            plugin: p.manifest.id,
          })
      }
    const names = new Set<string>()
    for (const command of commands) {
      if (
        reserved.has(command.id) ||
        this.commands.has(command.id) ||
        Object.hasOwn(this.tools, command.id) ||
        names.has(command.id)
      )
        throw Error('技能或插件命令名称冲突：' + command.id)
      names.add(command.id)
    }
    return commands
  }
  auditPlugins() {
    return this.declared
      .filter((p) => p.manifest.hooks.length)
      .map((p) => ({ id: p.manifest.id, digest: p.digest }))
  }
  seal() {
    if (this.adding || this.closing) throw Error('扩展正在注册或关闭')
    this.sealed = true
    Object.freeze(this.tools)
    Object.freeze(this.prompts)
    Object.freeze(this.themes)
    Object.freeze(this.skillDirectories)
    Object.freeze(this.ui)
    Object.freeze(this.fingerprints)
    return this
  }
  toolOwner(name: string) {
    const owner = this.toolOwners.get(name)
    if (!owner) throw Error('扩展工具来源不明')
    return owner
  }
  async collectContext(session: string, outer?: AbortSignal): Promise<ContextSection[]> {
    if (this.closing) throw Error('扩展已关闭')
    const result: ContextSection[] = []
    try {
      // 整个上下文收集共享同一截止时间，失败不提交部分上下文。
      return await bounded(
        callbackMs,
        async (signal) => {
          for (const [id, fn] of this.contexts) {
            const text = await abortable(signal, async () => fn({ session, signal }))
            result.push({ id, text: z.string().max(8000).parse(text) })
          }
          return result
        },
        outer
      )
    } catch {
      throw Error('本地扩展上下文收集失败或超时')
    }
  }
  async emit(event: Lifecycle, data: ExtensionEvent, signal?: AbortSignal) {
    if (event === 'close') return this.close()
    if (this.closing) throw Error('扩展已关闭')
    const run = async (active: AbortSignal) => {
      for (const fn of this.hooks.get(event) ?? [])
        await abortable(active, async () => fn({ ...data, signal: active }))
    }
    if (signal) await run(signal)
    else await bounded(callbackMs, run)
  }
  close() {
    return (this.closing ??= (async () => {
      this.sealed = true
      await this.adding?.catch(() => {})
      await cleanup(this.hooks.get('close') ?? [])
    })())
  }
  info() {
    return {
      ids: [...this.ids],
      commands: [...this.commands.keys()],
      themes: this.themes,
      ui: this.ui,
    }
  }
}
const moduleSchema = z.object({
  id: identifier,
  setup: z.custom<WorkbenchExtension['setup']>((v) => typeof v === 'function'),
})
export async function loadExtensions(
  env: NodeJS.ProcessEnv = process.env,
  declarative: readonly DeclarativePlugin[] = []
): Promise<ExtensionRegistry> {
  const registry = new ExtensionRegistry()
  if (!env.AGENT_EXTENSIONS) {
    for (const plugin of declarative) registry.declare(plugin)
    return registry.seal()
  }
  // 明确的本地信任边界，不扫描项目、不远程安装、不是 sandbox。
  if (env.AGENT_TRUST_LOCAL_EXTENSIONS !== '1')
    throw Error('本地扩展享有宿主进程权限，须显式设置 AGENT_TRUST_LOCAL_EXTENSIONS=1')
  const paths = z.array(z.string().min(1).max(1024)).max(16).parse(JSON.parse(env.AGENT_EXTENSIONS))
  try {
    for (const file of paths) {
      if (/^[a-z]+:\/\//i.test(file)) throw Error('只允许本地扩展路径')
      const path = await realpath(file),
        info = await stat(path)
      if (!info.isFile() || info.size > 1_000_000 || !/[.](mjs|js|ts)$/.test(path))
        throw Error('扩展文件无效')
      const hash = createHash('sha256')
        .update(await readFile(path))
        .digest('hex')
      const url = pathToFileURL(path)
      url.searchParams.set('sha', hash)
      const mod = await bounded(
        setupMs,
        async () => (await import(url.href)) as { default?: unknown }
      )
      await registry.add(
        moduleSchema.parse(mod.default),
        createHash('sha256')
          .update(JSON.stringify([path, hash]))
          .digest('hex')
      )
      if (
        createHash('sha256')
          .update(await readFile(path))
          .digest('hex') !== hash
      )
        throw Error('扩展入口在加载时已变化')
    }
    for (const plugin of declarative) registry.declare(plugin)
    return registry.seal()
  } catch (error) {
    await registry.close()
    throw error
  }
}
