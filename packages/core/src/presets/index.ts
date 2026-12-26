import {
  presetIdSchema as names,
  presetSettingsSchema,
  type PresetId,
  type PresetSettings,
} from '@agent-workbench/protocol/api'
import { join } from 'node:path'
import { dataDirectory, readCatalog, writeCatalog } from '../config/catalog-file.ts'
import type { ToolSet } from 'ai'
export type { PresetId }
import type { PromptSection } from '../agent/prompt.ts'
import { stricter, type Policy } from '../policy/index.ts'
export type AgentPreset = {
  id: PresetId
  name: string
  section?: PromptSection
  tools: 'all' | 'no-external'
  policy: Policy
  contextStrategy: 'balanced' | 'conservative'
}
const specs: Record<PresetId, AgentPreset> = {
  general: {
    id: 'general',
    name: 'General Agent',
    tools: 'all',
    policy: {},
    contextStrategy: 'balanced',
  },
  coding: {
    id: 'coding',
    name: 'Coding Agent',
    tools: 'all',
    policy: {},
    contextStrategy: 'balanced',
    section: {
      id: 'preset-coding',
      order: 20,
      text: '优先理解项目约束和现有实现；只执行已经授予的工具操作，验证结果和测试，不擅自扩展权限。',
    },
  },
  research: {
    id: 'research',
    name: 'Research Agent',
    tools: 'all',
    policy: { tools: { replace_text: 'deny', create_file: 'deny', project_command: 'deny' } },
    contextStrategy: 'conservative',
    section: {
      id: 'preset-research',
      order: 20,
      text: '核对来源、区分事实与推断；优先只读研究，禁止写入工作区和命令执行，也不能擅自发起外部变更。',
    },
  },
  planning: {
    id: 'planning',
    name: 'Planning Agent',
    tools: 'no-external',
    policy: {},
    contextStrategy: 'conservative',
    section: {
      id: 'preset-planning',
      order: 20,
      text: '明确目标、依赖、风险、验收条件和行动顺序。仅规划，不执行外部工具操作。',
    },
  },
}
export function resolvePreset(value?: string): AgentPreset {
  return specs[names.parse(value || 'general')]
}
export function presetPolicy(preset: AgentPreset, policy: Policy): Policy {
  const tools = { ...policy.tools }
  for (const [name, mode] of Object.entries(preset.policy.tools ?? {}))
    tools[name] = stricter(tools[name], mode)
  return { ...policy, tools }
}

/** 本地启动 preset 为权限上限；可选择更严格的预设而不能扩大范围。 */
export function allowedPresets(env: NodeJS.ProcessEnv = process.env): PresetId[] {
  const id = resolvePreset(env.AGENT_PRESET).id
  return id === 'planning'
    ? ['planning']
    : id === 'research'
      ? ['research', 'planning']
      : [...names.options]
}
const path = (env: NodeJS.ProcessEnv) => join(dataDirectory(env), 'presets.json')
export function loadPresetSettings(env: NodeJS.ProcessEnv = process.env): PresetSettings {
  return presetSettingsSchema.parse(
    env.AGENT_PRESETS_JSON
      ? JSON.parse(env.AGENT_PRESETS_JSON)
      : (readCatalog(path(env), false) ?? {})
  )
}
export function savePresetSettings(env: NodeJS.ProcessEnv, value: unknown) {
  const parsed = presetSettingsSchema.parse(value)
  if (Buffer.byteLength(JSON.stringify(parsed, null, 2) + '\n') > 128 * 1024)
    throw Error('预设配置超过 128 KiB')
  writeCatalog(path(env), parsed)
}
export function presetOptions(env: NodeJS.ProcessEnv, settings = loadPresetSettings(env)) {
  return allowedPresets(env).map((id) => ({
    id,
    name: specs[id].name,
    profile: settings[id]?.profile,
  }))
}
export function configuredPreset(env: NodeJS.ProcessEnv = process.env) {
  return loadPresetSettings(env)[resolvePreset(env.AGENT_PRESET).id] ?? {}
}
export function allowsTool(env: NodeJS.ProcessEnv | undefined, name: string) {
  if (!env) return true
  const allow = configuredPreset(env).tools
  return !allow || allow.includes(name)
}
export function filterPresetTools(tools: ToolSet, allow?: readonly string[]): ToolSet {
  return allow
    ? Object.fromEntries(Object.entries(tools).filter(([name]) => allow.includes(name)))
    : tools
}
