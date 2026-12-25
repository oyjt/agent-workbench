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
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import type { Environment } from '@agent-workbench/core/agent/chat'
import { contextBudget } from '@agent-workbench/core/agent/context'
import { loadSearchSettings } from '@agent-workbench/core/config/search'
import { nativeSearchTool } from '@agent-workbench/core/providers/index'
import { permission } from '@agent-workbench/core/policy/index'
import type { ToolInfo } from '@agent-workbench/protocol/search'
import { sessionScope } from '@agent-workbench/core/storage/scope'

export type ExecutionConfig = {
  profile: ModelProfile
  workspace: WorkspaceProfile
  env: NodeJS.ProcessEnv
  scope: string
  budget: number
  toolTypes: Record<string, string | undefined>
  tools: ToolInfo[]
}
type Models = ReturnType<typeof loadProfiles>
type Workspaces = ReturnType<typeof loadWorkspaces>
const key = (profile: string, workspace: string) => profile + ':' + workspace

/** 在服务端建立可信执行配置组合；会话只引用已验证的 ID，不接受客户端路径/命令。 */
export class ExecutionCatalog {
  private readonly entries = new Map<string, ExecutionConfig>()
  private readonly prototypes = new Map<string, Environment>()
  readonly search: ReturnType<typeof loadSearchSettings>
  readonly defaultProfile: string
  readonly defaultWorkspace: string
  readonly models: Models
  readonly workspaces: Workspaces
  private constructor(models: Models, workspaces: Workspaces, env: NodeJS.ProcessEnv) {
    this.search = loadSearchSettings(env)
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
    workspaces = loadWorkspaces(env)
  ) {
    const catalog = new ExecutionCatalog(models, workspaces, env)
    try {
      // 没有模型时仍允许打开本地设置页；不启动 MCP 或模型执行环境。
      if (!catalog.defaultProfile) return catalog
      const defaultModel = models.profiles.find((p) => p.id === catalog.defaultProfile)!
      for (const workspace of workspaces.workspaces) {
        const base = workspaceEnvironment(env, workspace)
        const initial = await openEnvironment(profileEnvironment(base, defaultModel))
        catalog.prototypes.set(key(defaultModel.id, workspace.id), initial)
        const toolTypes = Object.fromEntries(
          Object.entries(initial.tools).map(([name, definition]) => [name, definition.type])
        )
        for (const profile of models.profiles.filter((p) => p.available)) {
          const runtime = profileEnvironment(base, profile)
          const availableTools = { ...initial.tools }
          if (
            catalog.search.provider === 'native' &&
            initial.harness?.preset.tools !== 'no-external'
          ) {
            const native = nativeSearchTool(profile.config)
            if (native) availableTools.web_search = native
          }
          const tools = Object.entries(availableTools).map(([name, def]) => ({
            name,
            description:
              typeof def.description === 'string'
                ? def.description
                : name === 'web_search'
                  ? '模型供应商原生网页搜索'
                  : '动态工具说明',
            permission: permission(name, availableTools, initial.policy),
            deferred:
              runtime.AGENT_DEFER_TOOLS !== 'off' &&
              (!!def.deferLoading ||
                (name.startsWith('mcp_') &&
                  Object.keys(availableTools).filter(
                    (n) =>
                      n.startsWith('mcp_') &&
                      permission(n, availableTools, initial.policy) !== 'deny'
                  ).length >= Number(runtime.AGENT_DEFER_THRESHOLD || 8))),
          }))
          const scope = await sessionScope(
            profile.config,
            initial.tools,
            runtime,
            initial.harness?.scope
          )
          catalog.entries.set(key(profile.id, workspace.id), {
            profile,
            workspace,
            env: runtime,
            scope,
            budget: contextBudget(runtime.AGENT_CONTEXT_CHARS),
            toolTypes,
            tools,
          })
        }
      }
      return catalog
    } catch (error) {
      await catalog.close()
      throw error
    }
  }
  select(profile = this.defaultProfile, workspace = this.defaultWorkspace) {
    return this.entries.get(key(profile, workspace))
  }
  take(config: ExecutionConfig) {
    const id = key(config.profile.id, config.workspace.id),
      environment = this.prototypes.get(id)
    this.prototypes.delete(id)
    return environment
  }
  public() {
    return {
      search: this.search,
      defaultProfile: this.defaultProfile,
      defaultWorkspace: this.defaultWorkspace,
      profiles: this.models.profiles.map(publicProfile),
      workspaces: this.workspaces.workspaces.map(publicWorkspace),
    }
  }
  settings() {
    return {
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
