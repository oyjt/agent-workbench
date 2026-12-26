import {
  ToolLoopAgent,
  isStepCount,
  type LanguageModel,
  type ToolSet,
  type ToolLoopAgentSettings,
} from 'ai'
import { toolApproval, type Policy } from '../policy/index.ts'
import { compactContext } from './context.ts'
import { builtinTools } from '../tools/builtin.ts'
import { stableInstructions, orderedTools, type PromptSection, instructions } from './prompt.ts'
import { cacheSettings } from './cache.ts'
export { instructions }
type Options = {
  policy?: Policy
  budget?: number
  maxSteps?: number
  maxOutputTokens?: number
  sections?: PromptSection[]
  env?: NodeJS.ProcessEnv
  activeTools?: string[]
  reasoning?: ToolLoopAgentSettings<never, ToolSet>['reasoning']
  providerOptions?: ToolLoopAgentSettings<never, ToolSet>['providerOptions']
  prepareStep?: ToolLoopAgentSettings<never, ToolSet>['prepareStep']
  onStepEnd?: ToolLoopAgentSettings<never, ToolSet>['onStepEnd']
  onLanguageModelCallStart?: ToolLoopAgentSettings<never, ToolSet>['onLanguageModelCallStart']
  onLanguageModelCallEnd?: ToolLoopAgentSettings<never, ToolSet>['onLanguageModelCallEnd']
}
export function createAgent(model: LanguageModel, tools: ToolSet, options: Options = {}) {
  const ordered = orderedTools(tools),
    cache = cacheSettings(model, options.env)
  return new ToolLoopAgent<never, ToolSet>({
    model,
    instructions: stableInstructions(options.sections, cache.anthropic),
    tools: ordered,
    toolOrder: Object.keys(ordered),
    ...(options.activeTools ? { activeTools: options.activeTools } : {}),
    ...(options.reasoning !== undefined ? { reasoning: options.reasoning } : {}),
    ...(cache.providerOptions || options.providerOptions
      ? { providerOptions: { ...cache.providerOptions, ...options.providerOptions } }
      : {}),
    toolApproval: ({ toolCall }) =>
      toolApproval(toolCall.toolName, ordered, options.policy ?? {}, toolCall.input),
    stopWhen: isStepCount(options.maxSteps ?? 8),
    toolCallConcurrency: 1,
    maxOutputTokens: options.maxOutputTokens ?? 4096,
    maxRetries: 0,
    onError: () => {},
    ...(options.prepareStep
      ? { prepareStep: options.prepareStep }
      : options.budget
        ? {
            prepareStep: ({ messages }) => ({
              messages: compactContext(messages, options.budget!),
            }),
          }
        : {}),
    onStepEnd: options.onStepEnd,
    onLanguageModelCallStart: options.onLanguageModelCallStart,
    onLanguageModelCallEnd: options.onLanguageModelCallEnd,
  })
}
export function createBasicAgent(model: LanguageModel) {
  return createAgent(model, builtinTools)
}
