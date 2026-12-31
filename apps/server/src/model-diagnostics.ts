import { randomInt } from 'node:crypto'
import { generateText, streamText, tool, Output, isStepCount, type LanguageModelUsage } from 'ai'
import { z } from 'zod'
import {
  createModel,
  nativeSearchTool,
  dashScopeNativeSearch,
  modelReasoning,
} from '@agent-workbench/core/providers/index'
import { type ModelProfile } from '@agent-workbench/core/config/index'
import { normalizeUsage } from '@agent-workbench/core/agent/metrics'
import { recoveryCause } from '@agent-workbench/core/agent/recovery'
import {
  diagnosticProbeSchema,
  type DiagnosticProbe,
  type DiagnosticResult,
} from '@agent-workbench/protocol/api'

const imageCases = [
  [
    'red',
    'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKElEQVR4nO3NsQ0AAAzCMP5/un0CNkuZ41wybXsHAAAAAAAAAAAAxR4yw/wuPL6QkAAAAABJRU5ErkJggg==',
  ],
  [
    'blue',
    'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAJklEQVR4nO3NsQkAAAjAsP7/tF7hIASyp5pjAoFAIBAIBAKB4EmwOkv8Lm7+zY4AAAAASUVORK5CYII=',
  ],
  [
    'green',
    'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAJklEQVR4nO3NsQkAAAjAsP7/tF7hIASyp6ZbAoFAIBAIBAKB4EuwNof8LkGrxSIAAAAASUVORK5CYII=',
  ],
  [
    'yellow',
    'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKElEQVR4nO3NsQ0AAAzCMP5/mj5RNkuZ47SZtr0DAAAAAAAAAACAxw5dKvhqiYlpRgAAAABJRU5ErkJggg==',
  ],
] as const

/** 固定、无本地工具执行的真实 SDK 协议探针；未知结果不会反推成不支持。 */
export async function diagnoseModel(
  profile: ModelProfile,
  probes: DiagnosticProbe[],
  options: {
    nativeAllowed: boolean
    signal: AbortSignal
    output: number
    timeout: number
    tokens: number
  }
): Promise<DiagnosticResult> {
  const started = performance.now()
  const model = createModel(profile.config)
  const searchTool = nativeSearchTool(profile.config)
  const relaySearch = dashScopeNativeSearch(profile.config)
  const overall = AbortSignal.any([
    options.signal,
    AbortSignal.timeout(Math.min(options.timeout, 60_000)),
  ])
  const rows: DiagnosticResult['rows'] = diagnosticProbeSchema.options.map((probe) => ({
    probe,
    declaration:
      (probe === 'vision' && profile.supportsImages) ||
      (probe === 'reasoning' && profile.config.reasoning)
        ? 'declared'
        : probe === 'native-search' && (searchTool || relaySearch)
          ? 'protocol-candidate'
          : 'undeclared',
    status: 'not-run',
    detail: '未选择或未执行',
  }))
  const observations: ReturnType<typeof normalizeUsage>[] = []
  const validCount = (v: number | null): v is number =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
  let stopped: string | undefined
  let requests = 0,
    consumed = 0
  const observe = (usage: LanguageModelUsage, provider: string) => {
    const metric = normalizeUsage(usage, undefined, null, undefined, provider)
    observations.push(metric)
    // SDK 的 total 可能只包含已报告的一侧；未知消耗不得视为零。
    if (
      validCount(metric.inputTokens) &&
      validCount(metric.outputTokens) &&
      validCount(metric.totalTokens)
    )
      consumed += metric.totalTokens
    else stopped = '供应商用量未完整报告，无法安全继续诊断'
  }
  for (const row of rows) {
    const probe = row.probe
    if (probe === 'usage' || !probes.includes(probe)) continue
    if (stopped || overall.aborted || consumed >= options.tokens) {
      row.detail = stopped ?? '诊断已取消、超时或达到已报告 Token 预算'
      continue
    }
    if (probe === 'native-search' && (!options.nativeAllowed || (!searchTool && !relaySearch))) {
      row.status = 'blocked'
      row.detail = !options.nativeAllowed
        ? '当前联网设置或权限禁止测试'
        : '未注册可用的原生搜索协议'
      continue
    }
    const then = performance.now()
    const common = {
      model,
      maxRetries: 0,
      stopWhen: isStepCount(1),
      maxOutputTokens: Math.min(options.output, 512, options.tokens - consumed),
      abortSignal: AbortSignal.any([
        overall,
        AbortSignal.timeout(Math.min(options.timeout, 15_000)),
      ]),
      onWarning: () => {},
      onLanguageModelCallEnd: (event: { usage: LanguageModelUsage; provider: string }) =>
        observe(event.usage, event.provider),
    }
    let verified = false
    try {
      requests++
      switch (probe) {
        case 'connection': {
          const result = await generateText({ ...common, prompt: 'Respond with OK.' })
          verified = !!result.text.trim()
          break
        }
        case 'streaming': {
          const result = streamText({
            ...common,
            prompt: 'Reply with a short greeting.',
            onError: () => {},
          })
          let text = false,
            failed = false
          let streamError: unknown
          for await (const part of result.stream) {
            if (part.type === 'text-delta' && part.text.trim()) text = true
            if (part.type === 'error') {
              streamError = part.error
              failed = true
            } else if (part.type === 'abort') failed = true
          }
          if (failed || common.abortSignal.aborted) throw streamError ?? Error('stream')
          verified = text && ['stop', 'length'].includes(await result.finishReason)
          break
        }
        case 'tools': {
          const schema = z.object({ code: z.literal('awb-check') }).strict()
          const result = await generateText({
            ...common,
            prompt: 'Call diagnostic_echo with code awb-check. Do not write text.',
            tools: {
              diagnostic_echo: tool({
                description: '仅测试工具调用协议，没有执行器',
                inputSchema: schema,
              }),
            },
            toolChoice: { type: 'tool', toolName: 'diagnostic_echo' },
          })
          verified = result.toolCalls.some(
            (call) =>
              call.toolName === 'diagnostic_echo' &&
              !call.providerExecuted &&
              schema.safeParse(call.input).success
          )
          break
        }
        case 'reasoning': {
          const effort = profile.config.reasoning?.levels.find((level) => level !== 'none')
          const result = await generateText({
            ...common,
            ...modelReasoning(profile.config, effort),
            prompt: 'Calculate 19 × 23; give the result.',
          })
          verified = !!result.reasoningText?.trim()
          break
        }
        case 'vision': {
          const [answer, image] = imageCases[randomInt(imageCases.length)]
          const result = await generateText({
            ...common,
            messages: [
              {
                role: 'user',
                content: [
                  {
                    type: 'text',
                    text: 'What is the solid color of this image? Reply with one English color word only.',
                  },
                  { type: 'image', image: Buffer.from(image, 'base64'), mediaType: 'image/png' },
                ],
              },
            ],
          })
          verified = result.text.trim().toLowerCase() === answer
          break
        }
        case 'structured': {
          const schema = z.object({ answer: z.number().int() }).strict()
          const result = await generateText({
            ...common,
            prompt: 'Return the integer sum of 2 and 3 in an object with the field answer.',
            output: Output.object({ schema }),
          })
          verified = schema.safeParse(result.output).success && result.output.answer === 5
          break
        }
        case 'native-search': {
          const result = await generateText({
            ...common,
            prompt:
              'Use web search to find the current Node.js release information from nodejs.org, including an actual source.',
            ...(searchTool
              ? { tools: { web_search: searchTool } }
              : {
                  providerOptions: {
                    workbenchCompatible: {
                      enable_search: true,
                      search_options: { search_strategy: 'turbo', forced_search: true },
                    },
                  },
                }),
          })
          verified =
            result.sources.some((s) => s.sourceType === 'url' && /^https?:\/\//i.test(s.url)) ||
            (!!searchTool &&
              result.toolResults.some(
                (r) => r.toolName === 'web_search' && r.providerExecuted === true
              ))
          break
        }
      }
      row.status = verified ? 'verified' : 'unknown'
      row.detail = verified ? '本次请求取得所需协议证据' : '本次请求未取得足够证据，不代表不支持'
    } catch (error) {
      // 固定分类；供应商错误原文、响应正文及凭据仍不返回。
      row.status = 'error'
      const cause = recoveryCause(error)
      const denied =
        cause === 'provider_auth'
          ? '供应商认证或访问权限失败'
          : cause === 'provider_quota'
            ? '供应商余额或配额不足'
            : cause === 'provider_rate_limit'
              ? '供应商请求限流'
              : undefined
      row.detail = common.abortSignal.aborted
        ? '请求已取消或超时'
        : (denied ?? '请求失败或返回协议无效')
      if (denied || common.abortSignal.aborted) stopped = row.detail + '，停止其余诊断'
    }
    if (!stopped && observations.length !== requests)
      stopped = '供应商用量未完整报告，无法安全继续诊断'
    row.elapsedMs = Math.round(performance.now() - then)
  }
  const sum = (key: 'inputTokens' | 'outputTokens' | 'totalTokens') =>
    observations.length &&
    observations.every((v) => validCount(v[key])) &&
    observations.length === requests
      ? observations.reduce((acc, item) => acc + item[key]!, 0)
      : null
  const reportedCalls = observations.filter(
    (v) => validCount(v.inputTokens) || validCount(v.outputTokens) || validCount(v.totalTokens)
  ).length
  rows.push({
    probe: 'usage',
    declaration: 'undeclared',
    status: requests && sum('totalTokens') !== null ? 'verified' : requests ? 'unknown' : 'not-run',
    detail: reportedCalls
      ? `${reportedCalls} / ${requests} 次请求提供用量（缺失项不计为 0）`
      : requests
        ? '未取得供应商报告的用量'
        : '尚无模型请求',
  })
  return {
    profile: profile.id,
    rows,
    requests,
    elapsedMs: Math.round(performance.now() - started),
    usage: {
      reportedCalls,
      inputTokens: sum('inputTokens'),
      outputTokens: sum('outputTokens'),
      totalTokens: sum('totalTokens'),
    },
  }
}
