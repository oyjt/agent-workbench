import { safeWebErrorText } from '@agent-workbench/core/tools/public-web-read'
import { compactSession } from '@agent-workbench/core/agent/context-snapshot'
import type { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  createUIMessageStreamResponse,
  toUIMessageStream,
  type ModelMessage,
  type TextStreamPart,
  type ToolSet,
} from 'ai'
import { ManagedInstallations } from '@agent-workbench/core/config/managed-tools'
import { installationChangeSchema } from '@agent-workbench/protocol/search'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { streamChat, contextForTurn, type Environment } from '@agent-workbench/core/agent/chat'
import { parseProfiles, publicProfile, saveModelSettings } from '@agent-workbench/core/config/index'
import {
  parseWorkspaces,
  saveWorkspaceSettings,
  publicWorkspace,
} from '@agent-workbench/core/config/workspaces'
import { savePresetSettings, type PresetId } from '@agent-workbench/core/presets/index'
import { diagnoseModel } from './model-diagnostics.ts'
import { runLimits } from '@agent-workbench/core/agent/limits'
import { ExecutionCatalog } from './execution-catalog.ts'
import { createModel, supportsNativeSearch } from '@agent-workbench/core/providers/index'
import { gitReviewCount, gitReview } from '@agent-workbench/core/storage/git'
import { mountWorkbenchCenter } from './workbench-center.ts'
import { AppStore, openStore, QueuedTurnConflict } from '@agent-workbench/core/storage/index'
import {
  attachmentPayloadSchema,
  maxAttachments,
  maxTextAttachmentBytes,
  workspaceReferenceSchema,
} from '@agent-workbench/protocol/attachments'
import { readArtifactVersion } from '@agent-workbench/core/storage/artifacts'
import { artifactReferenceSchema } from '@agent-workbench/protocol/artifacts'
import {
  prepareUserContent,
  inspectUserMessage,
  type ArtifactReferenceSnapshot,
} from '@agent-workbench/core/agent/attachments'
import {
  chatModeSchema,
  diagnosticRequestSchema,
  presetIdSchema,
  presetSettingsSchema,
  reasoningEffortSchema,
  type Entry,
  type Transcript,
} from '@agent-workbench/protocol/api'
import { stableHash } from '@agent-workbench/core/agent/prompt'
import { modelReasoning } from '@agent-workbench/core/providers/index'
import { searchModeSchema, searchSettingsSchema } from '@agent-workbench/protocol/search'
import { saveSearchSettings } from '@agent-workbench/core/config/search'
import { sessionScope, modelSelectionKey } from '@agent-workbench/core/storage/scope'
import { mountArtifacts } from './artifacts.ts'
import { associateSources } from './search-history.ts'
import { historyPage, historyOutput } from './history-page.ts'

const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const inputSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('send'),
      text: z.string().trim().max(32_000),
      attachments: z.array(attachmentPayloadSchema).max(maxAttachments).optional(),
      workspaceReferences: z.array(workspaceReferenceSchema).max(maxAttachments).optional(),
      artifactReferences: z.array(artifactReferenceSchema).max(maxAttachments).optional(),
      searchMode: searchModeSchema.optional(),
      chatMode: chatModeSchema.default('agent'),
      reasoning: reasoningEffortSchema.optional(),
      expectedCompletedRun: z.uuid().optional(),
    })
    .strict()
    .refine(
      (v) =>
        !!v.text ||
        !!v.attachments?.length ||
        !!v.workspaceReferences?.length ||
        !!v.artifactReferences?.length,
      '至少输入消息、附件或文件引用'
    )
    .refine(
      (v) =>
        (v.attachments?.length ?? 0) +
          (v.workspaceReferences?.length ?? 0) +
          (v.artifactReferences?.length ?? 0) <=
        maxAttachments,
      '附件及文件引用合计最多 3 项'
    ),
  z.object({ action: z.literal('resume') }).strict(),
])

// 历史只从 SQLite 读取；仅公开模型实际返回的文本推理，不下发签名或供应商元数据。
export function visibleHistory(
  messages: ModelMessage[],
  timings = new Map<string, number>()
): Entry[] {
  let reasoningOrdinal = 0
  const approvalCalls = new Map<string, string>()
  const entries: Entry[] = messages.flatMap((message, messageIndex) => {
    if (message.role === 'user' && Array.isArray(message.content)) {
      const { text, attachments } = inspectUserMessage(message)
      return [{ role: 'user', text, attachments, messageIndex }]
    }
    if (typeof message.content === 'string')
      return message.role === 'user' || (message.role === 'assistant' && message.content.trim())
        ? [
            {
              role:
                message.role === 'user' &&
                (message.content.startsWith('[Workbench 当前运行上下文数据') ||
                  message.content.startsWith('[Workbench 续写]'))
                  ? 'context'
                  : message.role,
              text: message.content,
              messageIndex,
            },
          ]
        : []
    return message.content.flatMap((part): Entry[] => {
      if (part.type === 'text')
        return part.text.trim() ? [{ role: message.role, text: part.text, messageIndex }] : []
      if (part.type === 'reasoning' && part.text)
        return [
          {
            role: 'reasoning',
            text: part.text,
            messageIndex,
            durationMs: timings.get(reasoningOrdinal++ + ':' + stableHash(part.text)),
            reasoningState: 'done',
          },
        ]
      if (part.type === 'tool-call')
        return [
          {
            role: 'tool',
            text: '调用 ' + part.toolName,
            toolName: part.toolName,
            toolState: 'input-available',
            input: part.input,
            callId: part.toolCallId,
          },
        ]
      if (part.type === 'tool-result')
        return [
          {
            role: 'tool',
            text: '结果 ' + part.toolName,
            toolName: part.toolName,
            output: part.output,
            callId: part.toolCallId,
          },
        ]
      if (part.type === 'tool-approval-request') {
        approvalCalls.set(part.approvalId, part.toolCallId)
        return []
      }
      if (part.type === 'tool-approval-response') {
        const callId = approvalCalls.get(part.approvalId)
        return callId
          ? [
              {
                role: 'tool',
                text: '审批',
                callId,
                toolState: part.approved ? 'approval-responded' : 'output-denied',
              },
            ]
          : []
      }
      return []
    })
  })
  const merged: Entry[] = [],
    calls = new Map<string, Entry>()
  for (const entry of entries) {
    if (entry.role === 'user') calls.clear()
    if (entry.role === 'tool' && entry.callId && entry.text.startsWith('调用 ')) {
      calls.set(entry.callId, entry)
      merged.push(entry)
      continue
    }
    if (entry.role === 'tool' && entry.callId && entry.text === '审批') {
      const call = calls.get(entry.callId)
      if (call) {
        call.toolState = entry.toolState
        call.text =
          '工具 ' +
          call.toolName +
          ' · ' +
          (entry.toolState === 'output-denied' ? '已拒绝' : '审批已记录')
      }
      continue
    }
    if (entry.role === 'tool' && entry.callId && entry.text.startsWith('结果 ')) {
      const call = calls.get(entry.callId)
      if (call) {
        call.output = entry.output
        const result = entry.output as { type?: string } | null
        call.toolState = result?.type?.startsWith('error')
          ? 'output-error'
          : result?.type === 'execution-denied'
            ? 'output-denied'
            : 'output-available'
        call.text =
          '工具 ' +
          entry.text.slice(3) +
          ' · ' +
          (result?.type?.startsWith('error')
            ? '失败'
            : result?.type === 'execution-denied'
              ? '已拒绝'
              : '已完成')
        continue
      }
    }
    merged.push(entry)
  }
  return merged
}

function actualUser(message: ModelMessage) {
  return (
    message.role === 'user' &&
    !(
      typeof message.content === 'string' &&
      (message.content.startsWith('[Workbench 当前运行上下文数据') ||
        message.content.startsWith('[Workbench 续写]'))
    )
  )
}
function questionIdentity(message: ModelMessage | undefined) {
  if (message?.role !== 'user' || !actualUser(message)) return undefined
  const { text, payloads } = inspectUserMessage(message)
  return stableHash([text, payloads])
}
function responseVersions(store: AppStore, id: string) {
  const history = store.history(id),
    index = history.findLastIndex(actualUser)
  const answered = (messages: ModelMessage[], from: number) =>
    messages
      .slice(from + 1)
      .some(
        (message) =>
          message.role === 'assistant' &&
          (typeof message.content === 'string'
            ? !!message.content
            : message.content.some((part) => part.type === 'text' && !!part.text))
      )
  if (index < 0 || !answered(history, index)) return
  const question = questionIdentity(history[index])
  const origin = { session: id, messageIndex: index }
  const current = store.session(id)
  if (
    current.parentSession &&
    current.parentMessage !== undefined &&
    index === history.findIndex((message, i) => i >= current.parentMessage! && actualUser(message))
  ) {
    try {
      const parent = store.history(current.parentSession)
      if (questionIdentity(parent[current.parentMessage]) === question) {
        origin.session = current.parentSession
        origin.messageIndex = current.parentMessage
      }
    } catch {
      /* 原分支被独立删除后仍可继续使用当前会话 */
    }
  }
  const sessions = [
    origin.session,
    ...store.replyBranches(origin.session, origin.messageIndex),
  ].filter((session, i) => {
    if (i === 0) return true
    const messages = store.history(session)
    const userIndex = messages.findIndex(
      (message, j) => j >= origin.messageIndex && actualUser(message)
    )
    return (
      userIndex >= 0 &&
      questionIdentity(messages[userIndex]) === question &&
      answered(messages, userIndex)
    )
  })
  return sessions.length > 1 && sessions.includes(id) ? { sessions, origin } : undefined
}

export async function mountChat(app: Hono, store: AppStore = openStore()) {
  const installations = await ManagedInstallations.open(process.env)
  let catalog: ExecutionCatalog
  try {
    catalog = await ExecutionCatalog.build(process.env, undefined, undefined, installations.active)
  } catch (error) {
    if (!installations.disableActive()) throw error
    // 部分连接由 ExecutionCatalog.build/openEnvironment 关闭；不再重试受管服务。
    catalog = await ExecutionCatalog.build(process.env, undefined, undefined, installations.active)
  }
  let harnessInfo = catalog.harnessConfig()
  const environments = new Map<string, Promise<Environment>>()
  let closing = false
  const stopRequested = new Set<string>()
  const starting = new Map<string, Promise<void>>(),
    running = new Map<string, AbortController>(),
    settling = new Map<string, Promise<void>>()
  function profileFor(id: string) {
    idSchema.parse(id)
    return profileForRow(store.session(id))
  }
  function profileForRow(row: {
    profile?: string
    workspace?: string
    preset?: PresetId
    scope: string
  }) {
    const entry = catalog.select(
      row.profile ?? catalog.defaultProfile,
      row.workspace ?? catalog.defaultWorkspace,
      row.preset ?? catalog.defaultPreset
    )
    return entry?.scope === row.scope ? entry : undefined
  }
  async function environment(id: string, profile: NonNullable<ReturnType<typeof profileFor>>) {
    if (!environments.has(id)) {
      if (environments.size >= 32) {
        const idle = [...environments.keys()].find(
          (key) =>
            !running.has(key) &&
            !starting.has(key) &&
            !store.jobs(key).some((job) => job.status === 'running')
        )
        if (!idle) throw Error('本次服务会话数已达上限')
        const old = environments.get(idle)!
        environments.delete(idle)
        await (await old).close()
      }
      const env = catalog.take(profile)
      environments.set(
        id,
        (env ? Promise.resolve(env) : openEnvironment(profile.env, installations.active)).catch(
          (error) => {
            environments.delete(id)
            throw error
          }
        )
      )
    }
    return await environments.get(id)!
  }
  function check(id: string) {
    if (!profileFor(id)) throw Error('会话配置已变化，仅允许读取')
    return id
  }
  function projectedHistory(id: string, readOnly: boolean) {
    store.session(id)
    const state = readOnly ? { status: 'readonly' as const } : store.state(id)
    const messages = store.sessionMessages(id)
    const history = associateSources(
      visibleHistory(messages, store.reasoningTimings(id)),
      store.webSources(id)
    )
    for (const entry of history) {
      // 历史分支不复制审批账本，不能用原始写入参数替代已核实的文件变更。
      // 真实路径与差异仅由绑定审批的 FileChange 展示。
      if (entry.toolName === 'replace_text' || entry.toolName === 'create_file')
        entry.input = undefined
      if (entry.role !== 'tool' || entry.toolState !== 'input-available') continue
      const approval =
        'approvals' in state
          ? state.approvals?.find((a) => a.toolCallId === entry.callId)
          : undefined
      entry.toolState = approval
        ? approval.decision === undefined
          ? 'approval-requested'
          : 'approval-responded'
        : state.status === 'running'
          ? 'input-available'
          : 'interrupted'
      const label = approval
        ? approval.decision === undefined
          ? '等待审批'
          : '审批已记录'
        : state.status === 'running'
          ? '执行中'
          : '结果待核实'
      entry.text = '工具 ' + entry.text.slice(3) + ' · ' + label
    }
    return { history, state }
  }
  function detail(id: string, readOnly = false, paged = false) {
    const { history, state } = projectedHistory(id, readOnly)
    const row = store.activeRow(id)
    const resumeTools =
      row && !readOnly
        ? store
            .decidedApprovals(String(row.id))
            .map((a) => ({ ...a, dynamic: profileFor(id)?.toolTypes[a.tool] === 'dynamic' }))
        : []
    const page = paged ? historyPage(id, history) : undefined
    const { entries: pageEntries, ...pageInfo } = page ?? { entries: undefined }
    const runs = store.listRuns(id),
      entry = profileFor(id),
      { scope: _, ...metadata } = store.session(id)
    return {
      ...metadata,
      model: entry
        ? {
            ...publicProfile(entry.profile),
            nativeSearch: entry.tools.some(
              (t) => t.name === 'web_search' && t.permission === 'allow'
            ),
          }
        : undefined,
      workspaceInfo: entry
        ? {
            ...publicWorkspace(entry.workspace),
            ...(entry.workspace.mode !== 'off' && ['research', 'planning'].includes(entry.preset)
              ? { mode: 'read-only' as const }
              : {}),
          }
        : undefined,
      preset: metadata.preset ?? entry?.preset,
      state,
      readOnly,
      canSwitchModel: store.canSwitchModel(id) && !starting.has(id) && !running.has(id),
      resumeTools,
      history: pageEntries ?? history,
      historyPage: page ? pageInfo : undefined,
      responseVersions:
        state.status === 'idle' || readOnly ? responseVersions(store, id) : undefined,
      usage: store.usage(id),
      runs,
      plan: runs[0]?.plan ?? [],
      jobs: store.jobs(id),
      fileChangeCount: store.fileChangeCount(id),
      gitReviewCount: gitReviewCount(store, id),
    }
  }
  mountArtifacts(
    app,
    store,
    (id) => !closing && !starting.has(id) && !running.has(id) && !!profileFor(id)
  )
  function browseWorkspace(id: string) {
    if (closing || configuring || diagnostic) throw Error('服务正在关闭或更新配置')
    const session = store.session(id)
    const profile = profileFor(id)
    if (!profile || session.archived || !profile.workspaceBrowser)
      throw Error('当前会话没有可用工作区')
    return profile
  }
  async function verifyBrowse(id: string, profile: ReturnType<typeof browseWorkspace>) {
    if (!(await profile.verifyScope?.()) || browseWorkspace(id) !== profile)
      throw Error('执行环境配置已变化')
  }
  app.get('/api/sessions/:id/git/review', (c) => {
    const id = idSchema.parse(c.req.param('id')),
      run = idSchema.optional().parse(c.req.query('run'))
    return c.json(gitReview(store, id, run))
  })
  app.get('/api/sessions/:id/workspace/git', async (c) => {
    try {
      const id = idSchema.parse(c.req.param('id')),
        profile = browseWorkspace(id)
      await verifyBrowse(id, profile)
      const snapshot = await profile.workspaceBrowser!.git()
      await verifyBrowse(id, profile)
      return c.json(snapshot)
    } catch {
      return c.json({ error: 'Git 审查不可用或权限受限' }, 403)
    }
  })
  app.get('/api/sessions/:id/workspace/files', async (c) => {
    try {
      const id = idSchema.parse(c.req.param('id'))
      const directory = z.string().min(1).max(512).optional().parse(c.req.query('directory'))
      const profile = browseWorkspace(id)
      await verifyBrowse(id, profile)
      const result = await profile.workspaceBrowser!.list(directory)
      await verifyBrowse(id, profile)
      return c.json(result)
    } catch {
      return c.json({ error: '工作区目录不可访问或当前权限不允许读取' }, 403)
    }
  })
  app.get('/api/sessions/:id/workspace/suggest', async (c) => {
    try {
      const id = idSchema.parse(c.req.param('id'))
      const query = z
        .string()
        .max(100)
        .parse(c.req.query('q') ?? '')
      const profile = browseWorkspace(id)
      await verifyBrowse(id, profile)
      const result = await profile.workspaceBrowser!.suggest(query)
      await verifyBrowse(id, profile)
      return c.json(result)
    } catch {
      return c.json({ error: '工作区文件搜索不可用或没有读取权限' }, 403)
    }
  })
  app.get('/api/sessions/:id/workspace/file', async (c) => {
    try {
      const id = idSchema.parse(c.req.param('id'))
      const filePath = z.string().min(1).max(512).parse(c.req.query('path'))
      const profile = browseWorkspace(id)
      await verifyBrowse(id, profile)
      const result = await profile.workspaceBrowser!.read(filePath)
      await verifyBrowse(id, profile)
      return c.json(result)
    } catch {
      return c.json({ error: '文件不可预览（权限、隐藏/敏感路径、链接、文件格式或大小限制）' }, 403)
    }
  })
  mountWorkbenchCenter(app, store, check)
  app.get('/api/models', (c) => c.json(catalog.public()))
  let diagnosticRevision = randomUUID()
  const currentSettings = () => ({ ...catalog.settings(), diagnosticRevision })
  app.get('/api/settings', (c) => c.json(currentSettings()))
  let diagnostic: { controller: AbortController; done: Promise<unknown> } | undefined
  app.post('/api/settings/models/:id/diagnose', async (c) => {
    const id = idSchema.parse(c.req.param('id'))
    const body = diagnosticRequestSchema.parse(await c.req.json())
    if (diagnostic || configuring || closing || starting.size || running.size)
      return c.json({ error: '当前已有诊断或模型执行，请稍后重试' }, 409)
    if (body.revision !== diagnosticRevision)
      return c.json({ error: '已保存配置发生变化，请重新打开设置' }, 409)
    const selected = catalog.select(id, catalog.defaultWorkspace, catalog.defaultPreset)
    if (!selected) return c.json({ error: '模型配置未保存或不可用' }, 404)
    const limits = runLimits(selected.env)
    const controller = new AbortController()
    const done = diagnoseModel(selected.profile, body.probes, {
      signal: AbortSignal.any([controller.signal, c.req.raw.signal]),
      nativeAllowed:
        catalog.search.provider === 'native' &&
        catalog.search.mode !== 'off' &&
        selected.tools.some((t) => t.name === 'web_search' && t.permission === 'allow'),
      output: limits.output ?? 512,
      timeout: limits.timeout,
      tokens: limits.tokens,
    })
    diagnostic = { controller, done }
    try {
      return c.json(await done)
    } finally {
      diagnostic = undefined
    }
  })
  app.get('/api/tools', (c) => {
    const session = c.req.query('session')
    const entry = session ? profileFor(idSchema.parse(session)) : catalog.select()
    return c.json({ tools: entry?.tools ?? [], search: catalog.search.provider })
  })
  const managementSelection = (session?: string) =>
    (session ? profileFor(idSchema.parse(session)) : catalog.select())?.management
  app.get('/api/tools/installations', async (c) => c.json(await installations.state()))
  app.post('/api/tools/installations/skills/preview', async (c) => {
    const { content } = z
      .object({ content: z.string().min(1).max(32_000) })
      .strict()
      .parse(await c.req.json())
    return c.json(installations.previewSkill(content))
  })
  app.post('/api/tools/installations/change', async (c) => {
    const input = installationChangeSchema.parse(await c.req.json())
    if (closing || configuring || diagnostic || starting.size || running.size)
      return c.json({ error: '请先结束当前操作再暂存安装变更' }, 409)
    try {
      if (input.action === 'install' && input.kind === 'skill') {
        const known = catalog
          .select()
          ?.management?.skills.some((skill) => skill.name === input.name)
        const installed = (await installations.state()).skills.some(
          (skill) => skill.name === input.name && skill.active
        )
        if (known && !installed) throw Error('技能名称与已注册外部技能冲突')
      }
      return c.json(await installations.change(input))
    } catch {
      return c.json({ error: '安装清单、来源版本、权限或名称校验失败，请重新预览' }, 409)
    }
  })
  app.get('/api/tools/management', (c) => {
    const details = managementSelection(c.req.query('session'))
    return c.json({ mcp: details?.mcp ?? [], skills: details?.skills ?? [] })
  })
  let mcpTesting = false
  app.post('/api/tools/mcp/test', async (c) => {
    const body = z
      .object({ session: idSchema.optional(), name: z.string().regex(/^[a-z][a-z0-9_-]{0,19}$/) })
      .strict()
      .parse(await c.req.json())
    const details = managementSelection(body.session)
    if (!details?.testMcp || !details.mcp.some((server) => server.name === body.name) || mcpTesting)
      return c.json({ error: '当前配置无法测试此 MCP 连接，或已有测试正在执行' }, 409)
    mcpTesting = true
    try {
      return c.json(await details.testMcp(body.name))
    } finally {
      mcpTesting = false
    }
  })
  app.get('/api/tools/skills/:name', async (c) => {
    const name = z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
      .parse(c.req.param('name'))
    const details = managementSelection(c.req.query('session'))
    if (!details || !details.skills.some((skill) => skill.valid && skill.name === name))
      return c.notFound()
    return c.json({ content: await details.previewSkill(name) })
  })
  app.post('/api/settings/search/test', async (c) => {
    const settings = searchSettingsSchema.parse(await c.req.json())
    if (settings.provider === 'none')
      return c.json({ status: 'disabled', message: '未启用模型原生搜索' })
    const selected = catalog.select()
    const supported = !!selected && supportsNativeSearch(selected.profile.config)
    return c.json({
      status: 'configuration-only',
      message: supported
        ? '已识别原生搜索参数；实际能力由供应商或中转确认，未调用模型。'
        : '未识别当前默认模型的原生搜索能力；可读取用户明确提供的网页链接。',
    })
  })
  const filters = z.object({
    q: z.string().trim().max(100).default(''),
    archived: z.enum(['0', '1']).default('0'),
  })
  const transcriptSchema = z
    .object({
      version: z.literal(1),
      title: z.string().trim().min(1).max(120),
      messages: z
        .array(
          z
            .object({ role: z.enum(['user', 'assistant']), text: z.string().min(1).max(32000) })
            .strict()
        )
        .max(1000),
    })
    .strict()
  let configuring = false,
    configurationSettled: Promise<void> | undefined
  async function reconfigure(kind: 'models' | 'workspaces' | 'search' | 'presets', value: unknown) {
    if (
      diagnostic ||
      configuring ||
      closing ||
      starting.size ||
      running.size ||
      store.hasUnfinishedWork()
    )
      throw Error('请先结束或放弃未完成任务，再调整运行配置')
    configuring = true
    let finished!: () => void
    configurationSettled = new Promise((resolve) => {
      finished = resolve
    })
    try {
      const models = kind === 'models' ? parseProfiles(value, process.env) : catalog.models
      const workspaces =
        kind === 'workspaces' ? parseWorkspaces(value, process.env) : catalog.workspaces
      const search = kind === 'search' ? searchSettingsSchema.parse(value) : catalog.search
      const presets = kind === 'presets' ? presetSettingsSchema.parse(value) : catalog.presets
      if (
        kind === 'presets' &&
        [...new Set([...Object.keys(presets), ...Object.keys(catalog.presets)])].some(
          (id) =>
            !catalog.presetOptions.some((p) => p.id === id) &&
            JSON.stringify(presets[id as PresetId]) !==
              JSON.stringify(catalog.presets[id as PresetId])
        )
      )
        throw Error('不能修改启动权限之外的预设')
      if (
        kind === 'presets' &&
        Object.values(presets).some(
          (p) => p?.profile && !models.profiles.some((m) => m.id === p.profile)
        )
      )
        throw Error('预设模型配置不存在')
      const next = await ExecutionCatalog.build(
        {
          ...process.env,
          AGENT_SEARCH_SETTINGS_JSON: JSON.stringify(search),
          AGENT_PRESETS_JSON: JSON.stringify(presets),
        },
        models,
        workspaces,
        installations.active
      )
      try {
        if (closing) throw Error('服务正在关闭')
        if (kind === 'models') saveModelSettings(process.env, value)
        else if (kind === 'workspaces') saveWorkspaceSettings(process.env, value)
        else if (kind === 'search') saveSearchSettings(process.env, value)
        else savePresetSettings(process.env, value)
      } catch (error) {
        await next.close()
        throw error
      }
      await Promise.allSettled([...environments.values()].map(async (env) => (await env).close()))
      environments.clear()
      await catalog.close()
      catalog = next
      diagnosticRevision = randomUUID()
      harnessInfo = catalog.harnessConfig()
      return currentSettings()
    } finally {
      configuring = false
      finished()
      configurationSettled = undefined
    }
  }
  app.post('/api/settings/models', async (c) =>
    c.json(await reconfigure('models', await c.req.json()))
  )
  app.post('/api/settings/workspaces', async (c) =>
    c.json(await reconfigure('workspaces', await c.req.json()))
  )
  app.post('/api/settings/search', async (c) =>
    c.json(await reconfigure('search', await c.req.json()))
  )
  app.post('/api/settings/presets', async (c) =>
    c.json(await reconfigure('presets', await c.req.json()))
  )
  app.get('/api/sessions', (c) => {
    const { q, archived } = filters.parse(c.req.query())
    const sessions = store.listSessionOverview(
      catalog.select()?.scope ?? '',
      q,
      archived === '1',
      (row) => !!profileForRow(row)
    )
    const selected = catalog.select()
    return c.json({
      sessions,
      model: {
        provider: selected?.profile.config.provider ?? '',
        id: selected?.profile.config.model ?? '请配置模型',
      },
      ...catalog.public(),
      harness: harnessInfo,
    })
  })
  app.post('/api/sessions', async (c) => {
    if (configuring || closing) return c.json({ error: '正在更新运行配置' }, 503)
    const body = z
      .object({
        profile: idSchema.optional(),
        workspace: idSchema.optional(),
        preset: presetIdSchema.optional(),
      })
      .strict()
      .parse(await c.req.json())
    if (configuring || closing) return c.json({ error: '正在更新运行配置' }, 503)
    const selected = catalog.select(body.profile, body.workspace, body.preset)
    if (!selected) throw Error('预设或所选模型不可用，请选择已授权预设及有效模型')
    const id = randomUUID()
    store.ensureSession(
      id,
      selected.scope,
      selected.profile.id,
      selected.workspace.id,
      selected.binding,
      selected.preset
    )
    return c.json(detail(id, false, c.req.query('view') === 'page'), 201)
  })
  app.post('/api/sessions/import', async (c) => {
    if (configuring || closing) return c.json({ error: '正在更新运行配置' }, 503)
    const body = z
      .object({
        profile: idSchema.optional(),
        workspace: idSchema.optional(),
        transcript: transcriptSchema,
        preset: presetIdSchema.optional(),
      })
      .strict()
      .parse(await c.req.json())
    if (configuring || closing) return c.json({ error: '正在更新运行配置' }, 503)
    const selected = catalog.select(body.profile, body.workspace, body.preset)
    if (!selected) throw Error('预设或所选模型不可用，请选择已授权预设及有效模型')
    const id = randomUUID()
    store.importTranscript(
      id,
      selected.scope,
      selected.profile.id,
      selected.workspace.id,
      body.transcript.title,
      body.transcript.messages.map((m) => ({ role: m.role, content: m.text })),
      selected.binding,
      selected.preset
    )
    return c.json(detail(id, false, c.req.query('view') === 'page'), 201)
  })
  app.get('/api/sessions/:id', (c) => {
    const id = idSchema.parse(c.req.param('id'))
    return c.json(detail(id, !profileFor(id), c.req.query('view') === 'page'))
  })
  app.get('/api/sessions/:id/lineage', (c) => {
    const result = store.sessionLineage(idSchema.parse(c.req.param('id')))
    return c.json({
      ...result,
      nodes: result.nodes.map((row) => {
        const profile = profileForRow(row)
        // 仅当前绑定配置一致时提供模型标签；不推测已经变更的配置。
        return {
          id: row.id,
          title: row.title,
          parentSession: row.parentSession,
          parentMessage: row.parentMessage,
          archived: row.archived,
          created: row.created,
          readOnly: !profile || row.archived,
          profile: row.profile,
          ...(profile
            ? {
                model: profile.profile.config.model,
                modelLabel: profile.profile.label,
                provider: profile.profile.config.provider,
              }
            : {}),
        }
      }),
    })
  })
  app.get('/api/sessions/:id/history', (c) => {
    const id = idSchema.parse(c.req.param('id'))
    const query = z
      .object({
        before: z.string().max(80).optional(),
        after: z.string().max(80).optional(),
        q: z.string().max(100).optional(),
        locate: z
          .string()
          .regex(/^\d{1,10}\.[0-9a-f]{64}$/)
          .optional(),
      })
      .strict()
      .refine((v) => [v.before, v.after, v.q, v.locate].filter((x) => x !== undefined).length <= 1)
      .parse(c.req.query())
    const { history } = projectedHistory(id, !profileFor(id))
    return c.json(historyPage(id, history, query))
  })
  app.get('/api/sessions/:id/history-output', (c) => {
    const id = idSchema.parse(c.req.param('id'))
    const ref = z.string().max(80).parse(c.req.query('ref'))
    return c.json(historyOutput(id, projectedHistory(id, !profileFor(id)).history, ref))
  })
  app.get('/api/sessions/:id/history-attachments', (c) => {
    const id = idSchema.parse(c.req.param('id'))
    return c.json(
      projectedHistory(id, !profileFor(id)).history.flatMap((entry) => entry.attachments ?? [])
    )
  })
  app.post('/api/sessions/:id/metadata', async (c) => {
    const id = idSchema.parse(c.req.param('id'))
    const body = z
      .object({
        title: z.string().trim().min(1).max(120).optional(),
        pinned: z.boolean().optional(),
        archived: z.boolean().optional(),
      })
      .strict()
      .parse(await c.req.json())
    if (body.archived && (starting.has(id) || running.has(id)))
      return c.json({ error: '运行中的会话不能归档' }, 409)
    store.updateSession(id, body)
    return c.json(detail(id, !profileFor(id), c.req.query('view') === 'page'))
  })
  app.post('/api/sessions/:id/delete', async (c) => {
    const id = idSchema.parse(c.req.param('id'))
    z.object({})
      .strict()
      .parse(await c.req.json())
    if (starting.has(id) || running.has(id)) return c.json({ error: '运行中的会话不能删除' }, 409)
    store.deleteSession(id)
    const old = environments.get(id)
    environments.delete(id)
    if (old) await (await old).close()
    return c.json({ deleted: true })
  })
  app.post('/api/sessions/:id/fork', async (c) => {
    const id = check(c.req.param('id'))
    const body = z
      .object({ before: z.number().int().nonnegative().optional() })
      .strict()
      .parse(await c.req.json())
    if (starting.has(id) || running.has(id)) return c.json({ error: '运行中的会话不能分支' }, 409)
    const target = randomUUID(),
      message = body.before === undefined ? undefined : store.history(id)[body.before]
    store.forkSession(id, target, body.before, profileFor(id)?.binding)
    const draft = message?.role === 'user' ? inspectUserMessage(message) : undefined
    return c.json(
      {
        session: detail(target, false, c.req.query('view') === 'page'),
        draft: draft?.text,
        draftAttachments: draft?.payloads,
        draftPreviews: draft?.attachments,
      },
      201
    )
  })
  // 请求只包含已配置模型的 ID 与用户确认时读取到的非秘密配置指纹。
  app.post('/api/sessions/:id/switch-model', async (c) => {
    const id = idSchema.parse(c.req.param('id'))
    const body = z
      .object({ profile: idSchema, confirmation: z.string().regex(/^[a-f0-9]{64}$/) })
      .strict()
      .parse(await c.req.json())
    if (configuring || closing) return c.json({ error: '正在更新运行配置' }, 503)
    if (starting.has(id) || running.has(id))
      return c.json({ error: '运行中的会话不能切换模型' }, 409)
    const row = store.session(id)
    if (!row.workspace || !row.profile) return c.json({ error: '没有可核实的执行配置' }, 409)
    const target = catalog.select(body.profile, row.workspace, row.preset ?? catalog.defaultPreset)
    if (!target || modelSelectionKey(target.profile) !== body.confirmation)
      return c.json({ error: '目标模型不可用或配置已变化，请重新选择' }, 409)
    // 此处至事务提交之间无异步等待：配置和会话执行状态不能在请求内被替换。
    const freshId = randomUUID()
    try {
      store.switchModel(
        id,
        freshId,
        {
          profile: target.profile.id,
          workspace: target.workspace.id,
          scope: target.scope,
          binding: target.binding,
          supportsImages: target.profile.supportsImages === true,
          preset: target.preset,
        },
        catalog.fingerprint(row.profile, row.workspace, row.preset ?? catalog.defaultPreset)
      )
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : '无法安全切换模型' }, 409)
    }
    return c.json(detail(freshId, false, c.req.query('view') === 'page'), 201)
  })
  app.get('/api/sessions/:id/export', (c) => {
    const id = idSchema.parse(c.req.param('id')),
      meta = store.session(id)
    const transcript: Transcript = {
      version: 1,
      title: meta.title,
      messages: visibleHistory(store.history(id)).flatMap((entry) =>
        (entry.role === 'user' || entry.role === 'assistant') && entry.text
          ? [{ role: entry.role, text: entry.text }]
          : []
      ),
    }
    if (c.req.query('format') === 'markdown')
      return c.text(
        '# ' +
          meta.title +
          '\n\n' +
          transcript.messages
            .map((m) => '## ' + (m.role === 'user' ? '用户' : '助手') + '\n\n' + m.text)
            .join('\n\n')
      )
    return c.json(transcript)
  })
  app.get('/api/sessions/:id/jobs', (c) => {
    const id = idSchema.parse(c.req.param('id'))
    profileFor(id)
    return c.json(store.jobs(id))
  })
  app.post('/api/sessions/:id/jobs/:job/cancel', async (c) => {
    const id = check(c.req.param('id')),
      job = z.uuid().parse(c.req.param('job'))
    z.object({})
      .strict()
      .parse(await c.req.json())
    const env = await environments.get(id)
    if (!env?.jobs) throw Error('当前进程没有后台任务')
    await env.jobs.cancel(store, id, job)
    return c.json(detail(id, false, c.req.query('view') === 'page'))
  })
  app.get('/api/sessions/:id/runs', (c) => c.json(store.listRuns(check(c.req.param('id')))))
  app.get('/api/sessions/:id/runs/:run/events', (c) =>
    c.json(
      store.events(
        idSchema.parse(c.req.param('id')),
        idSchema.parse(c.req.param('run')),
        z.coerce
          .number()
          .int()
          .min(0)
          .parse(c.req.query('after') ?? 0)
      )
    )
  )
  app.get('/api/sessions/:id/file-changes', (c) =>
    c.json(store.fileChanges(idSchema.parse(c.req.param('id'))))
  )
  app.get('/api/sessions/:id/usage', (c) => c.json(store.usage(check(c.req.param('id')))))
  app.post('/api/sessions/:id/compact', async (c) => {
    const id = check(c.req.param('id'))
    z.object({})
      .strict()
      .parse(await c.req.json())
    if (starting.has(id) || running.has(id)) return c.json({ error: '当前会话正在执行' }, 409)
    if (configuring || closing) return c.json({ error: '服务正在关闭或更新配置' }, 503)
    const profile = profileFor(id)
    if (!profile) return c.json({ error: '会话配置已变化，仅允许读取' }, 409)
    return c.json({
      change: compactSession(
        store,
        id,
        profile.budget,
        'manual',
        profile.tools.some((tool) => tool.name === 'read_context' && tool.permission === 'allow')
      ),
      ...detail(id, false, c.req.query('view') === 'page'),
    })
  })
  app.post('/api/sessions/:id/approval', async (c) => {
    const id = check(c.req.param('id')),
      body = z
        .object({
          id: z.string().min(1).max(500),
          allow: z.boolean(),
          answer: z.string().trim().min(1).max(1000).optional(),
        })
        .strict()
        .parse(await c.req.json())
    store.decide(id, body.id, body.allow, body.answer)
    return c.json(detail(id, false, c.req.query('view') === 'page'))
  })
  app.post('/api/sessions/:id/abandon', (c) => {
    const id = check(c.req.param('id'))
    store.abandon(id)
    return c.json(detail(id, false, c.req.query('view') === 'page'))
  })
  app.post('/api/sessions/:id/stop', (c) => {
    const id = check(c.req.param('id'))
    if (starting.has(id)) stopRequested.add(id)
    running.get(id)?.abort()
    return c.json(detail(id, false, c.req.query('view') === 'page'))
  })
  app.post('/api/sessions/:id/chat', async (c) => {
    const id = check(c.req.param('id')),
      body = inputSchema.parse(await c.req.json())
    if (closing || configuring || diagnostic)
      return c.json({ error: '服务正在关闭或更新配置' }, 503)
    if (running.has(id) || starting.has(id)) return c.json({ error: '当前会话正在执行' }, 409)
    if (starting.size + running.size >= 4) return c.json({ error: '服务并发运行数已达上限' }, 429)
    let ready!: () => void
    starting.set(
      id,
      new Promise<void>((resolve) => {
        ready = resolve
      })
    )
    try {
      const profile = profileFor(id)!
      if (body.action === 'send') modelReasoning(profile.profile.config, body.reasoning)
      const env = await environment(id, profile)
      if (
        (await sessionScope(profile.profile.config, env.tools, profile.env, env.harness?.scope)) !==
        profile.scope
      )
        return c.json({ error: '执行环境配置已变化' }, 409)
      if (closing || configuring || diagnostic)
        return c.json({ error: '服务正在关闭或更新配置' }, 503)
      // 发送（包括排队后的发送）前重新读取已显式选择的参考文件。
      const references = []
      if (body.action === 'send' && body.workspaceReferences?.length) {
        const browser = env.harness?.workspaceBrowser
        if (!browser) return c.json({ error: '当前会话没有可用工作区，请移除文件引用' }, 409)
        const seen = new Set<string>()
        for (const reference of body.workspaceReferences) {
          try {
            if (seen.has(reference.path)) throw Error('重复引用')
            seen.add(reference.path)
            const actual = await browser.read(reference.path)
            if (
              actual.sha256 !== reference.sha256 ||
              !actual.size ||
              actual.size > maxTextAttachmentBytes
            )
              throw Error('引用版本或大小不符')
            references.push(actual)
          } catch {
            return c.json({ error: '工作区引用已变化或不可读取，请移除后重新选择文件' }, 409)
          }
        }
      }
      const artifactSnapshots: ArtifactReferenceSnapshot[] = []
      if (body.action === 'send' && body.artifactReferences?.length) {
        const seen = new Set<string>()
        try {
          for (const ref of body.artifactReferences) {
            const key = ref.id + ':' + ref.version
            if (seen.has(key)) throw Error('重复版本引用')
            seen.add(key)
            const actual = readArtifactVersion(store, id, ref.id, ref.version)
            if (!actual.size || actual.size > maxTextAttachmentBytes)
              throw Error('引用版本不能为空或超过大小限制')
            artifactSnapshots.push({
              id: actual.id,
              version: actual.version,
              name: actual.name,
              text: actual.content,
              size: actual.size,
            })
          }
        } catch {
          return c.json({ error: '产物版本不可读取、为空或不属于当前会话，请移除后重新选择' }, 409)
        }
      }
      let prepared
      if (body.action === 'send') {
        let content
        try {
          content = await prepareUserContent(
            body.text,
            body.attachments ?? [],
            profile.profile.supportsImages === true,
            references,
            artifactSnapshots
          )
        } catch (error) {
          if (artifactSnapshots.length)
            return c.json({ error: '产物版本引用或附件超过安全限制，请重新选择' }, 409)
          throw error
        }
        prepared = {
          content,
          context: body.chatMode === 'agent' ? await contextForTurn(store, id, env) : undefined,
        }
      }
      // 所有异步读取和附件解析结束后，在同步事务前重新核对冻结环境。
      if (
        (await sessionScope(profile.profile.config, env.tools, profile.env, env.harness?.scope)) !==
          profile.scope ||
        profileFor(id) !== profile
      )
        return c.json({ error: '执行环境配置已变化' }, 409)
      if (closing || configuring || diagnostic)
        return c.json({ error: '服务正在关闭或更新配置' }, 503)
      const run =
        body.action === 'send'
          ? store.start(
              id,
              prepared!.content,
              prepared!.context,
              body.searchMode ?? catalog.search.mode,
              { chatMode: body.chatMode, reasoning: body.reasoning },
              body.expectedCompletedRun
            )
          : store.claim(id)
      if (run.status !== 'running') return c.json({ error: '请检查待审批或待核实状态' }, 409)
      const abort = new AbortController()
      running.set(id, abort)
      if (stopRequested.delete(id)) abort.abort()
      let detached = false
      const stream = new ReadableStream<TextStreamPart<ToolSet>>({
        start(controller) {
          // 客户端断开只停止传输，不中止 SQLite 检查点或已批准工具的记录。
          const emit = (part: TextStreamPart<ToolSet>) => {
            if (!detached)
              try {
                // SDK 的签名、加密思考内容留在 server；只传 reasoning 文本事件。
                if (part.type === 'reasoning-file') return
                if (
                  part.type === 'reasoning-start' ||
                  part.type === 'reasoning-end' ||
                  part.type === 'reasoning-delta'
                )
                  controller.enqueue({ ...part, providerMetadata: undefined })
                else controller.enqueue(part)
              } catch {
                detached = true
              }
          }
          const settled = streamChat(
            store,
            run,
            createModel(profile.profile.config),
            env,
            profile.budget,
            emit,
            abort.signal,
            { modelConfig: profile.profile.config }
          )
            .then((result) => {
              if (result.message) emit({ type: 'error', error: Error(result.message) })
            })
            .catch(() => emit({ type: 'error', error: Error('运行失败，请检查会话状态') }))
            .finally(() => {
              running.delete(id)
              settling.delete(id)
              if (!detached)
                try {
                  controller.close()
                } catch {
                  /* 已断开 */
                }
            })
          settling.set(id, settled)
        },
        cancel() {
          detached = true
        },
      })
      return createUIMessageStreamResponse({
        stream: toUIMessageStream({
          stream,
          tools: env.tools,
          sendReasoning: true,
          sendSources: true,
          onError: (error) => safeWebErrorText(error) ?? '运行中断，请查看会话状态',
        }),
        keepAliveMs: 15000,
        headers: { 'cache-control': 'no-store', 'x-workbench-run-id': run.id },
      })
    } catch (error) {
      if (error instanceof QueuedTurnConflict) return c.json({ error: error.message }, 409)
      throw error
    } finally {
      starting.delete(id)
      stopRequested.delete(id)
      ready()
    }
  })
  return {
    async close() {
      closing = true
      await configurationSettled
      if (diagnostic) {
        diagnostic.controller.abort()
        await diagnostic.done.catch(() => {})
      }
      await Promise.allSettled(starting.values())
      for (const controller of running.values()) controller.abort()
      await Promise.allSettled(settling.values())
      await Promise.allSettled([...environments.values()].map(async (e) => (await e).close()))
      await catalog.close()
      store.close()
    },
  }
}
