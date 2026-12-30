import {
  ToolLoopAgent,
  isStepCount,
  type LanguageModel,
  type ToolSet,
  type ToolLoopAgentSettings,
} from 'ai'
import { toolApproval, type Policy } from '../policy/index.ts'
import { compactContext } from './context.ts'
import { stableInstructions, orderedTools, type PromptSection } from './prompt.ts'
import { cacheSettings } from './cache.ts'
import { runLimits } from './limits.ts'
type Options = {
  policy?: Policy
  budget?: number
  maxSteps?: number
  maxOutputTokens?: number | null
  sections?: PromptSection[]
  env?: NodeJS.ProcessEnv
  activeTools?: string[]
  reasoning?: ToolLoopAgentSettings<never, ToolSet>['reasoning']
  providerOptions?: ToolLoopAgentSettings<never, ToolSet>['providerOptions']
  prepareStep?: ToolLoopAgentSettings<never, ToolSet>['prepareStep']
  timeout?: ToolLoopAgentSettings<never, ToolSet>['timeout']
  onAbort?: ToolLoopAgentSettings<never, ToolSet>['onAbort']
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
    stopWhen: [
      isStepCount(options.maxSteps ?? 8),
      ({ steps }) => steps.at(-1)?.finishReason === 'length',
    ],
    toolCallConcurrency: 1,
    // null 明确使用 SDK/Provider 默认；undefined 才继承应用预算。
    maxOutputTokens:
      (options.maxOutputTokens === undefined
        ? runLimits(options.env).output
        : options.maxOutputTokens) ?? undefined,
    maxRetries: 0,
    timeout: options.timeout,
    onAbort: options.onAbort,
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
