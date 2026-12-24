import { createInterface } from 'node:readline'
import { stdin, stdout } from 'node:process'
import { parseArgs } from 'node:util'
import type { ModelMessage } from 'ai'
import { loadConfig } from '../config/index.ts'
import { createModel } from '../providers/index.ts'
import { createBasicAgent } from '../agent/index.ts'

const help = 'Agent Workbench\n用法：pnpm chat [--prompt "问题"]\n交互命令：/exit 退出 · /new 清空本次内存会话'

async function main() {
  const { values } = parseArgs({ options: { prompt: { type: 'string' }, help: { type: 'boolean', short: 'h' } } })
  if (values.help) { console.log(help); return }
  const config = loadConfig()
  const agent = createBasicAgent(createModel(config))
  let history: ModelMessage[] = []
  let active: AbortController | undefined

  async function run(input: string) {
    if (!input.trim() || input.length > 32_000) {
      console.error('请输入 1–32000 字符的消息')
      return false
    }
    active = new AbortController()
    const messages: ModelMessage[] = [...history, { role: 'user', content: input }]
    stdout.write('助手：')
    try {
      const result = await agent.stream({ messages, abortSignal: active.signal, timeout: 180_000 })
      // 官方 SDK stream 包含文本、工具调用/结果、取消与错误。
      for await (const part of result.stream) {
        if (part.type === 'text-delta') stdout.write(part.text)
        if (part.type === 'tool-call') stdout.write('\n[工具] ' + part.toolName + '\n')
        if (part.type === 'tool-result') stdout.write('[结果] ' + JSON.stringify(part.output) + '\n')
        if (part.type === 'tool-error' || part.type === 'tool-output-denied') stdout.write('[工具未成功]\n')
        if (part.type === 'error' || part.type === 'abort') throw Error('运行中断')
      }
      if (active.signal.aborted || await result.finishReason !== 'stop') throw Error('模型未正常结束')
      history = [...messages, ...await result.responseMessages]
      stdout.write('\n')
      return true
    } catch {
      stdout.write(active.signal.aborted ? '\n已取消。\n' : '\n请求未完成，请检查模型配置、服务状态或执行预算。\n')
      return false
    } finally { active = undefined }
  }

  if (values.prompt !== undefined) {
    const abort = () => active?.abort()
    process.once('SIGINT', abort)
    try { if (!await run(values.prompt)) process.exitCode = 1 }
    finally { process.removeListener('SIGINT', abort) }
    return
  }

  const rl = createInterface({ input: stdin, output: stdout, terminal: stdin.isTTY })
  rl.on('SIGINT', () => active ? active.abort() : rl.close())
  console.log(`Agent Workbench · ${config.provider}/${config.model}\n${help.split('\n').at(-1)}`)
  stdout.write('你：')
  try {
    for await (const input of rl) {
      if (input.trim() === '/exit') break
      if (input.trim() === '/new') { history = []; console.log('已清空本次内存会话。') }
      else if (input.trim()) await run(input)
      stdout.write('你：')
    }
  } finally { rl.close() }
}

main().catch(error => {
  console.error(error instanceof Error && error.message.startsWith('配置无效：') ? error.message : '启动失败，请检查 .env 配置或命令参数（pnpm chat --help）。')
  process.exitCode = 1
})
