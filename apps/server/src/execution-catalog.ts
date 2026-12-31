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
  nativeSearchTool,
  dashScopeNativeSearch,
  supportsNativeSearch,
} from '@agent-workbench/core/providers/index'
import { permission, registeredPermission } from '@agent-workbench/core/policy/index'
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
    mcpStartup = new McpStartup(env.AGENT_MCP_CONFIG)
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
            open: (managed) => mcpStartup.catalog(managed),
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
            if (
              catalog.search.provider === 'native' &&
              initial.harness?.preset.tools !== 'no-external' &&
              allowsTool(runtime, 'web_search')
            ) {
              const native = nativeSearchTool(profile.config)
              if (native) availableTools.web_search = native
            }
            const discovered = discoveryTools(
              availableTools,
              initial.policy,
              allowsTool(runtime, 'search_tools')
                ? runtime
                : { ...runtime, AGENT_DEFER_TOOLS: 'off' }
            )
            const tools: ToolInfo[] = Object.entries(discovered.tools).map(([name, def]) => {
              const decision = permission(name, discovered.tools, initial.policy)
              const providerSearch =
                name === 'web_search' && def.type === 'provider' && def.isProviderExecuted
              return {
                name,
                description:
                  typeof def.description === 'string'
                    ? def.description
                    : providerSearch
                      ? '模型供应商原生搜索（仅策略允许时注册）'
                      : '动态工具说明',
                permission: providerSearch && decision !== 'allow' ? 'deny' : decision,
                deferred: !!def.deferLoading,
              }
            })
            // 百炼兼容接口使用请求参数，不注册伪造的本地工具；目录只显示实际原生能力。
            if (
              catalog.search.provider === 'native' &&
              initial.harness?.preset.tools !== 'no-external' &&
              allowsTool(runtime, 'web_search') &&
              dashScopeNativeSearch(profile.config)
            ) {
              const decision = registeredPermission('web_search', initial.policy, undefined, true)
              tools.push({
                name: 'web_search',
                description: '百炼模型原生搜索（请求参数，仅策略允许时启用）',
                permission: decision === 'allow' ? 'allow' : 'deny',
                deferred: false,
              })
            }
            // 以下工具由 streamChat 在实际运行中绑定会话与 Run，并非启动时的静态工具。
            const runtimeTools: Record<string, string> = {
              ask_user: '暂停并等待用户回答',
              update_plan: '更新当前 Run 任务计划',
              read_context: '读取本会话归档内容',
              search_memory: '查询同配置的用户显式记忆',
              artifact_list: '列出当前会话产物',
              artifact_read: '读取产物',
              artifact_create: '经审批创建文本产物',
              artifact_generate_document: '经审批生成并验证 PDF/DOCX/XLSX 文件',
              artifact_update: '经审批更新产物版本',
            }
            if (
              initial.jobs &&
              permission('project_command', initial.tools, initial.policy) !== 'deny'
            )
              Object.assign(runtimeTools, {
                start_job: '启动已配置后台命令',
                job_status: '读取后台任务状态',
                cancel_job: '取消后台任务',
              })
            if (
              initial.harness &&
              runtime.AGENT_SUBAGENTS !== 'off' &&
              initial.harness.preset.id !== 'planning'
            )
              runtimeTools.delegate = '经审批委派独立只读子任务'
            for (const [name, description] of Object.entries(runtimeTools))
              if (allowsTool(runtime, name))
                tools.push({
                  name,
                  description,
                  permission: registeredPermission(name, initial.policy),
                  deferred: false,
                })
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
