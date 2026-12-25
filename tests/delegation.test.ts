import { it, expect } from 'vitest'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { AppStore } from '@agent-workbench/core/storage/index'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { streamChat } from '@agent-workbench/core/agent/chat'
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
}
type Stream = Awaited<ReturnType<MockLanguageModelV4['doStream']>>
const call = (id: string, name: string, input: unknown): Stream => ({
  stream: simulateReadableStream({
    chunks: [
      { type: 'tool-call', toolCallId: id, toolName: name, input: JSON.stringify(input) },
      { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
    ],
  }),
})
const answer = (text: string): Stream => ({
  stream: simulateReadableStream({
    chunks: [
      { type: 'text-start', id: 't' },
      { type: 'text-delta', id: 't', delta: text },
      { type: 'text-end', id: 't' },
      { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
    ],
  }),
})
it('批准委派后两个独立只读 Agent 并发调用真实 SDK，父级不泄漏历史、禁止递归与写入', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-child-')),
    store = new AppStore()
  const env = await openEnvironment({ AGENT_WORKSPACE: dir, AGENT_WORKSPACE_MODE: 'edit' })
  try {
    await writeFile(join(dir, 'readme.txt'), '实际项目文件')
    store.ensureSession('parent', 'scope')
    let run = store.start('parent', '父任务私有历史')
    const tasks = ['研究甲', '研究乙']
    expect(
      (
        await streamChat(
          store,
          run,
          new MockLanguageModelV4({ doStream: async () => call('child-1', 'delegate', { tasks }) }),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('awaiting')
    expect(store.children(run.id)).toEqual([])
    store.decide('parent', store.pending(run.id)[0].id, true)
    run = store.claim('parent')
    let active = 0,
      maxActive = 0,
      children = 0
    const model = new MockLanguageModelV4({
      doStream: async (opts) => {
        const prompt = JSON.stringify(opts.prompt)
        if (prompt.includes('独立只读子任务')) {
          expect(prompt).not.toContain('父任务私有历史')
          const names = opts.tools?.map((t) => ('name' in t ? t.name : '')) ?? []
          for (const name of [
            'replace_text',
            'create_file',
            'project_command',
            'delegate',
            'start_job',
          ])
            expect(names).not.toContain(name)
          expect(names).toContain('read_file')
          if (!prompt.includes('实际项目文件')) {
            active++
            maxActive = Math.max(maxActive, active)
            children++
            await new Promise((r) => setTimeout(r, 40))
            active--
            return call('read-' + children, 'read_file', { path: 'readme.txt' })
          }
          return answer('已核实项目文件')
        }
        expect(prompt).toContain('已核实项目文件')
        return answer('父任务汇总完成')
      },
    })
    expect((await streamChat(store, run, model, env, 64000, () => {})).status).toBe('completed')
    expect(children).toBe(2)
    expect(maxActive).toBe(2)
    const results = store.children(run.id)
    expect(results.map((x) => x.status)).toEqual(['completed', 'completed'])
    expect(new Set(results.map((x) => x.session)).size).toBe(2)
    expect(
      store.history(results[0].session).some((m) => JSON.stringify(m).includes('已核实项目文件'))
    ).toBe(true)
  } finally {
    await env.close()
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})
it('真实后台命令需 SDK 审批，完成后持久化，取消只能操作自己的任务', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-jobs-')),
    store = new AppStore(join(dir, 'jobs.sqlite'))
  const env = await openEnvironment({
    AGENT_WORKSPACE: dir,
    AGENT_WORKSPACE_MODE: 'edit',
    AGENT_TRUST_WORKSPACE_COMMANDS: '1',
    AGENT_COMMAND_ISOLATION: 'trusted',
    AGENT_WORKSPACE_COMMANDS: JSON.stringify({
      check: [process.execPath, '-e', 'setTimeout(()=>console.log("real-background"),300)'],
      slow: [process.execPath, '-e', 'setTimeout(()=>{},30000)'],
    }),
  })
  try {
    store.ensureSession('s', 'scope')
    let run = store.start('s', '后台测试')
    expect(
      (
        await streamChat(
          store,
          run,
          new MockLanguageModelV4({
            doStream: async () => call('job1', 'start_job', { name: 'check' }),
          }),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('awaiting')
    expect(store.jobs('s')).toHaveLength(0)
    store.decide('s', store.pending(run.id)[0].id, true)
    run = store.claim('s')
    expect(
      (
        await streamChat(
          store,
          run,
          new MockLanguageModelV4({ doStream: async () => answer('后台已启动') }),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('completed')
    expect(store.jobs('s')[0].status).toBe('running')
    await expect.poll(() => store.jobs('s')[0].status, { timeout: 5000 }).toBe('succeeded')
    expect(JSON.stringify(store.jobs('s')[0].output)).toContain('real-background')
    expect(store.jobs('other')).toEqual([])
    const second = store.start('s', '取消慢命令')
    const id = env.jobs!.start(store, second, 'slow').id!
    await expect(env.jobs!.cancel(store, 'other', id)).rejects.toThrow()
    expect((await env.jobs!.cancel(store, 's', id))?.status).toBe('interrupted')
    await env.close()
    store.close()
    const reopened = new AppStore(join(dir, 'jobs.sqlite'))
    try {
      expect(
        reopened
          .jobs('s')
          .map((j) => j.status)
          .sort()
      ).toEqual(['interrupted', 'succeeded'])
    } finally {
      reopened.close()
    }
  } finally {
    await env.close()
    try {
      store.close()
    } catch {}
    await rm(dir, { recursive: true, force: true })
  }
}, 15_000)
it('真实子进程退出后的任务状态不确定，不会自动启动命令', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-job-crash-')),
    db = join(dir, 'job.sqlite')
  try {
    await writeFile(
      join(dir, 'command.mjs'),
      "import {appendFileSync} from 'node:fs'; appendFileSync('marker.txt','started\\n'); setTimeout(()=>appendFileSync('marker.txt','done\\n'),400);"
    )
    const source = `
   import {AppStore} from '@agent-workbench/core/storage/index';
   import {openEnvironment} from '@agent-workbench/core/agent/environment';
   import {existsSync} from 'node:fs';
   import {join} from 'node:path';
   const dir=process.argv[2],store=new AppStore(process.argv[1]);
   const env=await openEnvironment({AGENT_WORKSPACE:dir,AGENT_WORKSPACE_MODE:'edit',AGENT_TRUST_WORKSPACE_COMMANDS:'1',AGENT_COMMAND_ISOLATION:'trusted',AGENT_WORKSPACE_COMMANDS:JSON.stringify({check:[process.execPath,'command.mjs']})});
   store.ensureSession('s','scope');const run=store.start('s','crash');
   env.jobs.start(store,run,'check');
   while(!existsSync(join(dir,'marker.txt')))await new Promise(r=>setTimeout(r,10));
   process.exit(17);
  `
    try {
      execFileSync(process.execPath, ['--input-type=module', '-e', source, db, dir], {
        cwd: process.cwd(),
        timeout: 10000,
      })
      throw Error('expected crash')
    } catch (e) {
      expect((e as { status?: number }).status).toBe(17)
    }
    await expect
      .poll(() => readFile(join(dir, 'marker.txt'), 'utf8'), { timeout: 5000 })
      .toBe('started\ndone\n')
    const store = new AppStore(db)
    try {
      expect(store.jobs('s')[0].status).toBe('interrupted')
      expect(store.jobs('s')).toHaveLength(1)
      expect(store.events('s', store.jobs('s')[0].run).map((e) => e.type)).toContain(
        'job.interrupted'
      )
    } finally {
      store.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 20_000)
