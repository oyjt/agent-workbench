import {
  loadProfiles,
  profileEnvironment,
  publicProfile,
  modelSettings,
  type ModelProfile,
} from '@agent-workbench/core/config/index'
import {
  loadWorkspaces,
  workspaceEnvironment,
  publicWorkspace,
  workspaceSettings,
  type WorkspaceProfile,
} from '@agent-workbench/core/config/workspaces'
import {
  resolvePreset,
  loadPresetSettings,
  presetOptions,
  allowsTool,
  type PresetId,
} from '@agent-workbench/core/presets/index'
import type { ManagedRuntime } from '@agent-workbench/core/config/managed-tools'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { McpStartup } from '@agent-workbench/core/mcp/index'
import type { Environment } from '@agent-workbench/core/agent/chat'
import { contextBudget } from '@agent-workbench/core/agent/context'
import { loadSearchSettings } from '@agent-workbench/core/config/search'
import {
  nativeSearchRegistration,
  supportsNativeSearch,
} from '@agent-workbench/core/providers/index'
import { permission } from '@agent-workbench/core/policy/index'
import {
  addTools,
  runToolNames,
  runToolInfo,
  toolInfo,
  toolSchemaSummary,
} from '@agent-workbench/core/tools/catalog'
import { discoveryTools } from '@agent-workbench/core/agent/deferred'
import type { ToolInfo } from '@agent-workbench/protocol/search'
import {
  sessionScope,
  modelBinding,
  modelSelectionKey,
  type ModelBinding,
} from '@agent-workbench/core/storage/scope'

type ExecutionConfig = {
  preset: PresetId
  profile: ModelProfile
  workspace: WorkspaceProfile
  env: NodeJS.ProcessEnv
  scope: string
  binding: ModelBinding
  budget: number
  toolTypes: Record<string, string | undefined>
  tools: ToolInfo[]
  management?: NonNullable<Environment['harness']>['management']
  workspaceBrowser?: NonNullable<Environment['harness']>['workspaceBrowser']
  verifyScope?: () => Promise<boolean>
}
type Models = ReturnType<typeof loadProfiles>
type Workspaces = ReturnType<typeof loadWorkspaces>
const key = (profile: string, workspace: string, preset: PresetId) =>
  profile + ':' + workspace + ':' + preset

/** 在服务端建立可信执行配置组合；会话只引用已验证的 ID，不接受客户端路径/命令。 */
export class ExecutionCatalog {
  private readonly entries = new Map<string, ExecutionConfig>()
  private readonly fingerprints = new Map<string, { scope: string; binding: ModelBinding }>()
  private readonly prototypes = new Map<string, Environment>()
  readonly search: ReturnType<typeof loadSearchSettings>
  readonly defaultPreset: PresetId
  readonly presets: ReturnType<typeof loadPresetSettings>
  readonly presetOptions: ReturnType<typeof presetOptions>
  readonly defaultProfile: string
  readonly defaultWorkspace: string
  readonly models: Models
  readonly workspaces: Workspaces
  private constructor(models: Models, workspaces: Workspaces, env: NodeJS.ProcessEnv) {
    this.search = loadSearchSettings(env)
    this.defaultPreset = resolvePreset(env.AGENT_PRESET).id
    this.presets = loadPresetSettings(env)
    this.presetOptions = presetOptions(env, this.presets)
    this.models = models
    this.workspaces = workspaces
    this.defaultProfile =
      models.profiles.find((p) => p.id === (env.AGENT_PROFILE || models.defaultId) && p.available)
        ?.id ??
      models.profiles.find((p) => p.available)?.id ??
      ''
    this.defaultWorkspace = workspaces.workspaces.some((w) => w.id === env.AGENT_WORKSPACE_ID)
      ? env.AGENT_WORKSPACE_ID!
      : workspaces.defaultId
  }
  static async build(
    env: NodeJS.ProcessEnv,
    models = loadProfiles(env),
    workspaces = loadWorkspaces(env),
    active?: ManagedRuntime,
    mcpStartup = new McpStartup(env.AGENT_MCP_CONFIG, env)
  ) {
    const catalog = new ExecutionCatalog(models, workspaces, env)
    try {
      // 没有模型时仍允许打开本地设置页；不启动 MCP 或模型执行环境。
      if (!catalog.defaultProfile) return catalog
      const defaultModel = models.profiles.find((p) => p.id === catalog.defaultProfile)!
      for (const workspace of workspaces.workspaces) {
        for (const { id: preset } of catalog.presetOptions) {
          const base = workspaceEnvironment(
            { ...env, AGENT_PRESET: preset, AGENT_PRESETS_JSON: JSON.stringify(catalog.presets) },
            workspace
          )
          const initial = await openEnvironment(profileEnvironment(base, defaultModel), active, {
            open: (managed) => mcpStartup.catalog(managed, workspace.id),
            metadataOnly: true,
          })
          catalog.prototypes.set(key(defaultModel.id, workspace.id, preset), initial)
          const toolTypes = Object.fromEntries(
            Object.entries(initial.tools).map(([name, definition]) => [name, definition.type])
          )
          for (const profile of models.profiles) {
            const runtime = profileEnvironment(base, profile)
            const scope = await sessionScope(
              profile.config,
              initial.tools,
              runtime,
              initial.harness?.scope
            )
            const binding = await modelBinding(
              profile.config,
              initial.tools,
              runtime,
              initial.harness?.scope
            )
            catalog.fingerprints.set(key(profile.id, workspace.id, preset), { scope, binding })
            if (!profile.available) continue
            const availableTools = { ...initial.tools }
            const nativeEnabled =
              catalog.search.provider === 'native' &&
              initial.harness?.preset.tools !== 'no-external' &&
              allowsTool(runtime, 'web_search')
            const registration = nativeSearchRegistration(
              profile.config,
              initial.policy,
              nativeEnabled
            )
            // Provider ask 不进入真实工具定义；仍可显示被禁止/禁用的诊断行。
            if (registration?.allowed && registration.native)
              addTools(availableTools, { web_search: registration.native })
            const discovered = discoveryTools(
              availableTools,
              initial.policy,
              allowsTool(runtime, 'search_tools')
                ? runtime
                : { ...runtime, AGENT_DEFER_TOOLS: 'off' }
            )
            const tools: ToolInfo[] = await Promise.all(
              Object.entries(discovered.tools).map(async ([name, def]) => {
                const source =
                  name === 'web_search' && registration?.allowed && registration.native
                    ? { sourceKind: 'provider' as const, sourceId: profile.id }
                    : name === 'search_tools'
                      ? { sourceKind: 'runtime' as const, sourceId: 'tool-discovery' }
                      : initial.harness.toolSources[name]
                if (!source) throw Error('工具来源不明：' + name)
                const schema = initial.harness.toolSchemas[name] ?? (await toolSchemaSummary(def))
                return toolInfo(name, def, initial.policy, source, schema)
              })
            )
            if (registration && !tools.some((t) => t.name === 'web_search')) {
              if (registration.native) {
                tools.push(
                  toolInfo(
                    'web_search',
                    registration.native,
                    initial.policy,
                    { sourceKind: 'provider', sourceId: profile.id },
                    await toolSchemaSummary(registration.native),
                    nativeEnabled
                  )
                )
              } else {
                // 参数不是工具定义，不伪造本地 execute 或 schema。
                tools.push({
                  name: 'web_search',
                  description: '百炼模型原生搜索（请求参数，仅策略允许时启用）',
                  sourceKind: 'provider',
                  sourceId: profile.id,
                  availability: nativeEnabled ? 'request-parameter' : 'disabled',
                  enabled: registration.allowed,
                  permission: registration.allowed ? 'allow' : 'deny',
                  deferred: false,
                })
              }
            }
            for (const item of initial.harness.disabledTools) tools.push(item)
            for (const name of runToolNames({
              jobs:
                !!initial.jobs &&
                permission('project_command', initial.tools, initial.policy) !== 'deny',
              delegate:
                runtime.AGENT_SUBAGENTS !== 'off' && initial.harness.preset.id !== 'planning',
            }))
              tools.push(runToolInfo(name, initial.policy, allowsTool(runtime, name)))
            // API 的描述型名字不得重复；目录本身绝不成为新的执行权限来源。
            if (new Set(tools.map((item) => item.name)).size !== tools.length)
              throw Error('工具目录名称冲突')
            tools.sort((a, b) => a.name.localeCompare(b.name))
            catalog.entries.set(key(profile.id, workspace.id, preset), {
              preset,
              profile,
              workspace,
              env: runtime,
              scope,
              binding,
              budget: contextBudget(runtime.AGENT_CONTEXT_CHARS),
              toolTypes,
              tools,
              management: initial.harness?.management,
              workspaceBrowser: initial.harness?.workspaceBrowser,
              verifyScope: async () =>
                (await sessionScope(
                  profile.config,
                  initial.tools,
                  runtime,
                  initial.harness?.scope
                )) === scope,
            })
          }
          // 非默认组合仅用于能力及指纹校验；首次运行再创建实际执行环境。
          if (preset !== catalog.defaultPreset) {
            catalog.prototypes.delete(key(defaultModel.id, workspace.id, preset))
            await initial.close()
          }
        }
      }
      return catalog
    } catch (error) {
      await catalog.close()
      throw error
    }
  }
  /** 全局安装不能覆盖任一个已注册工作区的同名技能。 */
  hasSkill(name: string) {
    return Array.from(this.entries.values()).some((entry) =>
      entry.management?.skills.some((skill) => skill.name === name)
    )
  }
  select(profile?: string, workspace = this.defaultWorkspace, preset = this.defaultPreset) {
    return this.entries.get(
      key(profile ?? this.presets[preset]?.profile ?? this.defaultProfile, workspace, preset)
    )
  }
  fingerprint(profile: string, workspace: string, preset = this.defaultPreset) {
    return this.fingerprints.get(key(profile, workspace, preset))
  }
  take(config: ExecutionConfig) {
    const id = key(config.profile.id, config.workspace.id, config.preset),
      environment = this.prototypes.get(id)
    // MCP 原型仅用于目录和指纹；其短探测连接已关闭，不能成为实际会话环境。
    if (environment?.metadataOnly) return undefined
    this.prototypes.delete(id)
    return environment
  }
  public() {
    return {
      search: this.search,
      defaultProfile: this.presets[this.defaultPreset]?.profile ?? this.defaultProfile,
      defaultPreset: this.defaultPreset,
      presets: this.presetOptions,
      defaultWorkspace: this.defaultWorkspace,
      profiles: this.models.profiles.map((profile) => ({
        ...publicProfile(profile),
        switchKey: modelSelectionKey(profile),
        nativeSearch: supportsNativeSearch(profile.config),
      })),
      workspaces: this.workspaces.workspaces.map(publicWorkspace),
    }
  }
  settings() {
    return {
      presets: this.presets,
      presetOptions: this.presetOptions,
      models: modelSettings(this.models),
      workspaces: workspaceSettings(this.workspaces),
      search: this.search,
    }
  }
  harnessConfig() {
    const first = this.prototypes.values().next().value as Environment | undefined
    return { preset: first?.harness?.preset.id ?? 'general', ...first?.harness?.extensions.info() }
  }
  async close() {
    await Promise.allSettled([...this.prototypes.values()].map((env) => env.close()))
    this.prototypes.clear()
  }
}
