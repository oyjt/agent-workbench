import { z } from 'zod'
import { resolve, dirname } from 'node:path'
import { catalogPath, readCatalog, writeCatalog } from './catalog-file.ts'
import { workspaceConfig } from '../workspace/index.ts'

const idSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)
const commandsSchema = z.record(
  z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  z.array(z.string().min(1).max(512)).min(1).max(32)
)
const schema = z
  .object({
    default: idSchema,
    workspaces: z
      .array(
        z
          .object({
            id: idSchema,
            label: z.string().trim().min(1).max(100),
            root: z.string().trim().min(1).max(1024).optional(),
            mode: z.enum(['off', 'read-only', 'edit']),
            isolation: z.enum(['trusted', 'bubblewrap']).optional(),
            trustCommands: z.boolean().optional(),
            commands: commandsSchema.optional(),
          })
          .strict()
      )
      .min(1)
      .max(8),
  })
  .strict()
export type WorkspaceProfile = z.infer<typeof schema>['workspaces'][number]
export function workspaceEnvironment(
  env: NodeJS.ProcessEnv,
  workspace: WorkspaceProfile
): NodeJS.ProcessEnv {
  return {
    ...env,
    AGENT_WORKSPACE_SCOPE: workspace.id,
    AGENT_WORKSPACE: workspace.root,
    AGENT_WORKSPACE_MODE: workspace.mode,
    AGENT_COMMAND_ISOLATION: workspace.isolation || 'bubblewrap',
    AGENT_TRUST_WORKSPACE_COMMANDS: workspace.trustCommands ? '1' : undefined,
    AGENT_WORKSPACE_COMMANDS:
      workspace.commands && Object.keys(workspace.commands).length
        ? JSON.stringify(workspace.commands)
        : undefined,
  }
}
export function parseWorkspaces(input: unknown, env: NodeJS.ProcessEnv) {
  const value = schema.parse(input),
    ids = new Set<string>()
  const workspaces = value.workspaces.map((workspace) => {
    if (ids.has(workspace.id)) throw Error('工作区 ID 重复')
    ids.add(workspace.id)
    const root = workspace.root
      ? resolve(dirname(catalogPath(env, 'AGENT_WORKSPACES_FILE')), workspace.root)
      : undefined
    if (workspace.mode === 'off' && root) throw Error('普通聊天工作区不应指定路径')
    const entry = { ...workspace, root }
    workspaceConfig(workspaceEnvironment(env, entry))
    return entry
  })
  if (!ids.has(value.default)) throw Error('默认工作区不存在')
  return { defaultId: value.default, workspaces }
}
export function loadWorkspaces(env: NodeJS.ProcessEnv = process.env) {
  const data = readCatalog(catalogPath(env, 'AGENT_WORKSPACES_FILE'), !!env.AGENT_WORKSPACES_FILE)
  if (data !== undefined) return parseWorkspaces(data, env)
  const config = workspaceConfig(env)
  const entry: WorkspaceProfile = {
    id: 'default',
    label: env.AGENT_WORKSPACE ? '当前项目' : '普通聊天',
    root: env.AGENT_WORKSPACE ? resolve(env.AGENT_WORKSPACE) : undefined,
    mode: config.mode,
    isolation: config.isolation,
    trustCommands: env.AGENT_TRUST_WORKSPACE_COMMANDS === '1',
    commands: config.commands,
  }
  return { defaultId: entry.id, workspaces: [entry] }
}
export function resolveWorkspace(env: NodeJS.ProcessEnv, id?: string) {
  const catalog = loadWorkspaces(env)
  const workspace = catalog.workspaces.find(
    (item) => item.id === (id || env.AGENT_WORKSPACE_ID || catalog.defaultId)
  )
  if (!workspace) throw Error('工作区配置不存在')
  return workspace
}
export function workspaceSettings(catalog: ReturnType<typeof loadWorkspaces>) {
  return { default: catalog.defaultId, workspaces: catalog.workspaces }
}
export function saveWorkspaceSettings(env: NodeJS.ProcessEnv, value: unknown) {
  const parsed = parseWorkspaces(value, env)
  writeCatalog(catalogPath(env, 'AGENT_WORKSPACES_FILE'), workspaceSettings(parsed))
}
export function publicWorkspace(w: WorkspaceProfile) {
  return {
    id: w.id,
    label: w.label,
    root: w.root ?? null,
    mode: w.mode,
    isolation: w.isolation ?? 'bubblewrap',
  }
}
