/** 历史 UI 基准：隔离 SQLite 与本地 HTTP 模型，不访问用户数据，不请求真实模型。 */
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { arch, cpus, platform, release, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { performance } from 'node:perf_hooks'
import { chromium, type Page } from '@playwright/test'
import type { ModelMessage } from 'ai'
import { prepareUserContent } from '@agent-workbench/core/agent/attachments'
import { startWebModel } from '../tests/fixtures/web-model.ts'

const counts = [100, 1_000, 5_000]
const repeats = Number(process.env.AW_HISTORY_REPEAT || 3)
const port = Number(process.env.AW_E2E_PORT || 3237)
const base = 'http://127.0.0.1:' + port
const dir = await mkdtemp(join(tmpdir(), 'aw-history-perf-'))
const provider = await startWebModel()
const profileFile = join(dir, 'models.json')
await writeFile(
  profileFile,
  JSON.stringify({
    default: 'history',
    profiles: [
      {
        id: 'history',
        provider: 'compatible',
        model: 'history-fixture',
        supportsImages: true,
        baseURL: provider.url,
        apiKeyEnv: 'DUMMY_HISTORY_KEY',
      },
    ],
  })
)
const child = spawn(process.execPath, ['apps/server/src/index.ts'], {
  env: {
    ...process.env,
    AGENT_PORT: String(port),
    AGENT_PROFILES_FILE: profileFile,
    AGENT_WORKSPACES_FILE: '',
    AGENT_PROFILE: '',
    AGENT_DATA_DIR: dir,
    DUMMY_HISTORY_KEY: 'MOCK_KEY_ONLY',
    AGENT_PROVIDER: 'compatible',
    AGENT_MODEL: 'history-fixture',
    AGENT_BASE_URL: provider.url,
    AGENT_API_KEY: 'MOCK_KEY_ONLY',
    AGENT_PERMISSIONS: '',
    AGENT_WORKSPACE: '',
    AGENT_WORKSPACE_MODE: 'off',
    AGENT_TRUST_WORKSPACE_COMMANDS: '',
    AGENT_COMMAND_ISOLATION: 'trusted',
    AGENT_WORKSPACE_COMMANDS: '',
    AGENT_SEARCH_PROVIDER: 'none',
    AGENT_MCP_CONFIG: '',
    AGENT_SKILLS_DIR: '',
    AGENT_EXTENSIONS: '',
    AGENT_TRUST_LOCAL_EXTENSIONS: '',
    AGENT_PRESET: 'general',
    AGENT_CONTEXT_WINDOW: '128000',
  },
  stdio: 'inherit',
})
const exited = once(child, 'exit')
async function health() {
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(base + '/health')).ok) return
    } catch {
      /* 启动中 */
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw Error('服务启动超时')
}
async function fixture(count: number) {
  const messages: ModelMessage[] = []
  for (let i = 0; i < count / 10; i++) {
    const id = 'call-' + i
    const text = '第 ' + i + ' 组可复现附件文本'
    messages.push(
      {
        role: 'user',
        content: await prepareUserContent(
          '附件请求 ' + i,
          [{ name: 'note-' + i + '.txt', data: Buffer.from(text.repeat(10)).toString('base64') }],
          true
        ),
      },
      {
        role: 'assistant',
        content:
          '## Markdown 回答 ' + i + '\n- 项目 A\n- 项目 B\n\n```ts\nconst number = ' + i + '\n```',
      },
      { role: 'user', content: '工具请求 ' + i },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: id,
            toolName: 'read_file',
            input: { path: 'sample-' + i + '.txt' },
          },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolName: 'read_file',
            toolCallId: id,
            output: {
              type: 'text',
              value: ('第' + i + '组工具输出：').repeat(i % 5 === 0 ? 1000 : 100),
            },
          },
        ],
      },
      { role: 'assistant', content: '已经读取第 ' + i + ' 个结果。' },
      { role: 'user', content: '继续说明 ' + i },
      { role: 'assistant', content: '## 说明 ' + i + '\n具体内容与测试结果。' },
      { role: 'user', content: '最后总结 ' + i },
      { role: 'assistant', content: '历史标记 ' + i + ' 结束' }
    )
  }
  const response = await fetch(base + '/api/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  if (!response.ok) throw Error(await response.text())
  const { id } = (await response.json()) as { id: string }
  const db = new DatabaseSync(join(dir, 'workbench.sqlite'))
  try {
    // 仅构建基准 fixture；不写入用户数据库。模型消息与附件走现有真实协议。
    db.prepare('UPDATE sessions SET title=?, messages=? WHERE id=?').run(
      'History fixture ' + count,
      JSON.stringify(messages),
      id
    )
  } finally {
    db.close()
  }
  return { id, latest: '历史标记 ' + (count / 10 - 1) + ' 结束' }
}
function round(n: number) {
  return Math.round(n * 100) / 100
}
function percentile(arr: number[], p: number) {
  const sorted = arr.slice().sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] ?? 0
}
async function scrollFrames(page: Page) {
  return await page.evaluate(async () => {
    const conversation = document.getElementById('conversation')!
    const original = conversation.scrollTop
    const frames: number[] = []
    let last = performance.now()
    for (let i = 0; i < 48; i++) {
      // 连续 48 帧来回滚动已挂载列表，固定步长便于前后对照。
      conversation.scrollTop += i < 24 ? -72 : 72
      await new Promise<void>((r) => requestAnimationFrame(() => r()))
      const now = performance.now()
      frames.push(now - last)
      last = now
    }
    conversation.scrollTop = original
    return frames.slice(1)
  })
}
async function metric(page: Page, id: string, latest: string) {
  await page.addInitScript((value) => localStorage.setItem('aw-session', value), id)
  let requestCount = 0
  const requests: { path: string; bytes: number; durationMs: number }[] = []
  const pending: Promise<void>[] = []
  const startTimes = new Map<object, number>()
  page.on('request', (req) => {
    requestCount++
    startTimes.set(req, performance.now())
  })
  page.on('response', (res) => {
    const url = new URL(res.url())
    if (!url.pathname.startsWith('/api/')) return
    pending.push(
      (async () => {
        const bytes = (await res.body()).byteLength
        requests.push({
          path: url.pathname + url.search,
          bytes,
          durationMs: round(
            performance.now() - (startTimes.get(res.request()) ?? performance.now())
          ),
        })
      })()
    )
  })
  const start = performance.now()
  await page.goto(base, { waitUntil: 'domcontentloaded' })
  await page.getByText(latest, { exact: true }).waitFor({ state: 'visible' })
  const firstPaintMs = round(performance.now() - start)
  await page.waitForLoadState('networkidle')
  await Promise.all(pending)
  const initialRequestCount = requestCount
  const initialApi = requests.slice()
  const initial = await page.evaluate(() => ({
    domNodes: document.getElementById('messages')!.querySelectorAll('*').length,
    displayedEntries: document.querySelectorAll('#messages > article,#messages > details').length,
    bodyDomNodes: document.body.querySelectorAll('*').length,
    scrollHeight: document.getElementById('conversation')!.scrollHeight,
  }))
  const frames = await scrollFrames(page)
  const old = page.getByRole('button', { name: '加载更早消息' })
  let prepend: {
    ms: number
    entries: number
    apiBytes: number
    anchorDeltaPx: number | null
  } | null = null
  if (await old.count()) {
    await page.evaluate(() => {
      document.getElementById('conversation')!.scrollTop = 0
    })
    const anchor = page.locator('#messages > article').first()
    const anchorText = await anchor.textContent()
    const beforeY = (await anchor.boundingBox())?.y ?? null
    const beforeEntries = initial.displayedEntries
    const beforeApi = requests.length
    const t = performance.now()
    await old.click()
    await page.waitForFunction(
      (n) => document.querySelectorAll('#messages > article,#messages > details').length > n,
      beforeEntries
    )
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
    )
    const renderedMs = round(performance.now() - t)
    const afterY = await page.evaluate((value) => {
      const matches = Array.from(document.querySelectorAll('#messages > article')).filter(
        (el) => el.textContent === value
      )
      return matches.length === 1 ? matches[0].getBoundingClientRect().y : null
    }, anchorText)
    await page.waitForLoadState('networkidle')
    await Promise.all(pending)
    prepend = {
      ms: renderedMs,
      entries: await page.locator('#messages > article,#messages > details').count(),
      apiBytes: requests.slice(beforeApi).reduce((sum, r) => sum + r.bytes, 0),
      anchorDeltaPx: beforeY !== null && afterY !== null ? round(afterY - beforeY) : null,
    }
  }
  return {
    firstPaintMs,
    apiBytes: initialApi.reduce((sum, r) => sum + r.bytes, 0),
    apiRequests: initialApi.length,
    requests: initialRequestCount,
    detailRequests: initialApi.filter((r) => r.path.startsWith('/api/sessions/' + id)),
    ...initial,
    scrollFrameP50Ms: round(percentile(frames, 0.5)),
    scrollFrameP95Ms: round(percentile(frames, 0.95)),
    prepend,
  }
}
try {
  await health()
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  })
  try {
    const result = {
      commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      node: process.version,
      sqlite: process.versions.sqlite,
      chromium: browser.version(),
      platform: platform() + ' ' + release() + ' ' + arch(),
      cpus: cpus().length,
      memoryGiB: round(totalmem() / 1024 ** 3),
      viewport: '1440x900',
      repeats,
      counts,
      measurements: [] as { rawMessages: number; runs: Awaited<ReturnType<typeof metric>>[] }[],
    }
    for (const count of counts) {
      const { id, latest } = await fixture(count)
      const runs: Awaited<ReturnType<typeof metric>>[] = []
      for (let i = 0; i < repeats; i++) {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
        try {
          runs.push(await metric(await context.newPage(), id, latest))
        } finally {
          await context.close()
        }
      }
      result.measurements.push({ rawMessages: count, runs })
      console.log(
        'Measured',
        count,
        'raw messages',
        runs.map((r) => ({ ms: r.firstPaintMs, bytes: r.apiBytes }))
      )
    }
    if (provider.messages().length) throw Error('基准不应调用模型')
    const out = process.env.AW_HISTORY_REPORT || 'history-benchmark-result.json'
    await writeFile(out, JSON.stringify(result, null, 2) + '\n')
    console.log('Report:', out)
  } finally {
    await browser.close()
  }
} finally {
  child.kill('SIGTERM')
  await exited
  await provider.close()
  await rm(dir, { recursive: true, force: true })
}
