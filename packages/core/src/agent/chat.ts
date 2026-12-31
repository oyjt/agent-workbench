import { randomUUID } from 'node:crypto'
import { cacheHistory } from './cache.ts'
import { discoveryTools } from './deferred.ts'
import { combineTools, runToolNames } from '../tools/catalog.ts'
import { contextDelta, stableHash } from './prompt.ts'
import type { WebSource } from '@agent-workbench/protocol/search'
import {
  tool,
  wrapLanguageModel,
  validateModelMessages,
  type LanguageModel,
  type ModelMessage,
  type TextStreamPart,
  type ToolSet,
} from 'ai'
import { z } from 'zod'
import { questionSchema } from '@agent-workbench/protocol/question'
import {
  planSchema,
  observedProviderFinishReason,
  providerPauseReasonSchema,
  type RecoveryCause,
  type ProviderFinishReason,
  verificationConditionsSchema,
  type RunActivity,
  type RunActivityPhase,
} from '@agent-workbench/protocol/run'
import { verifyConditions } from './verification.ts'
import { checkDelivery, deliveryToolsAvailable } from './completion.ts'
import {
  modelWithRecovery,
  recoveryCause,
  reportToolFailure,
  outputTimeoutCause,
} from './recovery.ts'
import { inputHash, type AppStore, type ChatRun, type ApprovalRequest } from '../storage/index.ts'
import type { openEnvironment } from './environment.ts'
import { captureGitBaseline, captureGitLatest } from '../storage/git.ts'
import { workspaceWritePreview } from '../workspace/file-changes.ts'
import { guardedTools } from '../tools/effect-guard.ts'
import { ContextLimitError, contextChars, estimatedContextTokens } from './context.ts'
import {
  prepareContext,
  canReadContext,
  estimateRequestContext,
  projectLargeToolResults,
} from './context-snapshot.ts'
import { metricConfig, normalizeUsage } from './metrics.ts'
import { permission, registeredPermission } from '../policy/index.ts'
import { configuredPreset, filterPresetTools } from '../presets/index.ts'
import { runLimits } from './limits.ts'
import { delegateTool } from './delegate.ts'
import { createAgent } from './index.ts'
import { providerTimeouts } from '../providers/timeouts.ts'
import {
  nativeSearchRegistration,
  nativeSearchPermitted,
  modelReasoning,
} from '../providers/index.ts'
import type { Config } from '../config/index.ts'
import { source } from '../tools/web-source.ts'
import { artifactTools } from '../tools/artifacts.ts'
import { memorySearchTool } from '../storage/memory.ts'
import { timedTools } from './tool-timing.ts'
import { protectWebTurn, hasSuppliedWebUrl } from '../tools/web-turn.ts'

type Opened = Awaited<ReturnType<typeof openEnvironment>>
export type Environment = Omit<
  Opened,
  'harness' | 'workspace' | 'jobs' | 'verificationWorkspace'
> & {
  harness?: Opened['harness']
  workspace?: Opened['workspace']
  verificationWorkspace?: Opened['verificationWorkspace']
  jobs?: Opened['jobs']
  allowedTools?: readonly string[]
}
export async function contextForTurn(
  store: AppStore,
  session: string,
  env: Environment,
  signal?: AbortSignal
) {
  return env.harness
    ? contextDelta(store.contextHash(session), [
        ...(await env.harness.extensions.collectContext(session, signal)),
        ...(await env.harness.projectContext()),
      ])
    : undefined
}
type ChatResult = {
  status: 'completed' | 'awaiting' | 'paused' | 'reconcile'
  message?: string
}
function contextArchiveTool(store: AppStore, session: string) {
  return tool({
    description:
      '只读取当前会话已归档的历史或工具输出；不执行原工具。输入归档 ID 和字符 offset，或用 query 在该归档内字面定位。',
    inputSchema: z
      .object({
        id: z.string().regex(/^[a-f0-9]{64}$/),
        offset: z.int().min(0).max(1_000_000).default(0),
        query: z.string().min(1).max(200).optional(),
      })
      .strict(),
    execute: ({ id, offset, query }) => store.readContextArchive(session, id, offset, query),
  })
}
function failureMessage(reason: z.infer<typeof providerPauseReasonSchema>) {
  const detail = {
    provider_headers_timeout: '供应商连接或等待响应头超时',
    provider_first_event_timeout: '等待供应商首个有效输出超时',
    provider_stream_idle_timeout: '供应商流式输出长时间无有效进展',
    provider_stream_interrupted: '供应商流式响应异常中断',
    provider_missing_finish: '供应商响应缺少合法结束事件',
    provider_rate_limit: '供应商请求限流',
    provider_quota: '供应商余额或配额不足',
    provider_auth: '供应商鉴权或访问权限失败',
    provider_context: '供应商报告上下文超限',
    provider_request: '供应商拒绝请求参数或接口',
    provider_server: '供应商服务端错误',
    provider_connection: '供应商网络连接失败',
    provider_error: '供应商响应异常',
    model_output: '供应商输出无法解析',
    tool_timeout: '工具执行超时',
    cancelled: '运行已停止',
  }[reason]
  const advice =
    reason === 'provider_quota'
      ? '请检查供应商账户后恢复或放弃。'
      : reason === 'provider_rate_limit'
        ? '请稍后恢复或放弃。'
        : '请检查模型、配置或执行预算，再恢复或放弃。'
  return detail + '；' + advice
}
// 每次调用由官方 ToolLoopAgent 完成；SQLite 保留完整历史，投影仅用于请求。
export async function streamChat(
  store: AppStore,
  run: ChatRun,
  model: LanguageModel,
  env: Environment,
  budget: number,
  emit: (part: TextStreamPart<ToolSet>) => void,
  signal?: AbortSignal,
  options: {
    child?: boolean
    limits?: ReturnType<typeof runLimits>
    modelConfig?: Config
    timeouts?: Pick<typeof providerTimeouts, 'firstChunkMs' | 'chunkMs' | 'toolMs'>
    onAutoContinuation?: (count: number) => void
    onActivity?: (activity: RunActivity) => void
  } = {}
): Promise<ChatResult> {
  if (run.status === 'reconcile')
    return { status: 'reconcile', message: '工具结果不确定，请人工核实后放弃任务。' }
  if (run.status === 'awaiting') return { status: 'awaiting' }
  let lastPhase: RunActivityPhase | undefined
  const executing = new Set<string>()
  const executed = new Set<string>()
  const observe = (phase: RunActivityPhase) => {
    if (phase === lastPhase) return
    lastPhase = phase
    const activity = { run: run.id, phase, at: Date.now() }
    // 观测失败不能改变执行、审批或已提交效果。
    try {
      store.recordActivity(run, activity)
      options.onActivity?.(activity)
    } catch {
      /* 仅观测 */
    }
  }
  const onExecution = (id: string, running: boolean) => {
    if (running) {
      executing.add(id)
      executed.add(id)
    } else executing.delete(id)
    observe(executing.size ? 'tool-executing' : 'tool-finished')
  }
  const onVerification = (running: boolean) =>
    observe(running ? 'verification' : executing.size ? 'tool-executing' : 'verification-finished')
  const allowedTools =
    env.allowedTools ?? (env.harness ? configuredPreset(env.harness.env).tools : undefined)
  const limits = options.limits ?? runLimits(env.harness?.env)
  const timeouts = options.timeouts ?? {
    firstChunkMs: providerTimeouts.firstChunkMs,
    chunkMs: providerTimeouts.chunkMs,
    toolMs: providerTimeouts.toolMs,
  }
  let observedFailure: RecoveryCause | undefined
  const abort = new AbortController()
  let blocked: Error | undefined
  class BudgetError extends Error {
    readonly reason: string
    constructor(message: string, reason = 'budget-tokens') {
      super(message)
      this.reason = reason
    }
  }
  const steps = options.child ? Math.min(4, limits.steps) : limits.steps
  const timeout = options.child ? Math.min(60000, limits.timeout) : limits.timeout
  const remaining = () => {
    const used = store.runBudget(run.id)
    if (used.elapsed >= timeout)
      throw new BudgetError('累计运行时间已耗尽；请放弃任务或调整明确预算后恢复。', 'budget-time')
    if (used.calls >= steps)
      throw new BudgetError(
        '累计模型调用/Steps 预算已耗尽；请放弃任务或调整明确预算后恢复。',
        'budget-steps'
      )
    if (used.unknown)
      throw new BudgetError(
        '供应商用量未完整报告；无法安全继续，请放弃任务并开启新 Run。',
        'budget-unknown'
      )
    if (used.tokens >= limits.tokens)
      throw new BudgetError('累计 Token 预算已耗尽；请放弃任务或调整明确预算后恢复。')
    return used
  }
  const fail = (error: unknown) => {
    blocked = error instanceof Error ? error : Error('执行记录写入失败')
    abort.abort(blocked)
  }
  let truncated = false
  let unsafeLength = false
  let finalCheckpoint: ModelMessage[] | undefined
  let failedFinish: TextStreamPart<ToolSet> | undefined
  const useGit =
    !options.child &&
    store.turnOptions(run.id).chatMode === 'agent' &&
    env.verificationWorkspace &&
    ['git_status', 'git_diff', 'read_file'].every(
      (name) =>
        permission(name, env.tools, env.policy) === 'allow' &&
        (!allowedTools || allowedTools.includes(name))
    )
      ? env.verificationWorkspace.gitService
      : undefined
  // 原生 AbortSignal.timeout 使用 unref timer。一次性 CLI 若只有等待中的扩展
  // Promise，可能在 deadline 到达前直接以 0 退出；执行期间必须保留一个真实计时器。
  const deadline = new AbortController()
  const deadlineTimer = setTimeout(
    () => deadline.abort(new DOMException('累计运行时间已耗尽', 'TimeoutError')),
    Math.max(0, timeout - store.runBudget(run.id).elapsed)
  )
  const active = AbortSignal.any([abort.signal, deadline.signal, ...(signal ? [signal] : [])])
  let gitSettled = false
  const settleGit = async () => {
    if (!useGit || gitSettled) return
    gitSettled = true
    await captureGitLatest(store, run, useGit, active)
  }
  // 消息层 finish 是传输通知，不得反转已经持久化的运行终态。
  const notifyFinish = (part: TextStreamPart<ToolSet> | undefined) => {
    if (part) {
      try {
        emit(part)
      } catch {
        /* 传输失败不改变权威结果 */
      }
    }
  }
  try {
    store.attempt(run)
    if (env.metadataOnly) throw Error('启动探测环境不能执行 Run')
    if (useGit) await captureGitBaseline(store, run, useGit, active)
    remaining()
    await env.harness?.extensions.emit(
      'run:start',
      {
        session: run.session,
        run: run.id,
        attempt: run.attempts,
      },
      active
    )
    const config = metricConfig(env.harness?.env)
    let segment = 0
    for (;;) {
      remaining()
      active.throwIfAborted()
      const turn = store.turnOptions(run.id)
      const plain = turn.chatMode === 'chat'
      const continuation = store.continuationMode(run.id)
      const continuing = continuation === 'answer'
      const replanning = continuation === 'replan'
      const runtimeNames = runToolNames({
        jobs: !!env.jobs && permission('project_command', env.tools, env.policy) !== 'deny',
        delegate:
          !!env.harness &&
          env.harness.env.AGENT_SUBAGENTS !== 'off' &&
          env.harness.preset.id !== 'planning',
        child: options.child,
        plain,
        continuing,
      })
      const extra: ToolSet = !runtimeNames.includes('artifact_list')
        ? {}
        : combineTools(
            {
              ...artifactTools(store, run, env.harness?.env),
              search_memory: memorySearchTool(store, run.session),
              ask_user: tool({
                description:
                  '当需求存在关键歧义时向用户提出一个明确问题，暂停执行等待人工选择或输入；不要代替用户回答',
                inputSchema: questionSchema,
                execute: (_, o) => store.userAnswer(run.id, o.toolCallId),
              }),
            },
            runtimeNames.includes('start_job') ? (env.jobs?.tools(store, run) ?? {}) : {},
            runtimeNames.includes('delegate')
              ? { delegate: delegateTool(store, run, model, env, budget, limits) }
              : {}
          )
      const mode = store.searchMode(run.id)
      const selectedTools = continuing
        ? {}
        : plain
          ? Object.fromEntries(
              Object.entries(env.tools).filter(([name]) =>
                ['web_search', 'web_fetch'].includes(name)
              )
            )
          : { ...env.tools }
      if (mode === 'off') {
        delete selectedTools.web_search
        delete selectedTools.web_fetch
      }
      // 官方 server-side 搜索无法逐次拦截审批；显式授权及 allow 缺一不可。
      const nativeEnabled =
        !options.child &&
        !continuation &&
        mode !== 'off' &&
        (mode === 'on' || !hasSuppliedWebUrl(run)) &&
        env.harness?.search.provider === 'native' &&
        env.harness.preset.tools !== 'no-external' &&
        (!allowedTools || allowedTools.includes('web_search'))
      const registration = nativeSearchRegistration(
        options.modelConfig,
        env.policy,
        !!nativeEnabled
      )
      // 保留既有续接与模型重试的保守门槛；供应商实际能力仅决定是否发送定义/参数。
      const nativeAllowed =
        !!options.modelConfig && nativeSearchPermitted(env.policy, !!nativeEnabled)
      const native = registration?.allowed ? registration.native : undefined
      if (native) {
        if (Object.hasOwn(selectedTools, 'web_search')) throw Error('工具名称冲突：web_search')
        selectedTools.web_search = native
      }
      const dashScopeSearch = registration?.allowed === true && registration.parameter
      // 百炼搜索参数只随本轮首次模型请求发送；工具循环/审批恢复不重复开启搜索。
      const searchFirstCall =
        dashScopeSearch && !store.modelCalls(run.session).some((c) => c.run === run.id)
      const reasoning = modelReasoning(options.modelConfig, turn.reasoning)
      const guarded = guardedTools(
        timedTools(
          filterPresetTools(
            combineTools(
              protectWebTurn(selectedTools, store, run),
              extra,
              runtimeNames.includes('read_context')
                ? {
                    read_context: contextArchiveTool(store, run.session),
                    update_plan: tool({
                      description:
                        '更新任务计划。复杂执行任务先通过 acceptance 声明客观验收条件，verify 传条件 ID 读取真实证据；不可改写已声明目标或提交自称通过；skip 跳过也不代表通过。失败后在现有工具循环安全修复并再验收，最多三次。不执行新命令。',
                      inputSchema: z
                        .object({
                          items: planSchema,
                          acceptance: verificationConditionsSchema.optional(),
                          verify: z.array(z.string().max(64)).max(16).optional(),
                          skip: z.array(z.string().max(64)).max(16).optional(),
                        })
                        .strict(),
                      execute: async ({ items, acceptance, verify, skip }, o) => {
                        const plan = store.updatePlan(run.id, items)
                        if (acceptance) store.declareVerification(run.id, acceptance)
                        for (const id of skip ?? []) store.skipVerification(run.id, id)
                        if (!acceptance && !verify && !skip) return plan
                        const verification = verify
                          ? await verifyConditions(
                              store,
                              run,
                              env,
                              allowedTools,
                              o.abortSignal,
                              verify,
                              false,
                              onVerification
                            )
                          : store.verification(run.id)
                        return { plan, verification }
                      },
                    }),
                  }
                : {}
            ),
            allowedTools
          ),
          store,
          run,
          onExecution,
          active,
          () => {
            observedFailure = 'tool_timeout'
            abort.abort(new Error('工具执行超时'))
          }
        ),
        store,
        run.id,
        env.policy,
        abort
      )
      const discovery = discoveryTools(
        guarded,
        env.policy,
        allowedTools && !allowedTools.includes('search_tools')
          ? { ...env.harness?.env, AGENT_DEFER_TOOLS: 'off' }
          : env.harness?.env
      )
      const tools = discovery.tools
      const archiveAvailable =
        !plain &&
        !continuing &&
        !options.child &&
        discovery.active.includes('read_context') &&
        !!guarded.read_context?.execute &&
        canReadContext(env.policy, env.harness?.env, allowedTools)
      const initial = cacheHistory(
        prepareContext(store, run, archiveAvailable, !options.child),
        model,
        env.harness?.env
      )
      const retryEnabled =
        !options.child &&
        !nativeAllowed &&
        !continuation &&
        !Object.values(tools).some((t) => t.type === 'provider')
      let permit: { cap: number; call: Parameters<AppStore['beginModelCall']>[1] } | undefined
      // SDK v7 同一 ToolLoop 中多个实际请求可能使用同一 callId；独立数据库请求 ID。
      let requestId: string | undefined
      let promptOverhead = 0
      let firstEventMs: number | null = null
      let firstTextMs: number | null = null
      let providerFinishReason: ProviderFinishReason | undefined
      let checkpointResponses: ModelMessage[] = []
      let streamOpened = false
      let providerFinishSeen = false
      // SDK notify 吞回调异常；真正 provider 请求必须取得一次性许可。
      const recovered = modelWithRecovery(model, store, run, !!retryEnabled, () => {
        const used = store.runBudget(run.id)
        if (used.calls >= steps || used.elapsed >= timeout)
          throw new BudgetError(
            '累计模型调用或时间预算已耗尽；请调整明确预算后恢复。',
            used.calls >= steps ? 'budget-steps' : 'budget-time'
          )
        active.throwIfAborted()
      })
      if (typeof recovered === 'string') throw Error('预算校验需要已配置的 Provider 模型')
      const boundedModel = wrapLanguageModel({
        model: recovered,
        middleware: {
          specificationVersion: 'v4',
          // 只观察 SDK 解析后的事件类型与时间，不记录流式正文或工具参数。
          wrapStream: async ({ doStream }) => {
            streamOpened = false
            providerFinishSeen = false
            firstEventMs = null
            firstTextMs = null
            providerFinishReason = undefined
            const started = performance.now()
            const result = await doStream()
            streamOpened = true
            return {
              ...result,
              stream: result.stream.pipeThrough(
                new TransformStream({
                  transform(part, controller) {
                    const elapsed = Math.max(0, Math.round(performance.now() - started))
                    if (
                      firstEventMs === null &&
                      !['stream-start', 'response-metadata', 'raw'].includes(part.type)
                    )
                      firstEventMs = elapsed
                    if (firstTextMs === null && part.type === 'text-delta' && part.delta)
                      firstTextMs = elapsed
                    if (part.type === 'finish') {
                      providerFinishSeen = true
                      providerFinishReason = observedProviderFinishReason(part.finishReason.raw)
                    }
                    controller.enqueue(part)
                  },
                })
              ),
            }
          },
          transformParams: async ({ params }) => {
            if (blocked) throw blocked
            active.throwIfAborted()
            if (permit === undefined) throw Error('模型请求未取得预算许可')
            const { cap, call } = permit
            permit = undefined
            remaining()
            store.beginModelCall(run, { ...call, toolChoice: params.toolChoice?.type ?? null })
            requestId = call.callId
            lastPhase = undefined
            observe('waiting')
            return { ...params, maxOutputTokens: cap }
          },
        },
      })
      const agent = createAgent(boundedModel, tools, {
        policy: env.policy,
        sections: [
          ...(continuing
            ? [
                {
                  id: 'continue-answer',
                  order: 90,
                  text: '现在只续写已产生的回答，不重新执行工具或原任务。已完成工具结果均为历史。',
                },
              ]
            : []),
          ...(!plain
            ? [
                ...(env.harness?.sections ?? []),
                {
                  id: 'staged-progress',
                  order: 85,
                  text: '明确的执行任务使用已授权工具实际完成交付并提供真实证据；复杂任务制定计划、分阶段保存结果并按客观条件验收，不能执行时说明限制，不只承诺。普通问答直接回答；续接时依据真实检查点继续剩余工作，不重复已完成操作。',
                },
              ]
            : [
                {
                  id: 'chat-mode',
                  order: 45,
                  text: '普通对话：只回答问题，不执行本地 Agent 任务。仅可按联网模式使用已注册的网络读取工具。',
                },
              ]),
          ...(mode === 'on' && (Object.hasOwn(tools, 'web_search') || dashScopeSearch)
            ? [
                {
                  id: 'search-mode',
                  order: 45,
                  text: '本轮用户明确开启联网搜索，涉及外部事实时优先实际搜索并引用真实来源。',
                },
              ]
            : []),
          ...(replanning
            ? [
                {
                  id: 'continue-replan',
                  order: 90,
                  text: '依据本轮真实运行检查点与已记录的未完成原因，拆分剩余工作，仅重新生成尚未执行的工具参数，不重复已完成操作。',
                },
              ]
            : []),
        ],
        env: env.harness?.env,
        activeTools: discovery.active,
        timeout: timeouts,
        onAbort: ({ reason }) => {
          const cause = outputTimeoutCause(reason, timeouts)
          if (cause) observedFailure = cause
        },
        maxSteps: steps - remaining().calls,
        maxOutputTokens: limits.output,
        ...reasoning,
        prepareStep: ({ messages, stepNumber, responseMessages }) => {
          // SDK 返回 initial approvals + 前面所有步骤，不重建或猜测工具结果。
          checkpointResponses = [...responseMessages]
          if (stepNumber === 0 && checkpointResponses.length)
            store.checkpoint(run, [...run.messages, ...checkpointResponses])
          const nativeOptions =
            searchFirstCall && stepNumber === 0
              ? {
                  providerOptions: {
                    ...reasoning.providerOptions,
                    workbenchCompatible: {
                      ...reasoning.providerOptions?.workbenchCompatible,
                      enable_search: true,
                      search_options: {
                        search_strategy: 'turbo',
                        forced_search: mode === 'on',
                      },
                    },
                  },
                }
              : {}
          // 只归档已持久化的大型普通工具返回值；原始检查点与执行账本不变。
          if (blocked) throw blocked
          active.throwIfAborted()
          remaining()
          const projected = archiveAvailable
            ? projectLargeToolResults(store, run, messages)
            : messages
          if (contextChars(projected) > budget) throw new ContextLimitError()
          return { ...nativeOptions, ...(projected !== messages ? { messages: projected } : {}) }
        },
        onStepEnd: (event) => {
          // length 的 SDK 当前末段可能包含未经执行的调用；仅在最终安全事务提交。
          if (event.finishReason === 'length') return
          const generated = event.response.messages
          if (
            generated.some(
              (m) =>
                m.role === 'assistant' &&
                Array.isArray(m.content) &&
                m.content.some((p) => p.type === 'tool-approval-request')
            )
          )
            return
          // SDK 7.1.20 StepResult.response.messages 仅含本步；逐步累加，避免后续检查点丢失先前工具结果。
          const accumulated = [...checkpointResponses, ...generated]
          try {
            if (!requestId) throw Error('缺少模型请求记录')
            store.checkpoint(run, [...run.messages, ...accumulated], requestId)
          } catch (error) {
            fail(error)
          }
        },
        onLanguageModelCallStart: (event) => {
          permit = undefined
          try {
            active.throwIfAborted()
            const used = remaining()
            const context = estimateRequestContext(event, {
              windowTokens: config.window,
              charBudget: budget,
              maxOutputTokens: limits.output,
              runTokenBudget: limits.tokens,
            })
            const input = context.estimatedInputTokens
            promptOverhead = context.instructionTokens + context.toolDefinitionTokens
            const cap = Math.min(
              limits.output ?? Infinity,
              limits.tokens - used.tokens - input,
              config.window === null ? Infinity : config.window - input
            )
            if (cap <= 0)
              throw new BudgetError(
                '剩余 Token 预算或已知上下文窗口不足，无法安全发起新请求；请缩短任务或调整明确预算。',
                config.window !== null && config.window <= input
                  ? 'budget-context'
                  : 'budget-tokens'
              )
            permit = {
              cap,
              call: {
                callId: randomUUID(),
                provider: event.provider,
                modelId: event.modelId,
                toolCount: event.tools?.length ?? 0,
                tools: event.tools,
                context: { ...context, maxOutputTokens: cap },
              },
            }
          } catch (error) {
            fail(error)
          }
        },
        onLanguageModelCallEnd: async (event) => {
          try {
            const usage = normalizeUsage(
              event.usage,
              event.performance,
              config.window,
              config.prices,
              event.provider
            )
            if (!requestId) throw Error('缺少模型请求记录')
            const requests = event.content.filter((p) => p.type === 'tool-call')
            store.finishModelCall(run, requestId, usage, event.finishReason, {
              firstEventMs,
              firstTextMs,
              providerFinishReason,
              requestedToolCount: requests.length,
              providerToolCount: requests.filter((p) => p.providerExecuted === true).length,
              invalidToolCount: requests.filter((p) => p.invalid === true).length,
            })
            store.modelIntent(
              run,
              requestId,
              event.content.flatMap((p) =>
                p.type === 'tool-call'
                  ? [{ id: p.toolCallId, tool: p.toolName, hash: inputHash(p.toolName, p.input) }]
                  : []
              )
            )
            // 正常 stop/length 保存完整末段；预算耗尽时不允许新副作用。
            if (
              event.finishReason !== 'length' &&
              event.content.some((p) => p.type === 'tool-call' && !p.providerExecuted)
            ) {
              const used = store.runBudget(run.id)
              if (used.tokens >= limits.tokens || used.unknown)
                throw new BudgetError(
                  used.unknown
                    ? '供应商用量未完整报告；无法继续执行工具，请放弃任务。'
                    : '累计 Token 预算已耗尽；请调整明确预算后恢复。',
                  used.unknown ? 'budget-unknown' : 'budget-tokens'
                )
            }
            await env.harness?.extensions.emit(
              'run:step',
              {
                session: run.session,
                run: run.id,
                attempt: run.attempts,
              },
              active
            )
          } catch (error) {
            fail(error)
          }
        },
      })
      const result = await agent.stream({ messages: initial, abortSignal: active })
      const requests: ApprovalRequest[] = []
      let reasoningOrdinal = run.messages.reduce(
        (sum, message) =>
          sum +
          (Array.isArray(message.content)
            ? message.content.filter((part) => part.type === 'reasoning' && part.text).length
            : 0),
        0
      )
      const thinking = new Map<string, { start: number; text: string }>()
      const textParts = new Map<string, string>()
      const invalidToolCalls = new Set<string>()
      const localToolCalls = new Set<string>()
      const actualToolResults = new Set<string>()
      let emittedFinish: TextStreamPart<ToolSet> | undefined
      let emittedText = false
      const emitSource = (item: WebSource) =>
        emit({
          type: 'source',
          sourceType: 'url',
          id: stableHash(item.url),
          url: item.url,
          title: item.title,
        })
      const recordSource = (item: WebSource) => {
        if (store.recordWebSource(run.id, item)) emitSource(item)
      }
      for await (const part of result.stream) {
        if (part.type === 'start') {
          if (segment === 0) emit(part)
          // 恢复时重放当前 Run 已持久化的来源事件，而不是重新搜索。
          if (segment === 0) for (const item of store.webRunSources(run.id)) emitSource(item)
          continue
        }
        if (!executing.size) {
          if (part.type === 'text-delta' && part.text) observe('text')
          if (part.type === 'reasoning-delta' && part.text) observe('reasoning')
          if (
            (part.type === 'tool-input-start' || part.type === 'tool-input-delta') &&
            !executed.has(part.id)
          )
            observe('tool-input')
          if (
            part.type === 'tool-call' &&
            !part.invalid &&
            !part.providerExecuted &&
            !executed.has(part.toolCallId)
          )
            observe('tool-ready')
        }
        if (part.type === 'text-start') textParts.set(part.id, '')
        if (part.type === 'text-delta' && part.text) emittedText = true
        if (part.type === 'tool-call' && !part.providerExecuted) localToolCalls.add(part.toolCallId)
        if (part.type === 'tool-result') actualToolResults.add(part.toolCallId)
        if (part.type === 'finish') {
          emittedFinish = part
          continue
        }
        if (part.type === 'text-delta')
          textParts.set(part.id, (textParts.get(part.id) ?? '') + part.text)
        if (part.type === 'text-end') {
          const text = textParts.get(part.id) ?? ''
          textParts.delete(part.id)
          const citations = (part.citations ?? []).slice(0, 60).flatMap((citation) => {
            const candidate = citation.source
            if (candidate.sourceType !== 'url') return []
            const item = source({
              url: candidate.url,
              title: (candidate.title || candidate.url).slice(0, 500),
            })
            if (!item) return []
            recordSource(item)
            // SDK 官方引用关联，与仅检索的候选来源区别；不下发原始 metadata。
            return [
              {
                source: {
                  type: 'source' as const,
                  sourceType: 'url' as const,
                  id: candidate.id,
                  url: item.url,
                  title: item.title,
                },
              },
            ]
          })
          store.recordWebCitation(
            run.id,
            text,
            citations.map((citation) => citation.source.url)
          )
          emit({
            type: 'text-end',
            id: segment ? segment + ':' + part.id : part.id,
            ...(citations.length ? { citations } : {}),
          })
          continue
        }
        if (part.type === 'reasoning-start')
          thinking.set(part.id, { start: performance.now(), text: '' })
        if (part.type === 'reasoning-delta' && part.text && thinking.has(part.id))
          thinking.get(part.id)!.text += part.text
        if (part.type === 'reasoning-end') {
          const value = thinking.get(part.id)
          thinking.delete(part.id)
          if (value?.text)
            store.recordReasoningTiming(
              run.id,
              reasoningOrdinal++,
              Math.max(0, Math.round(performance.now() - value.start)),
              value.text
            )
        }

        if (part.type === 'tool-approval-request' && !part.isAutomatic)
          requests.push({
            id: part.approvalId,
            toolCallId: part.toolCall.toolCallId,
            tool: part.toolCall.toolName,
            input: part.toolCall.input,
          })
        if (part.type === 'error') {
          const cause = recoveryCause(part.error)
          if (streamOpened && cause === 'unknown') observedFailure = 'provider_stream_interrupted'
          throw part.error
        }
        if (part.type === 'tool-call' && part.invalid) {
          invalidToolCalls.add(part.toolCallId)
          store.recordRecovery(run.id, {
            cause: 'tool_input',
            strategy: 'replan',
            outcome: 'reported',
            tool: part.toolName.slice(0, 64),
          })
        }
        if (part.type === 'tool-error' && !invalidToolCalls.has(part.toolCallId))
          reportToolFailure(store, run, part.error, part.toolName)
        if (part.type === 'tool-result') {
          const value = part.output
          if (
            part.toolName === 'project_command' &&
            value &&
            typeof value === 'object' &&
            'exitCode' in value &&
            typeof value.exitCode === 'number' &&
            value.exitCode !== 0
          )
            store.recordRecovery(run.id, {
              cause: 'tool_error',
              strategy: 'replan',
              outcome: 'reported',
              tool: 'project_command',
            })
          if (
            part.toolName === 'delegate' &&
            Array.isArray(value) &&
            value.some(
              (v) => v && typeof v === 'object' && 'status' in v && v.status !== 'completed'
            )
          )
            store.recordRecovery(run.id, {
              cause: 'child_failed',
              strategy: 'replan',
              outcome: 'reported',
              tool: 'delegate',
            })
        }
        if (part.type === 'abort') throw Error('模型运行中断')
        if (part.type === 'source') {
          if (part.sourceType === 'url') {
            const item = source({ url: part.url, title: (part.title || part.url).slice(0, 500) })
            if (item) recordSource(item)
          }
          continue
        }
        if (part.type === 'tool-result' && ['web_search', 'web_fetch'].includes(part.toolName)) {
          const output = part.output as
            | { sources?: unknown[]; url?: unknown; title?: unknown }
            | undefined
          if (Array.isArray(output?.sources))
            for (const raw of output.sources) {
              const item = source(raw)
              if (item) recordSource(item)
            }
          if (output?.url && output?.title) {
            const item = source({ url: output.url, title: output.title })
            if (item) recordSource(item)
          }
        }
        if (
          segment &&
          'id' in part &&
          (part.type.startsWith('text-') || part.type.startsWith('reasoning-'))
        )
          emit({ ...part, id: segment + ':' + part.id })
        else emit(part)
      }
      const messages = [...run.messages, ...(await result.responseMessages)]
      if (requests.length) {
        for (const request of requests) {
          const preview = workspaceWritePreview(guarded[request.tool])
          if (preview) request.fileProposal = await preview(request.input).catch(() => null)
        }
        // 审批消息必须和审批记录同一事务保存；取消时不能写孤立的待批准消息。
        await settleGit()
        active.throwIfAborted()
        store.waiting(run, messages, requests)
        notifyFinish(emittedFinish)
        return { status: 'awaiting' }
      }
      const finishReason = await result.finishReason
      truncated = finishReason === 'length'
      // SDK v7 的 responseMessages 包含恢复审批时先执行的工具结果，单步
      // checkpoint 可能不含这些 initialResponseMessages。续写必须冻结完整可信结果，
      // 否则加入续写用户消息会形成缺失工具结果的无效历史。
      if (truncated) {
        finalCheckpoint = messages
        const generated = messages.slice(run.messages.length)
        const generatedResults = new Set(
          generated.flatMap((m) =>
            Array.isArray(m.content)
              ? m.content.flatMap((p) => (p.type === 'tool-result' ? [p.toolCallId] : []))
              : []
          )
        )
        const unexecuted = [...localToolCalls].filter(
          (id) =>
            !actualToolResults.has(id) && (invalidToolCalls.has(id) || !generatedResults.has(id))
        )
        const prepared = store.prepareLengthContinuation(
          run,
          messages,
          unexecuted,
          !emittedText || unexecuted.length > 0
        )
        unsafeLength = !prepared
        if (prepared) {
          finalCheckpoint = prepared.messages
          if (blocked) throw blocked
          active.throwIfAborted()
          // Anthropic 将上下文窗口耗尽和输出 token 上限都规范化为 length。
          // 已明确上下文不足时不能自动追加更长输入。保留 length 安全检查点，
          // 以 budget-context 提示人工处理；显式恢复仍沿用仅回答、不重放工具的路径。
          if (providerFinishReason === 'model_context_window_exceeded') {
            failedFinish = emittedFinish
            throw new BudgetError(
              '供应商报告上下文窗口已耗尽；请调整可用窗口后恢复，或放弃后缩短/安全压缩上下文。',
              'budget-context'
            )
          }
          const used = remaining()
          const projected = prepareContext(
            store,
            { ...run, messages: prepared.messages },
            prepared.mode === 'replan' &&
              !plain &&
              !options.child &&
              canReadContext(env.policy, env.harness?.env, allowedTools),
            !options.child
          )
          // 仅预判明确不可发送的续接，真正的完整 SDK 输入仍在 admission 处复核。
          if (contextChars(projected) > budget) throw new ContextLimitError()
          const input =
            estimatedContextTokens(projected) + (prepared.mode === 'replan' ? promptOverhead : 0)
          if (
            input >= limits.tokens - used.tokens ||
            (config.window !== null && input >= config.window)
          )
            throw new BudgetError(
              '剩余 Token 预算或已知上下文窗口不足，无法安全续接。',
              config.window !== null && input >= config.window ? 'budget-context' : 'budget-tokens'
            )
          const next =
            !nativeAllowed || prepared.mode === 'answer'
              ? store.autoContinue(run, prepared)
              : undefined
          if (next) {
            run = next
            truncated = false
            finalCheckpoint = undefined
            segment++
            // 只在事务确认实际续接后通知传输层；通知不参与执行所有权。
            if (options.onAutoContinuation) {
              const count = store.autoContinuationCount(run.id)
              try {
                options.onAutoContinuation(count)
              } catch {
                /* 通知失败不影响已持久的执行 */
              }
            }
            continue
          }
        }
      }
      if (finishReason !== 'stop') {
        failedFinish = emittedFinish
        remaining()
        if (finishReason === 'error' || finishReason === 'other')
          observedFailure ??=
            streamOpened && !providerFinishSeen ? 'provider_stream_interrupted' : 'provider_error'
        throw Error('执行预算或模型未正常结束')
      }
      active.throwIfAborted()
      const verification = store.verification(run.id)
      if (
        continuing &&
        verification.status === 'unconfigured' &&
        store.plan(run.id).some((item) => !['succeeded', 'skipped'].includes(item.status))
      ) {
        finalCheckpoint = messages
        await settleGit()
        active.throwIfAborted()
        store.pause(run, 'continuation-review', messages, {
          cause: 'verification',
          strategy: 'escalate',
          outcome: 'blocked',
        })
        notifyFinish(emittedFinish)
        return {
          status: 'paused',
          message: '执行计划仍有未完成事项；安全续写不会重放工具，请核实后放弃并开启新任务。',
        }
      }
      if (verification.status !== 'unconfigured') {
        if (
          continuing
            ? plain ||
              (allowedTools && !allowedTools.includes('update_plan')) ||
              registeredPermission('update_plan', env.policy) !== 'allow'
            : permission('update_plan', guarded, env.policy) !== 'allow'
        )
          throw Error('验收权限已变化')
        // 结束前再次检查真实文件/产物及命令事实，禁止旧通过结果掩盖后续变化。
        const finalVerification = await verifyConditions(
          store,
          run,
          env,
          allowedTools,
          active,
          undefined,
          true,
          onVerification
        )
        if (finalVerification.status !== 'passed') {
          finalCheckpoint = messages
          await settleGit()
          active.throwIfAborted()
          store.pause(run, 'verification', messages, {
            cause: 'verification',
            strategy: 'replan',
            outcome: 'blocked',
          })
          notifyFinish(emittedFinish)
          return { status: 'paused', message: '任务验收尚未全部通过，请查看运行详情并恢复或放弃。' }
        }
      }
      let verifiedDelivery = false
      if (!plain && !options.child) {
        const requirement = store.deliveryRequirement(run)
        const unfinished = store
          .plan(run.id)
          .some((item) => !['succeeded', 'skipped'].includes(item.status))
        // 已授权不等于实际注册原生搜索；不支持原生搜索的兼容接口不因此阻断安全补救。
        const externalProviderTools =
          !!native ||
          !!dashScopeSearch ||
          Object.values(tools).some((tool) => tool.type === 'provider')
        const available = deliveryToolsAvailable(
          requirement,
          guarded,
          env,
          allowedTools,
          !!native || !!dashScopeSearch
        )
        let delivery = requirement
          ? await (async () => {
              onVerification(true)
              try {
                return await checkDelivery(
                  store,
                  run,
                  messages,
                  requirement,
                  env,
                  allowedTools,
                  active
                )
              } finally {
                onVerification(false)
              }
            })()
          : undefined
        if (delivery && delivery.outcome !== 'verified' && !available)
          delivery = { ...delivery, outcome: 'blocked' }
        if (delivery) store.recordDelivery(run, delivery)
        verifiedDelivery = delivery?.outcome === 'verified' && delivery.kind !== 'source'
        if (unfinished || (delivery && delivery.outcome !== 'verified')) {
          finalCheckpoint = messages
          active.throwIfAborted()
          const reason =
            delivery?.outcome === 'blocked'
              ? 'delivery-blocked'
              : delivery && delivery.outcome !== 'verified'
                ? 'delivery-missing'
                : 'completion-review'
          if (
            !continuing &&
            !externalProviderTools &&
            available &&
            (!unfinished || permission('update_plan', guarded, env.policy) !== 'deny')
          ) {
            // 同一 Run 的剩余预算/真实 provider 许可继续生效，不重新开启任务。
            const used = remaining()
            const projected = prepareContext(
              store,
              { ...run, messages },
              canReadContext(env.policy, env.harness?.env, allowedTools),
              !options.child
            )
            if (contextChars(projected) > budget) throw new ContextLimitError()
            const input = estimatedContextTokens(projected) + promptOverhead
            if (
              input >= limits.tokens - used.tokens ||
              (config.window !== null && input >= config.window)
            )
              throw new BudgetError(
                '剩余预算不足，无法安全补救。',
                config.window !== null && input >= config.window
                  ? 'budget-context'
                  : 'budget-tokens'
              )
            const repaired = store.completionRepair(run, messages, reason)
            if (repaired) {
              run = repaired
              finalCheckpoint = undefined
              segment++
              observe('repair')
              continue
            }
          }
          await settleGit()
          active.throwIfAborted()
          store.pause(run, reason, messages, {
            cause: 'verification',
            strategy: 'escalate',
            outcome: 'blocked',
          })
          notifyFinish(emittedFinish)
          return {
            status: 'paused',
            message:
              reason === 'delivery-blocked'
                ? '当前工具或权限不足，未能验证实际交付；请检查能力后恢复或放弃。'
                : reason === 'delivery-missing'
                  ? '未确认本轮实际交付，安全补救不可再执行；请核实后恢复或放弃。'
                  : '执行计划仍有未完成事项，请核实后恢复或放弃。',
          }
        }
      }
      observe('settling')
      // SDK 完整消息链、真实本地执行、审批及现有验收均已结束，才有资格提交 Run。
      if (
        executing.size ||
        !validateModelMessages({ messages, allowTrailingPendingToolCalls: false }).valid
      )
        throw Error('仍有未完成的工具或无法核实的消息链')
      finalCheckpoint = messages
      // 同一 Run 的有效回答可跨工具循环、恢复与续写；不能用以前的用户轮次、
      // 推理、空白文字或模型自述之外的未核实副作用假装实际交付。
      const hasAnswer = messages
        .slice(store.deliveryUserIndex(run.id) + 1)
        .some(
          (message) =>
            message.role === 'assistant' &&
            (typeof message.content === 'string'
              ? !!message.content.trim()
              : message.content.some((part) => part.type === 'text' && !!part.text.trim()))
        )
      if (!hasAnswer && !verifiedDelivery) {
        await settleGit()
        active.throwIfAborted()
        store.pause(run, 'model_output', messages, {
          cause: 'model_output',
          strategy: 'escalate',
          outcome: 'blocked',
        })
        notifyFinish(emittedFinish)
        return {
          status: 'paused',
          message: '模型没有返回可见回答或已验证的实际交付；请核实后恢复或放弃。',
        }
      }
      await settleGit()
      active.throwIfAborted()
      // 同步工作后定时器可能尚未回调；完成前再核实原累计时钟，不重置预算。
      if (store.runBudget(run.id).elapsed >= timeout)
        throw new BudgetError('累计运行时间已耗尽；请放弃任务或调整明确预算后恢复。', 'budget-time')
      store.complete(run, messages)
      notifyFinish(emittedFinish)
      return { status: 'completed' }
    }
  } catch (error) {
    // CLI/子任务已有外层累计截止信号；它不是用户主动按停止。
    const outerDeadline =
      signal?.aborted &&
      signal.reason instanceof DOMException &&
      signal.reason.name === 'TimeoutError'
    const userCancelled = signal?.aborted && !outerDeadline
    const failure =
      blocked ??
      (deadline.signal.aborted || outerDeadline
        ? new BudgetError('累计运行时间已耗尽；请放弃任务或调整明确预算后恢复。', 'budget-time')
        : error)
    const cause: RecoveryCause = userCancelled
      ? 'cancelled'
      : failure instanceof BudgetError && failure.reason === 'budget-time'
        ? 'run_deadline'
        : failure instanceof BudgetError || truncated
          ? 'budget'
          : (observedFailure ?? recoveryCause(error))
    const pause = providerPauseReasonSchema.safeParse(cause)
    const reason = pause.success ? pause.data : undefined
    // 失败时也只观察本次仍持有的 Git 状态，不因收尾失败掩盖原始错误。
    await settleGit().catch(() => {})
    store.pause(
      run,
      unsafeLength
        ? 'length-unsafe'
        : truncated
          ? 'length'
          : userCancelled
            ? 'cancelled'
            : failure instanceof BudgetError
              ? failure.reason
              : failure instanceof ContextLimitError
                ? 'budget-context'
                : reason,
      finalCheckpoint,
      {
        cause,
        strategy: 'escalate',
        outcome: 'blocked',
      },
      failure instanceof BudgetError
        ? failure.reason
        : failure instanceof ContextLimitError
          ? 'budget-context'
          : undefined
    )
    notifyFinish(failedFinish)
    if (store.state(run.session).status === 'reconcile')
      return {
        status: 'reconcile',
        message: unsafeLength
          ? '截断的工具消息或执行结果无法安全确认，不会继续，请人工核实后放弃。'
          : '外部工具结果不确定，不会自动重试，请人工核实后放弃。',
      }
    return {
      status: 'paused',
      message: userCancelled
        ? '运行已停止，可恢复或放弃。'
        : failure instanceof BudgetError
          ? failure.message
          : truncated
            ? `输出已达到模型本次长度限制（请求预算：${limits.output ?? 'SDK / 供应商默认'}），可继续生成。`
            : failure instanceof ContextLimitError
              ? failure.message
              : reason
                ? failureMessage(reason)
                : '运行已暂停，请检查模型、配置或执行预算，再恢复或放弃。',
    }
  } finally {
    clearTimeout(deadlineTimer)
    // run:end 是完成后通知，不是任务执行或验收。只限制等待/后续 hook，无法强杀可信宿主 JS。
    if (env.harness) {
      try {
        store.auditPluginEnd(run, env.harness.extensions.auditPlugins())
      } catch {
        console.warn('声明式插件本地审计写入失败；不影响已提交运行结果')
      }
      const row = store.db
        .prepare('SELECT status FROM chat_runs WHERE id=? AND attempts=?')
        .get(run.id, run.attempts)
      const actual = String(row?.status)
      if (['completed', 'awaiting', 'paused', 'reconcile'].includes(actual))
        void env.harness.extensions
          .emit(
            'run:end',
            {
              session: run.session,
              run: run.id,
              attempt: run.attempts,
              status: actual === 'completed' ? 'idle' : actual,
            },
            AbortSignal.timeout(1000)
          )
          .catch(() => {
            console.warn('运行结束扩展通知失败或超时；不影响已持久化的运行结果。')
          })
    }
  }
}
