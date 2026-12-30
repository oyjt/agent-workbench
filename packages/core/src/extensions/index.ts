import { realpath, readFile, stat } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import type { Tool, ToolSet } from 'ai'
import { createHash } from 'node:crypto'
import { abortable } from '../agent/abortable.ts'
import type { ContextSection, PromptSection } from '../agent/prompt.ts'
import { parseCustomTheme, type Theme } from '@agent-workbench/protocol/theme'
const identifier = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)
const reserved = new Set([
  'ask_user',
  'current_time',
  'load_skill',
  'read_context',
  'search_tools',
  'update_plan',
  'list_files',
  'read_file',
  'search_files',
  'glob_files',
  'web_search',
  'web_fetch',
  'search_memory',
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
  'delegate',
  'start_job',
  'job_status',
  'cancel_job',
  'artifact_list',
  'artifact_read',
  'artifact_create',
  'artifact_generate_document',
  'artifact_update',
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
])
export type Lifecycle = 'run:start' | 'run:step' | 'run:end' | 'close'
export type ExtensionEvent = {
  session?: string
  run?: string
  status?: string
  attempt?: number
  signal?: AbortSignal
}
export type Hook = (event: ExtensionEvent) => void | Promise<void>
export type Command = (args: string, ctx: { session: string }) => string | Promise<string>
export type ContextContribution = (ctx: { session: string }) => string | Promise<string>
export interface ExtensionAPI {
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
  private readonly ids = new Set<string>()
  private sealed = false
  /** 仅向显式受信任的扩展提供注册能力，不提供扩大模型权限的 API。 */
  async add(extension: WorkbenchExtension, fingerprint: string) {
    if (this.sealed) throw Error('扩展注册已关闭')
    const id = identifier.parse(extension.id)
    if (this.ids.has(id)) throw Error('扩展 ID 冲突：' + id)
    this.ids.add(id)
    const once = (name: string, exists: boolean) => {
      identifier.parse(name)
      if (reserved.has(name) || name.startsWith('mcp_') || exists)
        throw Error('扩展名称冲突：' + name)
      if (this.sealed) throw Error('扩展注册已关闭')
    }
    const active = () => {
      if (this.sealed) throw Error('扩展注册已关闭')
    }
    const sectionId = (name: string) => id + '-' + identifier.parse(name)
    await extension.setup({
      registerTool: (name, definition) => {
        once(name, Object.hasOwn(this.tools, name))
        if (!definition.execute || definition.type === 'provider')
          throw Error('扩展必须注册本地执行器工具')
        this.tools[name] = definition
      },
      registerCommand: (name, handler) => {
        once(name, this.commands.has(name))
        this.commands.set(name, handler)
      },
      on: (event, handler) => {
        active()
        const list = this.hooks.get(event) ?? []
        list.push(handler)
        this.hooks.set(event, list)
      },
      addPromptSection: (section) => {
        active()
        const key = sectionId(section.id)
        if (this.prompts.some((s) => s.id === key)) throw Error('提示词重复')
        this.prompts.push({
          id: key,
          order: z.number().finite().parse(section.order),
          text: z.string().trim().min(1).max(16_000).parse(section.text),
        })
      },
      addContext: (name, handler) => {
        active()
        const key = sectionId(name)
        if (this.contexts.has(key)) throw Error('上下文段重复')
        this.contexts.set(key, handler)
      },
      registerSkillDirectory: (directory) => {
        active()
        this.skillDirectories.push(z.string().min(1).max(1024).parse(directory))
      },
      registerTheme: (value) => {
        active()
        const theme = parseCustomTheme(value)
        if (this.themes.some((t) => t.id === theme.id)) throw Error('主题 ID 冲突')
        this.themes.push(theme)
      },
      registerUI: (name, text) => {
        active()
        const key = sectionId(name)
        if (this.ui.some((u) => u.id === key)) throw Error('UI ID 冲突')
        this.ui.push({ id: key, text: z.string().max(400).parse(text) })
      },
    })
    this.fingerprints.push(id + ':' + fingerprint)
  }
  seal() {
    this.sealed = true
    Object.freeze(this.tools)
    return this
  }
  async collectContext(session: string): Promise<ContextSection[]> {
    const result: ContextSection[] = []
    for (const [id, fn] of this.contexts)
      result.push({
        id,
        text: z
          .string()
          .max(8000)
          .parse(await fn({ session })),
      })
    return result
  }
  async emit(event: Lifecycle, data: ExtensionEvent, signal?: AbortSignal) {
    for (const fn of this.hooks.get(event) ?? []) {
      if (signal) await abortable(signal, async () => fn({ ...data, signal }))
      else await fn(data)
    }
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
  env: NodeJS.ProcessEnv = process.env
): Promise<ExtensionRegistry> {
  const registry = new ExtensionRegistry()
  if (!env.AGENT_EXTENSIONS) return registry.seal()
  // 明确的本地信任边界，不扫描项目、不远程安装、不是 sandbox。
  if (env.AGENT_TRUST_LOCAL_EXTENSIONS !== '1')
    throw Error('本地扩展享有宿主进程权限，须显式设置 AGENT_TRUST_LOCAL_EXTENSIONS=1')
  const paths = z.array(z.string().min(1).max(1024)).max(16).parse(JSON.parse(env.AGENT_EXTENSIONS))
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
    const mod = (await import(url.href)) as { default?: unknown }
    await registry.add(moduleSchema.parse(mod.default), hash)
  }
  return registry.seal()
}
