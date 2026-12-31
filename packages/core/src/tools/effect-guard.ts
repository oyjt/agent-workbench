import type { ToolSet } from 'ai'
import type { AppStore } from '../storage/index.ts'
import { permission, type Policy } from '../policy/index.ts'
import { workspaceWritePreview } from '../workspace/file-changes.ts'
import { isPublicWebRead } from './public-web-read.ts'

export function guardedTools(
  tools: ToolSet,
  store: AppStore,
  run: string,
  policy: Policy,
  abort: AbortController
): ToolSet {
  const guarded: ToolSet = {}
  for (const [name, definition] of Object.entries(tools)) {
    const execute = definition.execute
    if (!execute) {
      guarded[name] = definition
      continue
    }
    if (
      [
        'current_time',
        'artifact_list',
        'artifact_read',
        'load_skill',
        'read_skill_resource',
        'read_context',
        'search_memory',
        'search_tools',
        'update_plan',
        'list_files',
        'read_file',
        'search_files',
        'glob_files',
        'git_status',
        'git_diff',
        'git_log',
        'git_branch',
        'git_show',
        'read_project_rules',
        'project_tests',
        'job_status',
        'ask_user',
      ].includes(name) ||
      isPublicWebRead(name, definition)
    ) {
      guarded[name] = {
        ...definition,
        execute: async (input, options) => {
          if (permission(name, tools, policy, input) === 'deny') throw Error('当前权限已禁止工具')
          options.abortSignal?.throwIfAborted()
          return await execute(input, options)
        },
      }
      continue
    }
    guarded[name] = {
      ...definition,
      execute: async (input, options) => {
        // 续跑 SDK 批准历史时防止当前策略拒绝的工具被旧批准绕过。
        if (permission(name, tools, policy, input) === 'deny') throw Error('当前权限已禁止工具')
        options.abortSignal?.throwIfAborted()
        const preview = workspaceWritePreview(definition)
        if (preview) {
          const cached = store.cachedFileEffect(run, options.toolCallId, name, input)
          if (cached) return cached.output
          const proposal = await preview(input).catch(() => null)
          options.abortSignal?.throwIfAborted()
          if (!store.verifyFileApproval(run, options.toolCallId, name, input, proposal)) {
            abort.abort()
            throw Error('拟议文件版本已变化或审批不匹配，必须拒绝旧审批并重新请求')
          }
        }
        const claim = store.claimEffect(run, options.toolCallId, name, input)
        if (claim.kind === 'cached') return claim.output
        if (claim.kind === 'blocked') {
          abort.abort()
          throw Error('工具执行结果不确定，请人工核实')
        }
        try {
          const result = await execute(input, options)
          if (
            result &&
            typeof result === 'object' &&
            (('isError' in result && result.isError === true) || Symbol.asyncIterator in result)
          )
            throw Error('外部工具未返回确定结果')
          options.abortSignal?.throwIfAborted()
          store.finishEffect(run, options.toolCallId, result, !!preview)
          return result
        } catch (error) {
          store.uncertainEffect(run, options.toolCallId)
          abort.abort()
          throw error
        }
      },
    }
  }
  return guarded
}
