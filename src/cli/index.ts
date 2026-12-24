import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { createModel, readConfig } from '../providers/index.ts'
import { createHarness } from '../harness/index.ts'
import { AgentRuntime, type RunEvent, type RunOptions } from '../runtime/index.ts'
import { openRuntimeStorage } from '../storage/runtime.ts'

try {
  const config = readConfig()
  const model = createModel(config)
  const harness = await createHarness()
  const runtime = new AgentRuntime(model, harness.tools, openRuntimeStorage(config))
  const rl = createInterface({ input: stdin, output: stdout })
  console.log(`Agent Workbench · ${config.provider}/${config.model} · 会话 ${runtime.session}\n/exit 退出 · /resume 恢复 · /abandon 放弃未完成任务 · /history 历史`)
  if (runtime.state.status !== 'idle') console.log('存在未完成任务，请使用 /resume 或 /abandon')
  let controller: AbortController | undefined
  rl.on('SIGINT', () => controller ? controller.abort() : rl.close())
  try {
    while (true) {
      const input = await rl.question('你：')
      if (input.trim() === '/exit') break
      if (!input.trim()) continue
      if (input.trim() === '/history') {
        for (const message of runtime.transcript) console.log((message.role === 'user' ? '你：' : '助手：') + message.text)
        continue
      }
      if (input.trim() === '/abandon') {
        try {
          runtime.abandon()
          console.log('已放弃未完成任务；已执行的外部操作不会撤销。')
        } catch { console.log('任务正在运行，无法放弃。') }
        continue
      }
      controller = new AbortController()
      stdout.write('助手：')
      const emit = (event: RunEvent) => {
        if (event.type === 'text') stdout.write(event.text)
        if (event.type === 'tool-start') stdout.write('\n[工具] ' + event.tool + '\n')
        if (event.type === 'tool-end') stdout.write(event.ok ? '[完成]\n' : '[未执行或失败]\n')
        if (event.type === 'error') stdout.write('\n' + event.message)
      }
      const options: RunOptions = { signal: controller.signal, approve: async (request, signal) => {
        if (!stdin.isTTY || signal.aborted) return false
        const reply = await rl.question(`\n批准工具 ${request.tool}？参数：${JSON.stringify(request.input)} [y/N] `, { signal })
        return reply.trim().toLowerCase() === 'y'
      } }
      try {
        if (input.trim() === '/resume') await runtime.resume(emit, options)
        else await runtime.run(input, emit, options)
      } catch { console.log('会话正在运行，或存在未完成任务，请先恢复或放弃。') }
      controller = undefined
      stdout.write('\n')
    }
  } finally {
    rl.close()
    runtime.close()
    await harness.close()
  }
} catch {
  console.error('启动失败，请检查 .env 配置及会话 ID（参考 .env.example）')
  process.exitCode = 1
}
