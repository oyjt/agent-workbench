import { streamText, type LanguageModel, type ModelMessage } from 'ai'

export type RunEvent =
  | { type: 'text'; text: string }
  | { type: 'done' }
  | { type: 'error'; message: string }

export class AgentRuntime {
  readonly model: LanguageModel
  #messages: ModelMessage[] = []
  #running = false

  constructor(model: LanguageModel) {
    this.model = model
  }

  get messages(): readonly ModelMessage[] {
    return structuredClone(this.#messages)
  }

  async run(input: string, emit: (event: RunEvent) => void, signal?: AbortSignal): Promise<void> {
    if (this.#running) throw new Error('当前会话正在运行')
    if (!input.trim() || input.length > 32_000) throw new Error('输入为空或过长')
    this.#running = true
    try {
      const messages: ModelMessage[] = [...this.#messages, { role: 'user', content: input }]
      const result = streamText({
        model: this.model,
        system: '你是 Agent Workbench 中的助手。请根据用户的实际需求回答，不虚构工具执行结果。',
        messages,
        abortSignal: signal,
        maxRetries: 0,
      })
      for await (const part of result.fullStream) {
        if (part.type === 'error') throw part.error
        if (part.type === 'abort') throw new Error('运行已取消')
        if (part.type === 'text-delta') emit({ type: 'text', text: part.text })
      }
      signal?.throwIfAborted()
      this.#messages = [...messages, ...(await result.response).messages]
      emit({ type: 'done' })
    } catch {
      emit({ type: 'error', message: signal?.aborted ? '运行已取消' : '模型请求失败，请检查配置或服务状态' })
    } finally {
      this.#running = false
    }
  }
}
