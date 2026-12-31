import type { ModelMessage, ToolSet } from 'ai'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { DeliveryRequirement, DeliveryCheck } from '@agent-workbench/protocol/run'
import type { AppStore, ChatRun } from '../storage/index.ts'
import type { Environment } from './chat.ts'
import { listArtifacts, readArtifact, readArtifactDownload } from '../storage/artifacts.ts'
import { artifactContentSchema, artifactMaxBytes } from '@agent-workbench/protocol/artifacts'
import { permission, registeredPermission } from '../policy/index.ts'
import { readDocument } from './document-reader.ts'
import { projectTests } from '../storage/project-tests.ts'
import { evaluateCondition } from './verification.ts'
import { suppliedUrlGroups } from '../tools/web-turn.ts'
import { isPublicWebRead } from '../tools/public-web-read.ts'

/** 仅高置信的明确执行指令；普通问答、示例、方案及不明确的用户目标不强制工具。 */
export function deliveryRequirement(text: string, agent: boolean): DeliveryRequirement | undefined {
  if (!agent) return
  const request = text.trim()
  if (
    /^(?:[「“"'`]|如何|怎么|为什么|what\b|how\b|why\b)/i.test(request) ||
    /(?:不要|无需|不需要|不|禁止)(?:调用|使用|执行)\s*(?:任何\s*)?工具(?=\s*(?:[，。；！？,.;!?]|$))|\b(?:without|do not use|don't use)\s+(?:any\s+)?tools(?=\s*(?:[,.;!?]|$))/i.test(
      request
    ) ||
    /(?:仅|只|无需|不要)(?:需?要?|提供|给出|输出|返回|展示|生成|写入|创建|执行)*\s*(?:文本|代码|源码|示例|方案|解释|文件|实际执行)|(?:just|only)\s+(?:show|provide|give|return)\s+(?:the\s+)?(?:code|source|example|text|plan)|(?:示例代码|源码示例|代码示例|设计方案|实现思路|使用教程)/i.test(
      request
    )
  )
    return
  const instruction = request
    .replace(/^(?:请帮我|请你|麻烦帮我|帮我|请|please\s+|can you\s+)/i, '')
    .trim()
  // 只对明确以受支持格式的真实文件为目标的指令收紧；不把仅展示源码、方案或模糊对象当作交付。
  const explicitFile = /(?:HTML|PDF|Word|DOCX|Excel|XLSX|Markdown)\s*文件[。！!?]?$/i.test(
    instruction
  )
  const action = explicitFile
    ? instruction.replace(
        /^(?:只需要|仅需要|只需|仅需|只|仅)\s*(?=生成|制作|创建|导出|编写|写)/,
        ''
      )
    : instruction
  const writeFile =
    explicitFile &&
    /^写(?:一份|一个|一本|一张)?\s*(?:HTML|PDF|Word|DOCX|Excel|XLSX|Markdown)\s*文件[。！!?]?$/i.test(
      action
    )
  if (
    /(?:Markdown|HTML)\s*(?:文本|正文|源码|代码)/i.test(action) &&
    !/(?:文件|落盘|保存到|写入|导出)/.test(action)
  )
    return
  if (
    /(?:源码|代码)(?:示例|样例|文本|[（(]文本[）)])?[。！!?]?$/i.test(action) &&
    !/(?:文件|落盘|保存到|写入|项目|仓库)/.test(action)
  )
    return
  if (
    (/^(?:实现|制作|创建|生成|搭建|开发|构建|build\b|create\b|develop\b|implement\b|generate\b)/i.test(
      action
    ) ||
      writeFile) &&
    /(?:网页|网站|web\s?page|website|HTML\s*(?:页面|文件)|\.html\b)/i.test(action)
  )
    return { category: 'webpage' }
  if (
    /^(?:生成|制作|导出|创建|编写|generate\b|create\b|export\b|write\b)/i.test(action) ||
    writeFile
  ) {
    const format = action.match(/(?:\bPDF\b|\.pdf\b)/i)
      ? 'pdf'
      : action.match(/(?:\bWord\b|\bDOCX\b|\.docx\b)/i)
        ? 'docx'
        : action.match(/(?:\bExcel\b|\bXLSX\b|\.xlsx\b)/i)
          ? 'xlsx'
          : action.match(/(?:Markdown|\.md\b)/i)
            ? 'md'
            : undefined
    if (format) return { category: 'document', format }
    if (/(?:报告文件|文档文件|交付文档|生成文档|document file)/i.test(action))
      return { category: 'document' }
  }
  if (
    /^(?:修改|修复|更新|重构|编辑|实现|modify\b|fix\b|update\b|refactor\b|edit\b)/i.test(action) &&
    /(?:项目|仓库|文件|\.[cm]?[jt]sx?\b|\.(?:py|go|rs|css|vue|java)\b|repository|project|file\b)/i.test(
      action
    )
  ) {
    // 只绑定清晰的相对文件名；不从模糊描述猜测路径，不读取用户原句中的任意路径。
    const extension =
      /\.(?:[cm]?[jt]sx?|py|go|rs|css|vue|java|txt|md|json|yaml|yml|html|sh|sql)\b/gi
    const named =
      action.match(
        /(?<![\p{L}\p{N}_./-])(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:[cm]?[jt]sx?|py|go|rs|css|vue|java|txt|md|json|yaml|yml|html|sh|sql)\b/giu
      ) ?? []
    const paths = [...new Set(named.map((p) => p.replace(/^\.\//, '')))]
    const targetUncertain =
      named.length !== (action.match(extension) ?? []).length ||
      paths.length > 8 ||
      paths.some((p) => p.split('/').includes('..')) ||
      /(?:^|[\s"'（(])(?:\/|[A-Za-z]:[\\/])[^\s]+\.[a-z]+/i.test(action)
    return {
      category: 'code',
      ...(targetUncertain
        ? { targetUncertain: true }
        : paths.length
          ? { targetHashes: paths.map(digest) }
          : {}),
      ...(/(?:并|后|再)\s*(?:运行|执行|通过)\s*(?:单元|集成|自动化)?测试|\brun\s+(?:the\s+)?tests\b/i.test(
        action
      )
        ? { testRequired: true }
        : {}),
    }
  }
  if (
    /^(?:联网|搜索|查找|查询|读取|阅读|总结|提炼|browse\b|search\b|read\b|summari[sz]e\b)/i.test(
      action
    ) &&
    /(?:联网|网络|网页|链接|https?:\/\/|web\b|online\b)/i.test(action)
  )
    return {
      category: 'online',
      ...(/(?:(?:^|联网|并|再)\s*(?:核实|核查|查证|验证)|(?:读取|阅读|查阅|核对)\s*(?:网页|原文|正文)|(?:原文|正文)\s*(?:证据|核实|核对)|\b(?:verify|fact[ -]check|read the (?:original|page))\b)/i.test(
        action
      )
        ? { originalRequired: true }
        : {}),
    }
}

const metadata = z.object({
  ok: z.literal(true),
  artifact: z.object({ id: z.uuid(), version: z.int().positive(), name: z.string() }),
})
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const formatMatches = (name: string, requirement: DeliveryRequirement) => {
  const ext = name.toLowerCase().split('.').at(-1)
  return requirement.category === 'webpage'
    ? ext === 'html' || ext === 'htm'
    : requirement.category === 'document'
      ? requirement.format
        ? ext === requirement.format
        : ['md', 'txt', 'pdf', 'docx', 'xlsx'].includes(ext ?? '')
      : false
}
/** 检查实际 HTML 内容而非文件名；不执行 JS、不访问外网、不声称视觉/动态交互通过。 */
function htmlStructure(text: string) {
  const body = text.replace(/<!--[\s\S]*?-->|<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
  return (
    /<(?:body|main|div|article|section|header|footer|nav|h[1-6]|p|table|form)\b[^>]*>/i.test(
      body
    ) && !!body.replace(/<[^>]*>/g, '').trim()
  )
}
/** 仅检查明确的本地 CSS/JS 依赖，不读取网络或把存在检查冒充动态运行。 */
function localReferences(text: string) {
  return [
    ...text
      .replace(/<!--[\s\S]*?-->/g, '')
      .matchAll(/<(?:script\b[^>]*?\bsrc|link\b[^>]*?\bhref)\s*=\s*["']([^"']+)["']/gi),
  ]
    .map((m) => m[1])
    .filter(
      (value) => /\.(?:css|js|mjs)(?:[?#]|$)/i.test(value) && !/^(?:[a-z]+:|\/\/|#)/i.test(value)
    )
    .map((value) => value.split(/[?#]/)[0].replace(/^\.\//, ''))
}

export function deliveryToolsAvailable(
  requirement: DeliveryRequirement | undefined,
  tools: ToolSet,
  env: Environment,
  allowed: readonly string[] | undefined,
  nativeAllowed: boolean
) {
  const can = (name: string) =>
    (!allowed || allowed.includes(name)) && permission(name, tools, env.policy) !== 'deny'
  if (!requirement) return can('update_plan')
  if (requirement.category === 'online')
    return !nativeAllowed && (can('web_fetch') || can('web_search'))
  const artifactRead =
    (!allowed || allowed.includes('artifact_read')) &&
    registeredPermission('artifact_read', env.policy) === 'allow'
  const fileRead =
    !!env.verificationWorkspace &&
    (!allowed || allowed.includes('read_file')) &&
    permission('read_file', tools, env.policy) === 'allow'
  if (requirement.category === 'code')
    return (
      !requirement.targetUncertain &&
      fileRead &&
      (can('create_file') || can('replace_text')) &&
      (!requirement.testRequired || can('project_command'))
    )
  const binary =
    requirement.category === 'document' &&
    ['pdf', 'docx', 'xlsx'].includes(requirement.format ?? '')
  return (
    (artifactRead &&
      (binary
        ? can('artifact_generate_document')
        : can('artifact_create') ||
          can('artifact_update') ||
          (requirement.category === 'document' && can('artifact_generate_document')))) ||
    (!binary && fileRead && (can('create_file') || can('replace_text')))
  )
}

/** 根据本轮真实确定账本及当前可读取的版本检查交付，绝不信任模型文字或先前产物。 */
export async function checkDelivery(
  store: AppStore,
  run: ChatRun,
  messages: ModelMessage[],
  requirement: DeliveryRequirement,
  env: Environment,
  allowed: readonly string[] | undefined,
  signal: AbortSignal
): Promise<DeliveryCheck> {
  const permits = (name: string) => !allowed || allowed.includes(name)
  const missing: DeliveryCheck = { category: requirement.category, outcome: 'missing' }
  const passed = (
    kind: 'artifact' | 'workspace' | 'source',
    artifactId?: string
  ): DeliveryCheck => ({
    category: requirement.category,
    outcome: 'verified',
    kind,
    ...(artifactId ? { artifactId } : {}),
  })
  signal.throwIfAborted()
  if (requirement.category === 'online') {
    const groups = suppliedUrlGroups(run)
    const sources = store.webRunSources(run.id)
    if (!sources.length) return missing
    const cited = store.db
      .prepare("SELECT data FROM run_events WHERE run=? AND type='web.citation'")
      .all(run.id)
      .some((row) => {
        const data = z.object({ urls: z.array(z.string()) }).safeParse(JSON.parse(String(row.data)))
        return (
          data.success && data.data.urls.some((url) => sources.some((source) => source.url === url))
        )
      })
    const sourceEvidence = cited ? 'citation' : 'source'
    const sourceResult = (verified: boolean, body: boolean): DeliveryCheck => ({
      ...(verified ? passed('source') : missing),
      sourceEvidence: body ? 'body' : sourceEvidence,
    })
    // 只把真实内置读取执行、当前 Run 的合法调用结果和本轮来源匹配视为正文。
    // 原生检索/citation、任意同名插件、Provider 隐藏阅读都不证明本地见过正文。
    const trusted =
      permits('web_fetch') &&
      isPublicWebRead('web_fetch', env.tools.web_fetch) &&
      permission('web_fetch', env.tools, env.policy) !== 'deny'
    const calls = new Map<string, number[]>(),
      matched = new Set<number>()
    let body = false
    const current = messages.slice(store.deliveryUserIndex(run.id))
    for (const m of current) {
      if (!trusted || !Array.isArray(m.content)) continue
      for (const part of m.content) {
        signal.throwIfAborted()
        if (part.type === 'tool-call' && part.toolName === 'web_fetch') {
          const input = z.object({ url: z.string() }).safeParse(part.input)
          if (input.success) {
            try {
              const u = new URL(input.data.url)
              u.hash = ''
              const timings = store.db
                .prepare('SELECT tool,status FROM tool_timings WHERE run=? AND call_id=?')
                .all(run.id, part.toolCallId)
              if (
                timings.length === 1 &&
                timings[0].tool === 'web_fetch' &&
                timings[0].status === 'completed'
              ) {
                const indices = groups.flatMap((group, i) => (group.has(u.href) ? [i] : []))
                calls.set(part.toolCallId, indices)
              }
            } catch {
              /* 非法 URL 或不可核实调用 */
            }
          }
        }
        if (
          part.type === 'tool-result' &&
          part.toolName === 'web_fetch' &&
          calls.has(part.toolCallId) &&
          part.output.type === 'json'
        ) {
          const parsed = z
            .object({ url: z.string(), content: z.string().trim().min(1) })
            .safeParse(part.output.value)
          if (parsed.success && sources.some((s) => s.url === parsed.data.url)) {
            body = true
            for (const i of calls.get(part.toolCallId) ?? []) matched.add(i)
          }
        }
      }
    }
    // 关闭联网时，上游偶然提供的引用仍可展示，但不能代替用户未授权的联网交付。
    if (store.searchMode(run.id) === 'off') return sourceResult(false, body)
    if (groups.length) return sourceResult(matched.size === groups.length, body)
    if (requirement.originalRequired && !body) return sourceResult(false, false)
    return sourceResult(true, body)
  }
  if (
    requirement.category !== 'code' &&
    permits('artifact_read') &&
    registeredPermission('artifact_read', env.policy) === 'allow'
  ) {
    const candidates = store.db
      .prepare(
        "SELECT output FROM effects WHERE run=? AND status='done' AND tool IN ('artifact_create','artifact_update','artifact_generate_document') ORDER BY rowid DESC LIMIT 32"
      )
      .all(run.id)
    for (const row of candidates) {
      signal.throwIfAborted()
      const parsed = metadata.safeParse(JSON.parse(String(row.output)))
      if (!parsed.success || !formatMatches(parsed.data.artifact.name, requirement)) continue
      try {
        const artifact = readArtifactDownload(store, run.session, parsed.data.artifact.id)
        if (
          artifact.version !== parsed.data.artifact.version ||
          artifact.name !== parsed.data.artifact.name
        )
          continue
        if (artifact.mediaType) {
          if (requirement.category !== 'document') continue
          await readDocument(Buffer.from(artifact.bytes), artifact.mediaType)
        } else {
          if (
            requirement.category === 'document' &&
            ['pdf', 'docx', 'xlsx'].includes(requirement.format ?? '')
          )
            continue
          if (!artifact.text.trim()) continue
          if (requirement.category === 'webpage') {
            if (!htmlStructure(artifact.text)) continue
            const refs = localReferences(artifact.text),
              entries = listArtifacts(store, run.session)
            if (
              refs.length > 32 ||
              refs.some((ref) => {
                signal.throwIfAborted()
                const matches = entries.filter((e) => e.name === ref)
                if (matches.length !== 1) return true
                const entry = matches[0]
                if (entry.mediaType || entry.size <= 0 || entry.size > artifactMaxBytes) return true
                const current = readArtifact(store, run.session, entry.id)
                return (
                  current.name !== ref ||
                  current.version !== entry.version ||
                  current.mediaType !== undefined ||
                  !artifactContentSchema.safeParse(current.content).success ||
                  !current.content.trim()
                )
              })
            )
              continue
          }
        }
        signal.throwIfAborted()
        return passed('artifact', artifact.id)
      } catch {
        signal.throwIfAborted()
      }
    }
  }
  const workspace = env.verificationWorkspace
  const targets = new Set(requirement.targetHashes ?? [])
  if (workspace && permits('read_file') && !requirement.targetUncertain) {
    const proposals = store
      .fileChanges(run.session)
      .filter((ch) => ch.run === run.id && ch.status === 'applied' && ch.proposal?.changed)
    for (const { proposal: p } of proposals) {
      if (
        !p ||
        (requirement.category !== 'code' && !formatMatches(p.path, requirement)) ||
        permission('read_file', env.tools, env.policy, { path: p.path }) !== 'allow'
      )
        continue
      signal.throwIfAborted()
      try {
        const file = await workspace.read(p.path)
        if (targets.size && !targets.has(digest(p.path))) continue
        if (file.sha256 !== p.afterSha || digest(file.text) !== p.afterSha || !file.text.trim())
          continue
        if (
          requirement.category === 'document' &&
          ['pdf', 'docx', 'xlsx'].includes(requirement.format ?? '')
        )
          continue
        if (requirement.category === 'webpage') {
          if (!htmlStructure(file.text)) continue
          const parent = p.path.includes('/') ? p.path.slice(0, p.path.lastIndexOf('/') + 1) : ''
          const refs = localReferences(file.text)
          let valid = refs.length <= 32
          for (const ref of refs.slice(0, 32)) {
            const target = parent + ref
            if (permission('read_file', env.tools, env.policy, { path: target }) !== 'allow') {
              valid = false
              break
            }
            try {
              if (!(await workspace.read(target)).text.trim()) valid = false
            } catch {
              valid = false
            }
          }
          if (!valid) continue
        }
        if (requirement.testRequired) {
          const tests = projectTests(store, run.id).filter(
            (t) => t.status === 'passed' && /^test(?::|$)/.test(t.script ?? '')
          )
          const declared = store
            .verification(run.id)
            .items.filter((i) => i.status === 'passed' && i.condition.kind === 'test_passed')
          let passedTest = declared.length > 0
          for (const test of tests)
            if (
              (
                await evaluateCondition(
                  store,
                  run,
                  env,
                  {
                    id: 'delivery-test',
                    title: '真实测试验收',
                    kind: 'test_passed',
                    name: test.name,
                  },
                  allowed,
                  signal
                )
              ).status === 'passed'
            ) {
              passedTest = true
              break
            }
          if (!passedTest) continue
        }
        signal.throwIfAborted()
        targets.delete(digest(p.path))
        if (!targets.size) return passed('workspace')
      } catch {
        signal.throwIfAborted()
      }
    }
  }
  return missing
}
