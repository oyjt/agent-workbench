import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { createModel, readConfig } from '../providers/index.ts'
import { AgentRuntime } from '../runtime/index.ts'

try {
  const config = readConfig()
  const runtime = new AgentRuntime(createModel(config))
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
        if (event.type === 'error') stdout.write('\n' + event.message)
      }, controller.signal)
      controller = undefined
      stdout.write('\n')
    }
  } finally {
    rl.close()
  }
} catch {
  console.error('启动失败，请检查 .env 配置（参考 .env.example）')
  process.exitCode = 1
}
