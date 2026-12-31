import { resolveSkillCommand, type SkillReference } from '@agent-workbench/protocol/search'
import { prepareUserContent } from '@agent-workbench/core/agent/attachments'
import { loadContextSettings, saveContextSettings } from '@agent-workbench/core/config/context'
import { metricConfig } from '@agent-workbench/core/agent/metrics'
import {
  contextNoReduction,
  contextNextStep,
  contextProjectionDescription,
} from '@agent-workbench/protocol/context'
import {
  compactSession,
  canReadContext,
  inspectContextProjection,
  resetContextProjection,
} from '@agent-workbench/core/agent/context-snapshot'
import { createInterface } from 'node:readline'
import { stdin, stdout } from 'node:process'
import { parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'
import { questionSchema, validateAnswer } from '@agent-workbench/protocol/question'
import type { TextStreamPart, ToolSet } from 'ai'
import {
  resolveProfile,
  profileEnvironment,
  publicProfile,
  loadProfiles,
} from '@agent-workbench/core/config/index'
import { resolveWorkspace, workspaceEnvironment } from '@agent-workbench/core/config/workspaces'
import { createModel } from '@agent-workbench/core/providers/index'
import {
  configuredPreset,
  loadPresetSettings,
  resolvePreset,
} from '@agent-workbench/core/presets/index'
import { ManagedInstallations } from '@agent-workbench/core/config/managed-tools'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { McpStartup } from '@agent-workbench/core/mcp/index'
import { streamChat, contextForTurn } from '@agent-workbench/core/agent/chat'
import { runLimits } from '@agent-workbench/core/agent/limits'
import { contextBudget } from '@agent-workbench/core/agent/context'
import { openStore, type Approval } from '@agent-workbench/core/storage/index'
import { actualUser } from '@agent-workbench/core/storage/history-projection'
import { sessionScope, modelBinding } from '@agent-workbench/core/storage/scope'

const help =
  'Agent Workbench\n用法：pnpm chat [--session ID] [--profile ID] [--workspace ID] [--prompt "问题" | --resume | --history]\n交互命令：/exit 退出 · /new 新会话 · /history 历史 · /usage 用量 · /models 模型 · /plan 计划 · /runs 运行 · /jobs 后台任务 · /cancel-job ID 停止命令 · /compact 压缩 · /restore-context 使用完整历史 · /auto-compact on|off 自动压缩设置 · /skill [名称 任务] 技能 · /commands 查看技能及插件命令 · /命令 任务 · /resume 恢复 · /abandon 放弃'
type Decision = (request: Approval, signal: AbortSignal) => Promise<boolean | { answer: string }>
function emit(part: TextStreamPart<ToolSet>) {
  if (part.type === 'text-delta') stdout.write(part.text.replaceAll('\x1b', ''))
  if (part.type === 'source' && part.sourceType === 'url')
    stdout.write('\n[来源] ' + part.url.replaceAll('\x1b', '') + '\n')
  if (part.type === 'tool-call') stdout.write('\n[工具] ' + part.toolName + '\n')
  if (part.type === 'tool-result')
    stdout.write('[结果] ' + (JSON.stringify(part.output) ?? '').slice(0, 8000) + '\n')
  if (part.type === 'tool-error' || part.type === 'tool-output-denied')
    stdout.write('[工具未成功]\n')
}
async function main() {
  const { values } = parseArgs({
    options: {
      prompt: { type: 'string' },
      session: { type: 'string' },
      profile: { type: 'string' },
      workspace: { type: 'string' },
      resume: { type: 'boolean' },
      history: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log(help)
    return
  }
  if (values.history) {
    const store = openStore()
    try {
      for (const message of store.history(
        values.session || process.env.AGENT_SESSION || 'default'
      )) {
        if (actualUser(message) || message.role === 'assistant') {
          const text =
            typeof message.content === 'string'
              ? message.content
              : message.content
                  .filter((p) => p.type === 'text')
                  .map((p) => p.text)
                  .join('')
          if (text) console.log(message.role + '：' + text.replaceAll('\x1b', ''))
        }
      }
    } finally {
      store.close()
    }
    return
  }
  if (values.prompt !== undefined && values.resume) throw Error('参数冲突')
  const presetEnv = { ...process.env, AGENT_PRESETS_JSON: JSON.stringify(loadPresetSettings()) }
  const workspace = resolveWorkspace(presetEnv, values.workspace),
    profile = resolveProfile(presetEnv, values.profile ?? configuredPreset(presetEnv).profile),
    runtimeEnv = profileEnvironment(workspaceEnvironment(presetEnv, workspace), profile),
    config = profile.config,
    model = createModel(config),
    budget = contextBudget(runtimeEnv.AGENT_CONTEXT_CHARS)
  const installations = await ManagedInstallations.open(runtimeEnv)
  const mcpStartup = new McpStartup(runtimeEnv.AGENT_MCP_CONFIG)
  const createEnvironment = () =>
    openEnvironment(runtimeEnv, installations.active, {
      open: (managed) => mcpStartup.runtime(managed),
    })
  let environment: Awaited<ReturnType<typeof openEnvironment>>
  try {
    environment = await createEnvironment()
  } catch (error) {
    if (!installations.disableActive()) throw error
    environment = await createEnvironment()
  }
  if (installations.activationIssue) console.warn(installations.activationIssue)
  for (const node of environment.harness.management.mcp)
    if (node.status === 'unavailable')
      console.warn('MCP ' + node.name + ' 启动不可用，未注册工具；修正后请重启。')
  let store: ReturnType<typeof openStore>
  try {
    store = openStore()
  } catch (error) {
    await environment.close()
    throw error
  }
  let session = values.session || process.env.AGENT_SESSION || 'default'
  let scope: string
  try {
    scope = await sessionScope(config, environment.tools, runtimeEnv, environment.harness?.scope)
    store.ensureSession(
      session,
      scope,
      profile.id,
      workspace.id,
      await modelBinding(config, environment.tools, runtimeEnv, environment.harness?.scope),
      resolvePreset(runtimeEnv.AGENT_PRESET).id
    )
  } catch (error) {
    await environment.close()
    store.close()
    throw error
  }
  const assertScope = async () => {
    try {
      if (
        (await sessionScope(config, environment.tools, runtimeEnv, environment.harness?.scope)) ===
        scope
      )
        return
    } catch {
      /* 不暴露配置的读取错误。 */
    }
    throw Error('执行环境配置已变化，请重启并重新确认')
  }
  let active: AbortController | undefined
  async function drive(input: string | undefined, ask?: Decision, skill?: SkillReference) {
    if (input !== undefined && !skill && /^\/(?:skill-|plugin-)/.test(input)) {
      const selected = resolveSkillCommand(environment.harness.management.commands, input)
      if (!selected) {
        console.error('命令不可用或缺少任务参数；请 /commands 查看')
        return false
      }
      skill = selected.command.skill
      input = selected.task
    }
    if (input !== undefined && (!input.trim() || input.length > 32_000)) {
      console.error('请输入 1–32000 字符的消息')
      return false
    }
    active = new AbortController()
    const signal = AbortSignal.any([
      active.signal,
      AbortSignal.timeout(runLimits(runtimeEnv).timeout),
    ])
    stdout.write('助手：')
    let claimed = false
    try {
      await assertScope()
      const context =
        input !== undefined ? await contextForTurn(store, session, environment, signal) : undefined
      const userContent =
        input !== undefined && skill
          ? await prepareUserContent(
              input,
              [],
              false,
              [],
              [],
              [await environment.harness.management.skillSnapshot(skill)]
            )
          : input
      if (input !== undefined) {
        signal.throwIfAborted()
        await assertScope()
      }
      let run =
        input === undefined
          ? store.claim(session)
          : store.start(
              session,
              userContent!,
              context,
              environment.harness.search.mode,
              { chatMode: 'agent' },
              undefined,
              loadContextSettings().autoCompact
                ? {
                    budget,
                    archiveAvailable: canReadContext(environment.policy, environment.harness?.env),
                  }
                : undefined
            )
      claimed = true
      while (true) {
        const result = await streamChat(store, run, model, environment, budget, emit, signal, {
          modelConfig: config,
        })
        if (result.status === 'completed') {
          const verification = store.verification(run.id)
          if (verification.status === 'passed')
            stdout.write('\n任务验收全部通过：' + verification.items.length + ' 项')
          else if (store.plan(run.id).length) stdout.write('\n当前任务未配置客观验收。')
          stdout.write('\n')
          return true
        }
        if (result.status !== 'awaiting') {
          stdout.write('\n' + result.message + '\n')
          if (store.state(session).budgetReason === 'budget-context') console.log(contextNextStep)
          return false
        }
        const pending = store.pending(run.id)
        for (const item of pending) {
          if (item.decision !== undefined) continue
          const decision = ask ? await ask(item, signal) : false
          signal.throwIfAborted()
          await assertScope()
          store.decide(
            session,
            item.id,
            typeof decision === 'boolean' ? decision : true,
            typeof decision === 'boolean' ? undefined : decision.answer
          )
        }
        signal.throwIfAborted()
        await assertScope()
        run = store.claim(session)
      }
    } catch (error) {
      stdout.write(
        '\n' +
          (signal.aborted
            ? input !== undefined && !claimed
              ? '准备阶段已中止，未创建新的 Run；请重试。'
              : '已取消，可恢复或放弃。'
            : error instanceof Error
              ? error.message
              : '运行失败') +
          '\n'
      )
      return false
    } finally {
      active = undefined
    }
  }
  try {
    if (environment.workspace)
      console.log(
        '真实工作区：' + environment.workspace.root + ' (' + environment.workspace.mode + ')'
      )
    if (values.prompt !== undefined || values.resume) {
      const abort = () => active?.abort()
      process.once('SIGINT', abort)
      try {
        if (!(await drive(values.prompt))) process.exitCode = 1
      } finally {
        process.removeListener('SIGINT', abort)
      }
      return
    }
    const rl = createInterface({ input: stdin, output: stdout, terminal: stdin.isTTY }),
      iterator = rl[Symbol.asyncIterator]()
    rl.on('SIGINT', () => (active ? active.abort() : rl.close()))
    const ask: Decision = async (item, signal) => {
      if (!stdin.isTTY || signal.aborted) return false
      const question = item.tool === 'ask_user' ? questionSchema.parse(item.input) : undefined
      if (question)
        stdout.write(
          '\n' +
            question.question +
            '\n' +
            question.options.map((value, i) => i + 1 + '. ' + value).join('\n') +
            '\n' +
            (question.allowCustom ? '输入选项编号或自定义回答' : '输入选项编号') +
            '（回车拒绝）：'
        )
      else
        stdout.write(
          '\n批准工具 ' + item.tool + '？参数：' + JSON.stringify(item.input) + ' [y/N] '
        )
      const abort = () => rl.close(),
        timer = setTimeout(() => {
          active?.abort()
          rl.close()
        }, 60_000)
      signal.addEventListener('abort', abort, { once: true })
      try {
        const next = await iterator.next()
        if (next.done || signal.aborted) return false
        const text = next.value.trim()
        if (!question) return text.toLowerCase() === 'y'
        if (!text) return false
        const selected = /^\d+$/.test(text) ? question.options[Number(text) - 1] : undefined
        try {
          return { answer: validateAnswer(question, selected ?? text) }
        } catch {
          return false
        }
      } finally {
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
      }
    }
    console.log(
      `Agent Workbench · ${config.provider}/${config.model} · 会话 ${session}\n${help.split('\n').at(-1)}`
    )
    if (store.state(session).status !== 'idle')
      console.log('存在未完成任务，请 /resume 或 /abandon。')
    try {
      while (true) {
        stdout.write('你：')
        const next = await iterator.next()
        if (next.done) break
        const input = next.value.trim()
        if (input === '/exit') break
        if (input === '/history') {
          for (const message of store.history(session)) {
            if (!actualUser(message) && message.role !== 'assistant') continue
            const text =
              typeof message.content === 'string'
                ? message.content
                : message.content
                    .filter((p) => p.type === 'text')
                    .map((p) => p.text)
                    .join('')
            if (text)
              console.log(
                (message.role === 'user' ? '你：' : '助手：') + text.replaceAll('\x1b', '')
              )
          }
        } else if (input === '/models') {
          console.log(
            JSON.stringify(loadProfiles(process.env).profiles.map(publicProfile), null, 2)
          )
        } else if (input === '/plan') {
          console.log(JSON.stringify(store.listRuns(session)[0]?.plan ?? [], null, 2))
        } else if (input === '/jobs') {
          console.log(JSON.stringify(store.jobs(session), null, 2))
        } else if (input.startsWith('/cancel-job ')) {
          try {
            if (!environment.jobs) throw Error()
            console.log(await environment.jobs.cancel(store, session, input.slice(12).trim()))
          } catch {
            console.log('任务无法取消或不属于当前会话')
          }
        } else if (input === '/runs') {
          console.log(JSON.stringify(store.listRuns(session), null, 2))
        } else if (input === '/usage') {
          const projection = inspectContextProjection(
            store,
            session,
            budget,
            metricConfig(runtimeEnv).window,
            canReadContext(environment.policy, environment.harness?.env),
            undefined,
            true
          )
          console.log(
            JSON.stringify(
              {
                ...store.usage(session),
                projection: { ...projection, autoCompact: loadContextSettings().autoCompact },
              },
              null,
              2
            )
          )
          console.log(
            'projection 为已提交历史本地估算，不是供应商实际 Token；不包含下一轮消息、指令和工具定义。仅允许读取归档的 Agent 路径使用工具归档投影；其他适用路径的早期长回答仅显示明确省略预览，保留原始历史。'
          )
          console.log(contextProjectionDescription(projection))
          if (
            projection.compaction !== 'candidate' ||
            projection.projectedChars > projection.charBudget
          )
            console.log(contextNextStep)
        } else if (input === '/auto-compact on' || input === '/auto-compact off') {
          const setting = saveContextSettings(process.env, { autoCompact: input.endsWith('on') })
          console.log(
            '未来新轮自动压缩' +
              (setting.autoCompact ? '已开启' : '已关闭') +
              '；不会改变当前未完成任务，也不会发模型摘要请求。'
          )
        } else if (input === '/restore-context') {
          try {
            const change = resetContextProjection(store, session)
            console.log(
              change
                ? '派生投影已撤销，原始历史与归档保留；未来请求可能超预算，自动开关未改变。'
                : '没有已保存的投影'
            )
          } catch (error) {
            console.log(error instanceof Error ? error.message : '撤销失败')
          }
        } else if (input === '/compact') {
          try {
            console.log(
              JSON.stringify(
                compactSession(
                  store,
                  session,
                  budget,
                  'manual',
                  canReadContext(environment.policy, environment.harness?.env),
                  true
                ) ?? {
                  message: contextNoReduction + contextNextStep,
                },
                null,
                2
              )
            )
          } catch (e) {
            console.log(e instanceof Error ? e.message : '压缩失败')
          }
        } else if (input === '/abandon') {
          try {
            store.abandon(session)
            console.log('已放弃。已执行的外部操作不会撤销。')
          } catch {
            console.log('任务正在运行，不能放弃。')
          }
        } else if (input === '/new') {
          if (store.state(session).status !== 'idle') {
            console.log('请先恢复或放弃未完成任务。')
            continue
          }
          await assertScope()
          await environment.close()
          environment = await createEnvironment()
          scope = await sessionScope(
            config,
            environment.tools,
            runtimeEnv,
            environment.harness?.scope
          )
          session = randomUUID()
          store.ensureSession(
            session,
            scope,
            profile.id,
            workspace.id,
            await modelBinding(config, environment.tools, runtimeEnv, environment.harness?.scope),
            resolvePreset(runtimeEnv.AGENT_PRESET).id
          )
          console.log('新会话：' + session)
        } else if (input === '/commands') {
          for (const command of environment.harness.management.commands)
            console.log('/' + command.id + ' 任务 · ' + command.description.replaceAll('\x1b', ''))
        } else if (input === '/skill') {
          for (const skill of environment.harness.management.skills.filter(
            (s) => s.valid && s.digest
          ))
            console.log(skill.name + ' ' + skill.digest + ' ' + (skill.description ?? ''))
        } else if (input.startsWith('/skill ')) {
          const match = input.match(/^\/skill\s+([a-z0-9_-]+)\s+([\s\S]+)$/)
          const selected = environment.harness.management.skills.find(
            (s) => s.valid && s.name === match?.[1] && s.digest
          )
          if (!selected?.digest || !match)
            console.error('请先 /skill 查看技能，再 /skill 名称 任务')
          else await drive(match[2], ask, { name: selected.name, digest: selected.digest })
        } else if (input === '/resume') await drive(undefined, ask)
        else if (
          input.startsWith('/') &&
          environment.harness?.extensions.commands.has(input.split(/\s+/)[0].slice(1))
        ) {
          const [command, ...args] = input.split(/\s+/)
          try {
            await assertScope()
            if (store.state(session).status !== 'idle') throw Error('请先处理当前未完成任务')
            console.log(
              await environment.harness.extensions.commands.get(command.slice(1))!(args.join(' '), {
                session,
              })
            )
          } catch {
            console.log('扩展命令执行失败')
          }
        } else if (input) await drive(input, ask)
      }
    } finally {
      rl.close()
    }
  } finally {
    await environment.close()
    store.close()
  }
}
main().catch((error) => {
  console.error(
    error instanceof Error && error.message.startsWith('配置无效：')
      ? error.message
      : '启动失败，请检查配置、会话 ID 或命令参数（pnpm chat --help）。'
  )
  process.exitCode = 1
})
