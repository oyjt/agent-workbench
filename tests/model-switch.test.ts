import { it, expect } from 'vitest'
import { AppStore } from '@agent-workbench/core/storage/index'
import { modelBinding } from '@agent-workbench/core/storage/scope'
import { streamChat } from '@agent-workbench/core/agent/chat'
import { createModel } from '@agent-workbench/core/providers/index'
import { tool, type ModelMessage } from 'ai'
import { z } from 'zod'
import { startWebModel } from './fixtures/web-model.ts'

const binding = { safetyScope: 'policy-a', serviceScope: 'provider-a' }
const destination = {
  profile: 'new',
  workspace: 'w',
  scope: 'scope-new',
  binding,
  supportsImages: false,
}
function save(store: AppStore, id: string, messages: ModelMessage[]) {
  store.ensureSession(id, 'scope-old', 'old', 'w', binding)
  const run = store.start(id, '初始')
  store.complete(run, messages)
}
it('安全模型分支：历史完整、源权限不扩大、图片和推理签名拒绝、无半成品分支', () => {
  const store = new AppStore()
  try {
    const history: ModelMessage[] = [
      { role: 'user', content: '原始问题' },
      { role: 'assistant', content: '原始答案' },
    ]
    save(store, 'text', history)
    store.switchModel('text', 'branch', {
      ...destination,
      binding: { ...binding, serviceScope: 'provider-b' },
    })
    expect(store.session('branch')).toMatchObject({
      profile: 'new',
      workspace: 'w',
      parentSession: 'text',
    })
    expect(store.history('branch')).toEqual(history)
    expect(store.listRuns('branch')).toEqual([])
    expect(store.session('text').profile).toBe('old')
    expect(store.history('text')).toEqual(history)
    expect(() => store.switchModel('text', 'bad', { ...destination, workspace: 'other' })).toThrow(
      /工作区/
    )
    expect(() =>
      store.switchModel('text', 'bad', {
        ...destination,
        binding: { ...binding, safetyScope: 'changed' },
      })
    ).toThrow(/权限/)
    expect(() => store.session('bad')).toThrow()
    save(store, 'image', [
      {
        role: 'user',
        content: [
          { type: 'text', text: '图片' },
          { type: 'file', mediaType: 'image/png', data: 'aGVsbG8=' },
        ],
      },
    ])
    expect(() => store.switchModel('image', 'bad-image', destination)).toThrow(/附件/)
    store.switchModel('image', 'ok-image', { ...destination, supportsImages: true })
    expect(store.history('ok-image')).toEqual(store.history('image'))
    save(store, 'reason', [
      { role: 'user', content: '思考' },
      {
        role: 'assistant',
        content: [
          {
            type: 'reasoning',
            text: '签名推理',
            providerOptions: { anthropic: { signature: 'signed' } },
          },
        ],
      },
    ])
    expect(() =>
      store.switchModel('reason', 'bad-reason', {
        ...destination,
        binding: { ...binding, serviceScope: 'provider-b' },
      })
    ).toThrow(/供应商/)
    save(store, 'orphan', [
      {
        role: 'assistant',
        content: [{ type: 'tool-call', toolName: 'fake', toolCallId: 'x', input: {} }],
      },
    ])
    expect(() => store.switchModel('orphan', 'bad-pair', destination)).toThrow(/未闭合/)
    expect(() => store.session('bad-pair')).toThrow()
    const running = store.start('text', '未完成')
    expect(() => store.switchModel('text', 'bad-running', destination)).toThrow(/未完成/)
    store.pause(running)
    expect(() => store.switchModel('text', 'bad-paused', destination)).toThrow(/未完成/)
    store.abandon('text')
    store.updateSession('text', { archived: true })
    expect(() => store.switchModel('text', 'bad-archived', destination)).toThrow(/不可切换/)
  } finally {
    store.close()
  }
})
it('只读历史的权限需能独立核实；不对旧会话回填绑定', () => {
  const store = new AppStore()
  try {
    store.ensureSession('legacy', 'scope-old', 'old', 'w')
    expect(store.modelBinding('legacy')).toBeUndefined()
    expect(() => store.switchModel('legacy', 'blocked', destination)).toThrow(/权限/)
    expect(() =>
      store.switchModel('legacy', 'invalid', destination, { scope: 'wrong', binding })
    ).toThrow(/权限/)
    store.switchModel('legacy', 'verified', destination, { scope: 'scope-old', binding })
    expect(store.modelBinding('legacy')).toBeUndefined()
    expect(store.modelBinding('verified')).toEqual(binding)
    store.ensureSession('unknown', 'scope-old', 'old', 'w', binding)
    const run = store.start('unknown', '未知副作用')
    store.claimEffect(run.id, 'x', 'external_write', { value: 'side effect' })
    store.uncertainEffect(run.id, 'x')
    store.pause(run)
    store.abandon('unknown')
    expect(() => store.switchModel('unknown', 'blocked-unknown', destination)).toThrow(/未核实/)
  } finally {
    store.close()
  }
})
it('本地真实兼容 SDK：已审批工具有真实结果，安全分支后发送下一轮不执行旧工具', async () => {
  const provider = await startWebModel(),
    store = new AppStore()
  const config = {
    provider: 'compatible' as const,
    model: 'former',
    baseURL: provider.url,
    apiKey: 'fixture-only',
  }
  let executions = 0
  const env = {
    tools: {
      replace_text: tool({
        description: '测试写操作',
        inputSchema: z.object({
          path: z.string(),
          expectedSha: z.string(),
          oldText: z.string(),
          newText: z.string(),
        }),
        execute: () => {
          executions++
          return { changed: true }
        },
      }),
    },
    policy: {},
    close: async () => {},
  }
  try {
    store.ensureSession('source', 'scope-old', 'old', 'w', binding)
    const run = store.start('source', '使用工具修改文件')
    expect((await streamChat(store, run, createModel(config), env, 64000, () => {})).status).toBe(
      'awaiting'
    )
    const approval = store.pending(run.id)[0]
    store.decide('source', approval.id, true)
    expect(
      (await streamChat(store, store.claim('source'), createModel(config), env, 64000, () => {}))
        .status
    ).toBe('completed')
    expect(executions).toBe(1)
    const original = store.history('source')
    store.switchModel('source', 'target', destination)
    expect(store.history('target')).toEqual(original)
    expect(store.listRuns('target')).toEqual([])
    expect(store.state('target').status).toBe('idle')
    expect(
      Number(
        store.db
          .prepare(
            'SELECT count(*) AS n FROM chat_approvals WHERE run IN (SELECT id FROM chat_runs WHERE session=?)'
          )
          .get('target')?.n
      )
    ).toBe(0)
    const next = store.start('target', '后续普通回答')
    expect(
      (
        await streamChat(
          store,
          next,
          createModel({ ...config, model: 'new' }),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('completed')
    expect(provider.body().model).toBe('new')
    expect(JSON.stringify(provider.messages())).toContain('使用工具修改文件')
    expect(JSON.stringify(provider.messages())).toContain('replace_text')
    expect(executions).toBe(1)
    expect(store.history('source')).toEqual(original)
  } finally {
    store.close()
    await provider.close()
  }
}, 30000)
it('模型原生搜索能力写入安全指纹，未获授权不会扩大能力', async () => {
  const env = { AGENT_SEARCH_PROVIDER: 'native', AGENT_PRESET: 'general' }
  const ordinary = await modelBinding(
    { provider: 'compatible', model: 'local', baseURL: 'https://example.com/v1' },
    {},
    env
  )
  const native = await modelBinding({ provider: 'openai-responses', model: 'gpt-5' }, {}, env)
  expect(ordinary.safetyScope).not.toBe(native.safetyScope)
  const denied = { ...env, AGENT_PERMISSIONS: '{"tools":{"web_search":"deny"}}' }
  const first = await modelBinding(
    { provider: 'compatible', model: 'local', baseURL: 'https://example.com/v1' },
    {},
    denied
  )
  const second = await modelBinding({ provider: 'openai-responses', model: 'gpt-5' }, {}, denied)
  expect(first.safetyScope).toBe(second.safetyScope)
})
