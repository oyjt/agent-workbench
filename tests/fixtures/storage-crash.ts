import { appendFileSync } from 'node:fs'
import { AppStore } from '@agent-workbench/core/storage/index'
const [, , path, marker] = process.argv
const store = new AppStore(path)
store.ensureSession('crash', 'scope')
const run = store.start('crash', '执行模拟外部变更')
store.claimEffect(run.id, 'effect', 'mcp_mock_effect', { value: 'x' })
appendFileSync(marker, 'effect\n')
// 模拟执行完成但结果尚未记账时进程意外退出。
process.exit(0)
