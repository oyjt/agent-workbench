import { randomUUID } from 'node:crypto'
import { tool, type LanguageModel, type ToolSet } from 'ai'
import { z } from 'zod'
import { configuredPreset } from '../presets/index.ts'
import { runLimits } from './limits.ts'
import { permission } from '../policy/index.ts'
import type { AppStore, ChatRun } from '../storage/index.ts'
import { streamChat, type Environment } from './chat.ts'

const readonlyTools = new Set([
  'current_time',
  'load_skill',
  'list_files',
  'read_file',
  'search_files',
  'glob_files',
  'git_status',
  'git_diff',
  'read_project_rules',
])
/** 子 Agent 只读、单层、独立会话，显式任务输入，不继承父历史或外部工具。 */
export function delegateTool(
  store: AppStore,
  run: ChatRun,
  model: LanguageModel,
  env: Environment,
  budget: number,
  limits = runLimits(env.harness?.env)
) {
  return tool({
    description:
      '经用户批准，最多委派两个独立只读研究子任务（同模型，追加模型费用）；不修改文件、不执行命令或递归委派。',
    inputSchema: z
      .object({ tasks: z.array(z.string().trim().min(1).max(4000)).min(1).max(2) })
      .strict(),
    execute: async ({ tasks }, options) => {
      if (tasks.length + store.childCount(run.id) > 2)
        return { status: 'rejected', message: '每次任务累计最多两个子 Agent' }
      const tools: ToolSet = Object.fromEntries(
        Object.entries(env.tools).filter(
          ([name]) => readonlyTools.has(name) && permission(name, env.tools, env.policy) === 'allow'
        )
      )
      const childEnv: Environment = {
        tools,
        policy: env.policy,
        allowedTools:
          env.allowedTools ?? (env.harness ? configuredPreset(env.harness.env).tools : undefined),
        close: async () => {},
      }
      const children = tasks.map((task) => {
        const session = randomUUID()
        store.ensureSession(session, 'child:' + run.id)
        store.attachChild(run.id, session)
        return {
          session,
          run: store.start(
            session,
            '独立只读子任务。仅完成本任务，返回简洁事实、证据及未解决问题，不执行外部变更。\n' +
              task
          ),
        }
      })
      return await Promise.all(
        children.map(async (child) => {
          const signal = AbortSignal.any([
            AbortSignal.timeout(60_000),
            ...(options.abortSignal ? [options.abortSignal] : []),
          ])
          const result = await streamChat(
            store,
            child.run,
            model,
            childEnv,
            Math.min(budget, 32000),
            () => {},
            signal,
            { child: true, limits }
          )
          if (result.status !== 'completed') {
            store.abandon(child.session)
            return {
              session: child.session,
              run: child.run.id,
              status: result.status,
              message: '子任务未完成；不会自动重试',
            }
          }
          const text = store
            .history(child.session)
            .filter((m) => m.role === 'assistant')
            .flatMap((m) =>
              typeof m.content === 'string'
                ? [m.content]
                : m.content.flatMap((p) => (p.type === 'text' ? [p.text] : []))
            )
            .join('\n')
            .slice(-4000)
          return { session: child.session, run: child.run.id, status: 'completed', text }
        })
      )
    },
  })
}
