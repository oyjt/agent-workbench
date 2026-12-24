import { appendFileSync } from 'node:fs'
import { RunStore } from '../../src/storage/store.ts'

const [, , dbPath, effectPath, mode] = process.argv
const store = new RunStore(dbPath)
store.ensureSession('session', 'scope')
const run = store.start('session', '计算 27+34', 'react')
store.beforeModel(run)
store.afterModel(run, [...run.messages, { role: 'assistant', content: [
  { type: 'tool-call', toolCallId: 'call-1', toolName: 'sum', input: { numbers: [27, 34] } },
] }], [{ id: 'call-1', tool: 'sum', input: { numbers: [27, 34] } }])
const call = store.calls(run)[0]
if (mode === 'denied') {
  const approval = store.requestApproval(run, call)
  store.decision(run, approval, false)
} else {
  store.beforeTool(run, call)
  appendFileSync(effectPath, 'executed\n')
  if (mode === 'completed') store.afterTool(run, call, { ok: true, text: '61' })
}
// 模拟未清理 owner 的进程中断。
process.exit(0)
