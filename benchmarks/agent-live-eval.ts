// 避免任何自动线上花费：此独立入口不被 Vitest/CI 执行。
import { parseArgs } from 'node:util'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveProfile, profileEnvironment } from '@agent-workbench/core/config/index'
import { loadSearchSettings } from '@agent-workbench/core/config/search'
import { createModel, nativeSearchTool } from '@agent-workbench/core/providers/index'
import { resolvePreset, allowsTool, presetPolicy } from '@agent-workbench/core/presets/index'
import { readPolicy, registeredPermission } from '@agent-workbench/core/policy/index'
import { AppStore } from '@agent-workbench/core/storage/index'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { streamChat, type Environment } from '@agent-workbench/core/agent/chat'
import { runLimits } from '@agent-workbench/core/agent/limits'
import { prepareUserContent } from '@agent-workbench/core/agent/attachments'
import { builtinTools } from '@agent-workbench/core/tools/builtin'
import { pdfFixture, docxFixture, xlsxFixture } from '../tests/fixtures/documents.ts'

const { values } = parseArgs({
  options: {
    'confirm-paid': { type: 'boolean' },
    profile: { type: 'string' },
    'native-search': { type: 'boolean' },
  },
})
if (!values['confirm-paid'] || !values.profile) {
  console.error(
    '未执行任何模型请求。真实评测可能计费；明确同意后使用 pnpm eval:live --confirm-paid --profile <已配置ID> [--native-search]。'
  )
  process.exitCode = 2
} else
  await main().catch(() => {
    console.error('真实评测启动失败，请检查已保存模型配置。未输出原始异常或凭据。')
    process.exitCode = 1
  })

async function main() {
  const profile = resolveProfile(process.env, values.profile),
    model = createModel(profile.config)
  const results: {
    case: string
    status: 'passed' | 'failed' | 'not-run'
    elapsedMs?: number
    calls?: number
    inputTokens?: number | null
    outputTokens?: number | null
    knownInputTokens?: number
    knownOutputTokens?: number
    completedCalls?: number
    inputTokenReports?: number
    outputTokenReports?: number
    reason?: string
  }[] = []
  // 不因独立评测而放宽实际配置；合成任务资源上限与全局、模型及预设限制取较小值。
  const profileEnv = profileEnvironment(process.env, profile)
  const base = runLimits(process.env),
    selected = runLimits(profileEnv)
  const limits = {
    steps: Math.min(4, base.steps, selected.steps),
    output: Math.min(256, base.output ?? Infinity, selected.output ?? Infinity),
    tokens: Math.min(8000, base.tokens, selected.tokens),
    timeout: Math.min(45000, base.timeout, selected.timeout),
  }
  const preset = resolvePreset(profileEnv.AGENT_PRESET)
  const policy = presetPolicy(preset, readPolicy(profileEnv.AGENT_PERMISSIONS))
  const search = loadSearchSettings(profileEnv)
  const dir = await mkdtemp(join(tmpdir(), 'awb-live-eval-'))
  const allows = (name: string, input?: unknown, providerExecuted = false) =>
    allowsTool(profileEnv, name) &&
    registeredPermission(name, policy, input, providerExecuted) === 'allow'
  const skip = (name: string) =>
    results.push({ case: name, status: 'not-run', reason: '现有权限或预设禁止合成工具评测' })
  const plain = (names: string[]): Environment => ({
    tools: names.includes('current_time') ? { current_time: builtinTools.current_time } : {},
    policy,
    allowedTools: names,
    close: async () => {},
  })
  const drive = async (
    store: AppStore,
    run: ReturnType<AppStore['start']>,
    environment: Environment
  ) =>
    streamChat(
      store,
      run,
      model,
      environment,
      64000,
      () => {},
      AbortSignal.timeout(limits.timeout),
      { limits, modelConfig: profile.config }
    )
  async function measure(name: string, execute: (store: AppStore) => Promise<boolean>) {
    const store = new AppStore(),
      start = performance.now()
    store.ensureSession('eval', 'synthetic-fixture')
    let passed = false
    try {
      passed = await execute(store)
    } catch {
      passed = false
    } finally {
      const usage = store.usage('eval').session
      results.push({
        case: name,
        status: passed ? 'passed' : 'failed',
        elapsedMs: Math.round(performance.now() - start),
        calls: usage.calls,
        inputTokens: usage.totals.inputTokens,
        outputTokens: usage.totals.outputTokens,
        knownInputTokens: usage.knownTotals.inputTokens,
        knownOutputTokens: usage.knownTotals.outputTokens,
        completedCalls: usage.completed,
        inputTokenReports: usage.coverage.inputTokens,
        outputTokenReports: usage.coverage.outputTokens,
      })
      store.close()
    }
  }
  try {
    if (allows('current_time'))
      await measure('tool-calling', async (store) => {
        const run = store.start(
          'eval',
          '请调用 current_time 获取实际UTC时间，再回答。',
          undefined,
          'off'
        )
        const result = await drive(store, run, plain(['current_time']))
        return (
          result.status === 'completed' &&
          store
            .usage('eval')
            .toolTimings.some((t) => t.tool === 'current_time' && t.status === 'completed')
        )
      })
    else skip('tool-calling')
    await measure('document-analysis', async (store) => {
      const content = await prepareUserContent(
        '根据三份合成测试文件，指出 XLSX 数据工作表 B2 的数值，只输出一个整数，不要解释。',
        [
          { name: 'report.pdf', data: pdfFixture().toString('base64') },
          { name: 'notes.docx', data: docxFixture().toString('base64') },
          { name: 'budget.xlsx', data: xlsxFixture().toString('base64') },
        ],
        false
      )
      const result = await drive(store, store.start('eval', content, undefined, 'off'), plain([]))
      return (
        result.status === 'completed' &&
        store.history('eval').some((m) => {
          if (m.role !== 'assistant') return false
          const text =
            typeof m.content === 'string'
              ? m.content
              : m.content
                  .filter((part) => part.type === 'text')
                  .map((part) => part.text)
                  .join('')
          return text.trim() === '42'
        })
      )
    })
    if (
      preset.tools !== 'no-external' &&
      preset.id !== 'research' &&
      allows('read_file', { path: 'math.ts' }) &&
      allowsTool(profileEnv, 'replace_text') &&
      registeredPermission('replace_text', policy, { path: 'math.ts' }) !== 'deny'
    )
      await measure('code-modification', async (store) => {
        const path = join(dir, 'math.ts'),
          before = 'export const total = 1 + 1\n',
          after = 'export const total = 2 + 2\n'
        await writeFile(path, before)
        const environment = await openEnvironment({
          AGENT_DATA_DIR: dir,
          AGENT_WORKSPACE: dir,
          AGENT_WORKSPACE_MODE: 'edit',
          AGENT_PRESET: preset.id,
          AGENT_PERMISSIONS: JSON.stringify(policy),
          AGENT_PRESETS_JSON: JSON.stringify({
            [preset.id]: { tools: ['read_file', 'replace_text'] },
          }),
        })
        try {
          const run = store.start(
            'eval',
            '请读取合成样例 math.ts 的当前版本，仅将表达式 1 + 1 改为 2 + 2。按审批流程执行。',
            undefined,
            'off'
          )
          const first = await drive(store, run, environment)
          if (first.status !== 'awaiting' || (await readFile(path, 'utf8')) !== before) return false
          const pending = store.pending(run.id)
          // 用户对真实评测的明确确认仅覆盖这一合成临时文件的确定性变更；其它请求永不批准。
          if (pending.length !== 1 || pending[0].tool !== 'replace_text') return false
          const input = pending[0].input as { path?: unknown; oldText?: unknown; newText?: unknown }
          if (input.path !== 'math.ts' || input.oldText !== '1 + 1' || input.newText !== '2 + 2')
            return false
          store.decide('eval', pending[0].id, true)
          const last = await drive(store, store.claim('eval'), environment)
          return (
            last.status === 'completed' &&
            (await readFile(path, 'utf8')) === after &&
            store.fileChanges('eval').some((f) => f.status === 'applied')
          )
        } finally {
          await environment.close()
        }
      })
    else skip('code-modification')
    if (allows('update_plan'))
      await measure('long-task-plan', async (store) => {
        const result = await drive(
          store,
          store.start(
            'eval',
            '用 update_plan 登记并完成两项合成规划任务：编号 read 核对需求；编号 verify 验证结果。两项均完成后回答。',
            undefined,
            'off'
          ),
          plain(['update_plan'])
        )
        const plan = store.listRuns('eval').at(-1)?.plan ?? []
        return (
          result.status === 'completed' &&
          ['read', 'verify'].every((id) =>
            plan.some((p) => p.id === id && p.status === 'succeeded')
          )
        )
      })
    else skip('long-task-plan')
    // 真原生联网需要另外明确选择，且全局信任配置及启动预设已有权限；不使用模型名推测成功。
    const native =
      values['native-search'] &&
      search.provider === 'native' &&
      search.mode !== 'off' &&
      preset.tools !== 'no-external' &&
      allows('web_search', undefined, true) &&
      !!nativeSearchTool(profile.config)
    if (native) {
      await measure('native-search', async (store) => {
        const env = await openEnvironment({
          AGENT_DATA_DIR: dir,
          AGENT_SEARCH_PROVIDER: 'native',
          AGENT_SEARCH_MODE: 'on',
          AGENT_PRESET: preset.id,
          AGENT_PERMISSIONS: JSON.stringify(policy),
          AGENT_PRESETS_JSON: JSON.stringify({ [preset.id]: { tools: ['web_search'] } }),
        })
        try {
          const result = await drive(
            store,
            store.start(
              'eval',
              '使用供应商原生搜索查询 SQLite 官方文档首页，并给出实际来源。',
              undefined,
              'on'
            ),
            env
          )
          return (
            result.status === 'completed' &&
            store.webSources('eval').some((group) => group.sources.length > 0)
          )
        } finally {
          await env.close()
        }
      })
    } else
      results.push({
        case: 'native-search',
        status: 'not-run',
        reason: '未显式选择、无现有授权或无可验证原生工具协议',
      })
    results.push({
      case: 'process-crash-recovery',
      status: 'not-run',
      reason: '故障与副作用重放由免费确定性子进程回归验证，不人为中断付费请求',
    })
    const checked = results.filter((r) => r.status !== 'not-run'),
      success = checked.filter((r) => r.status === 'passed').length
    console.log(
      JSON.stringify(
        {
          mode: 'real-provider-synthetic-scenarios',
          profile: profile.id,
          success,
          total: checked.length,
          successRate: checked.length ? success / checked.length : null,
          results,
        },
        null,
        2
      )
    )
    if (success !== checked.length) process.exitCode = 1
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
