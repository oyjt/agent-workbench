import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { createModel, readConfig } from '../providers/index.ts'
import { createHarness } from '../harness/index.ts'
import { AgentRuntime } from '../runtime/index.ts'

try {
  const config = readConfig()
  const model = createModel(config)
  const harness = await createHarness()
  const runtime = new AgentRuntime(model, harness.tools)
  const rl = createInterface({ input: stdin, output: stdout })
  console.log(`Agent Workbench · ${config.provider}/${config.model}\n输入 /exit 结束会话`)
  let controller: AbortController | undefined
  rl.on('SIGINT', () => controller ? controller.abort() : rl.close())
  try {
    while (true) {
      const input = await rl.question('你：')
      if (input.trim() === '/exit') break
      if (!input.trim()) continue
      controller = new AbortController()
      stdout.write('助手：')
      await runtime.run(input, event => {
        if (event.type === 'text') stdout.write(event.text)
        if (event.type === 'tool-start') stdout.write('\n[工具] ' + event.tool + '\n')
        if (event.type === 'tool-end') stdout.write(event.ok ? '[完成]\n' : '[未执行或失败]\n')
        if (event.type === 'error') stdout.write('\n' + event.message)
      }, { signal: controller.signal, approve: async (request, signal) => {
        if (!stdin.isTTY || signal.aborted) return false
        const reply = await rl.question(`\n批准工具 ${request.tool}？参数：${JSON.stringify(request.input)} [y/N] `, { signal })
        return reply.trim().toLowerCase() === 'y'
      } })
      controller = undefined
      stdout.write('\n')
    }
  } finally {
    rl.close()
    await harness.close()
  }
} catch {
  console.error('启动失败，请检查 .env 配置（参考 .env.example）')
  process.exitCode = 1
}
