// 发出一次真实本地 MCP 工具请求，但模拟其效果确认前进程退出。
import { AppStore } from '@agent-workbench/core/storage/index'
import { openMcp } from '@agent-workbench/core/mcp/index'
const [, , database, session, configuration] = process.argv
const store = new AppStore(database)
const run = store.start(session, '执行一次外部工具')
store.claimEffect(run.id, 'unknown-effect', 'mcp_switch_inspect', { query: 'effect' })
const mcp = await openMcp(configuration)
const execute = mcp.tools.mcp_switch_inspect.execute
if (!execute) throw Error('测试工具未发现')
await execute(
  { query: 'effect' },
  { toolCallId: 'unknown-effect', messages: [], context: undefined }
)
await mcp.close()
// 不调用 completeEffect；真实请求发生后，独立进程退出。
process.exit(0)
