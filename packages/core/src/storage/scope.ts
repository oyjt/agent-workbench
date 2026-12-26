import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { fingerprintTools, type ToolSet } from 'ai'
import type { Config, ModelProfile } from '../config/index.ts'
import { loadSearchSettings } from '../config/search.ts'
import { resolvePreset, presetPolicy, allowsTool } from '../presets/index.ts'
import { readPolicy, registeredPermission } from '../policy/index.ts'
import { supportsNativeSearch } from '../providers/index.ts'

export async function sessionScope(
  config: Config,
  tools: ToolSet,
  env: NodeJS.ProcessEnv = process.env,
  harnessScope?: string
) {
  const mcpHash = env.AGENT_MCP_CONFIG
    ? createHash('sha256')
        .update(await readFile(env.AGENT_MCP_CONFIG))
        .digest('hex')
    : ''
  const fingerprints = await fingerprintTools(tools)
  // 仅持久化配置指纹；模型或 MCP 密钥不进入应用数据库。
  return createHash('sha256')
    .update(
      JSON.stringify([
        config.provider,
        config.model,
        config.baseURL ?? '',
        ...(config.reasoning ? [config.reasoning] : []),
        env.AGENT_PERMISSIONS ?? '',
        env.AGENT_WORKSPACE_SCOPE ?? 'default',
        env.AGENT_WORKSPACE ? resolve(env.AGENT_WORKSPACE) : '',
        env.AGENT_SKILLS_DIR ? resolve(env.AGENT_SKILLS_DIR) : '',
        env.AGENT_MCP_CONFIG ? resolve(env.AGENT_MCP_CONFIG) : '',
        mcpHash,
        Object.entries(fingerprints).sort(),
        ...(env.AGENT_PROFILE_SCOPE ? [env.AGENT_PROFILE_SCOPE] : []),
        ...(env.AGENT_WORKSPACE_MODE && env.AGENT_WORKSPACE_MODE !== 'off'
          ? [
              env.AGENT_WORKSPACE_MODE,
              env.AGENT_TRUST_WORKSPACE_COMMANDS ?? '',
              env.AGENT_COMMAND_ISOLATION ?? 'bubblewrap',
              env.AGENT_WORKSPACE_COMMANDS
                ? createHash('sha256').update(env.AGENT_WORKSPACE_COMMANDS).digest('hex')
                : '',
            ]
          : []),
        ...(harnessScope ? [harnessScope] : []),
      ])
    )
    .digest('hex')
}

/** Model-independent safety fingerprint plus provider transport identity; never persist credentials. */
export type ModelBinding = { safetyScope: string; serviceScope: string }
export function modelSelectionKey(profile: ModelProfile) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        profile.id,
        profile.config.provider,
        profile.config.model,
        profile.config.baseURL ?? '',
        profile.config.reasoning ?? null,
        profile.supportsImages === true,
      ])
    )
    .digest('hex')
}
export async function modelBinding(
  config: Config,
  tools: ToolSet,
  env: NodeJS.ProcessEnv,
  harnessScope?: string
): Promise<ModelBinding> {
  const preset = resolvePreset(env.AGENT_PRESET)
  const policy = presetPolicy(preset, readPolicy(env.AGENT_PERMISSIONS))
  const nativeAllowed =
    loadSearchSettings(env).provider === 'native' &&
    preset.tools !== 'no-external' &&
    allowsTool(env, 'web_search') &&
    registeredPermission('web_search', policy, undefined, true) === 'allow' &&
    supportsNativeSearch(config)
  // Native provider-executed search is not part of the base local tool fingerprint.
  // Treat a change of that capability as a change of permissions, not just of model.
  const base = await sessionScope(
    { provider: 'openai', model: 'workbench-safety' },
    tools,
    { ...env, AGENT_PROFILE_SCOPE: undefined },
    harnessScope
  )
  return {
    safetyScope: createHash('sha256')
      .update(JSON.stringify([base, nativeAllowed]))
      .digest('hex'),
    serviceScope: createHash('sha256')
      .update(JSON.stringify([config.provider, config.baseURL ?? '']))
      .digest('hex'),
  }
}
