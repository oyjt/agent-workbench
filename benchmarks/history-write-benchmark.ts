/** 权威历史写入对比：同一离线 fixture、真实 AppStore 生命周期，无模型或外部请求。 */
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import { AppStore } from '@agent-workbench/core/storage/index'
import type { ModelMessage } from 'ai'
import { historyFixture, seedHistory } from './history-fixture.ts'

const round = (n: number) => Math.round(n * 100) / 100
function size(path: string) {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}
function sizes(path: string) {
  return { databaseBytes: size(path), walBytes: size(path + '-wal'), shmBytes: size(path + '-shm') }
}
async function child(count: number) {
  const dir = await mkdtemp(join(tmpdir(), 'aw-history-write-'))
  const db = join(dir, 'history.sqlite')
  const fixture = await historyFixture(count)
  const store = new AppStore(db)
  const metrics: Record<
    string,
    {
      wallMs: number
      cpuMs: number
      databaseBytes: number
      walBytes: number
      shmBytes: number
      databaseDeltaBytes: number
      walDeltaBytes: number
      rawMessageCount?: number
      rawMessageJsonBytes?: number
    }
  > = {}
  function step<T>(label: string, fn: () => T, raw?: readonly ModelMessage[]) {
    const before = sizes(db),
      start = performance.now(),
      cpu = process.cpuUsage()
    const result = fn()
    const wallMs = round(performance.now() - start),
      used = process.cpuUsage(cpu)
    const after = sizes(db)
    // 文件长度变化仅是观测值：SQLite WAL 可复用页，不能当作实际物理写入字节总量。
    metrics[label] = {
      wallMs,
      cpuMs: round((used.user + used.system) / 1000),
      ...after,
      databaseDeltaBytes: after.databaseBytes - before.databaseBytes,
      walDeltaBytes: after.walBytes - before.walBytes,
      ...(raw
        ? {
            rawMessageCount: raw.length,
            rawMessageJsonBytes: Buffer.byteLength(JSON.stringify(raw)),
          }
        : {}),
    }
    return result
  }
  try {
    step('ensureSession', () => store.ensureSession('fixture', 'fixture-scope'))
    step('seed', () => seedHistory(store, 'fixture', fixture), fixture.messages)
    const run = step('start', () => store.start('fixture', '追加一轮实际输入'))
    step('attempt', () => store.attempt(run))
    const reasoning = '本地可复现推理文本',
      citation = '本地实际来源标注文字'
    const firstCheckpoint: ModelMessage[] = [
      ...run.messages,
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: reasoning },
          { type: 'text', text: citation },
        ],
      },
    ]
    step('checkpoint', () => store.checkpoint(run, firstCheckpoint, 'call-1'), firstCheckpoint)
    const ordinal = run.messages.flatMap((m) =>
      Array.isArray(m.content) ? m.content.filter((p) => p.type === 'reasoning' && p.text) : []
    ).length
    step('reasoningTiming', () => store.recordReasoningTiming(run.id, ordinal, 10, reasoning))
    const source = { url: 'https://example.com/local-fixture', title: '本地离线来源 fixture' }
    step('webSource', () => store.recordWebSource(run.id, source))
    step('webCitation', () => store.recordWebCitation(run.id, citation, [source.url]))
    const final: ModelMessage[] = [...firstCheckpoint, { role: 'assistant', content: '最终回答' }]
    step('finalCheckpoint', () => store.checkpoint(run, final, 'call-2'), final)
    step('complete', () => store.complete(run, final), final)
    if (JSON.stringify(store.history('fixture')) !== JSON.stringify(final))
      throw Error('权威历史变化')
    const beforeClose = sizes(db),
      peakRssKiB = process.resourceUsage().maxRSS
    store.close()
    return { count, metrics, beforeClose, afterClose: sizes(db), peakRssKiB }
  } finally {
    try {
      store.close()
    } catch {
      /* 已关闭 */
    }
    await rm(dir, { recursive: true, force: true })
  }
}
if (process.argv[2] === '--child') {
  console.log(JSON.stringify(await child(Number(process.argv[3]))))
} else {
  const repeats = Number(process.env.AW_HISTORY_REPEAT || 3)
  const counts = (process.env.AW_HISTORY_COUNTS || '100,1000,5000,10000').split(',').map(Number)
  const results = []
  for (const count of counts) {
    const samples = []
    for (let rep = 0; rep < repeats; rep++) {
      const result = JSON.parse(
        execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--child', String(count)], {
          encoding: 'utf8',
          maxBuffer: 8 * 1024 * 1024,
          timeout: 120000,
          stdio: ['ignore', 'pipe', 'inherit'],
        })
      ) as Awaited<ReturnType<typeof child>>
      samples.push(result)
      console.error(
        'write benchmark',
        count,
        rep + 1,
        JSON.stringify(
          Object.fromEntries(Object.entries(result.metrics).map(([key, m]) => [key, m.wallMs]))
        )
      )
    }
    results.push({ count, samples })
  }
  const report = {
    node: process.version,
    platform: process.platform,
    repeats,
    description:
      'Actual AppStore write lifecycle, same synthetic authoritative messages, fixture generation outside measured steps; wall/CPU excludes filesystem-size measurement and raw JSON byte counting. Database/WAL/SHM logical file lengths/deltas, not physical IO bytes. Fresh process each repetition.',
    results,
  }
  if (process.env.AW_HISTORY_WRITE_OUTPUT)
    await writeFile(process.env.AW_HISTORY_WRITE_OUTPUT, JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report))
}
