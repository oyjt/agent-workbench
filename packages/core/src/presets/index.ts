import { z } from 'zod'
import type { PromptSection } from '../agent/prompt.ts'
import { stricter, type Policy } from '../policy/index.ts'
const names = z.enum(['general', 'coding', 'research', 'planning'])
export type PresetId = z.infer<typeof names>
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
