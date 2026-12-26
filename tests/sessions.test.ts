import { it, expect } from 'vitest'
import { AppStore } from '@agent-workbench/core/storage/index'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

it('会话元数据、搜索归档、分支独立、删除级联与导入边界', () => {
  const store = new AppStore()
  try {
    store.ensureSession('original', 'scope', 'profile', 'project')
    const run = store.start('original', '分析设计')
    store.complete(run, [...run.messages, { role: 'assistant', content: '方案 A' }])
    const second = store.start('original', '执行计划')
    store.complete(second, [...second.messages, { role: 'assistant', content: '已经完成' }])
    store.updateSession('original', { title: '工作台设计', pinned: true })
    expect(store.listSessionOverview('scope', '设计')[0]).toMatchObject({
      title: '工作台设计',
      pinned: true,
      compatible: true,
    })
    expect(store.listSessionOverview('scope', '已经完成')).toHaveLength(1)
    expect(() => store.forkSession('original', 'bad', 1)).toThrow()
    store.forkSession('original', 'branch', 2)
    expect(store.session('branch')).toMatchObject({
      parentSession: 'original',
      parentMessage: 2,
      profile: 'profile',
      workspace: 'project',
    })
    expect(store.history('branch')).toEqual(store.history('original').slice(0, 2))
    expect(store.listRuns('branch')).toEqual([])
    expect(store.history('original')).toHaveLength(4)
    store.updateSession('original', { archived: true })
    expect(store.listSessionOverview('scope')).toHaveLength(1)
    expect(store.listSessionOverview('scope', '', true)).toHaveLength(1)
    expect(() => store.start('original', '归档不可运行')).toThrow()
    store.updateSession('original', { archived: false })
    const active = store.start('branch', '未完成')
    expect(() => store.deleteSession('branch')).toThrow()
    expect(() => store.forkSession('branch', 'pending')).toThrow()
    store.pause(active)
    store.abandon('branch')
    store.deleteSession('branch')
    expect(() => store.session('branch')).toThrow()
    expect(
      store.db.prepare('SELECT count(*) AS n FROM chat_runs WHERE session=?').get('branch')?.n
    ).toBe(0)
    expect(() =>
      store.importTranscript('unsafe', 'scope', undefined, undefined, '导入', [
        { role: 'system', content: '不允许' },
      ])
    ).toThrow()
    store.importTranscript('imported', 'scope', 'profile', 'project', '导入', [
      { role: 'user', content: '文本' },
      { role: 'assistant', content: '回答' },
    ])
    expect(store.history('imported')).toHaveLength(2)
    expect(store.listRuns('imported')).toEqual([])
  } finally {
    store.close()
  }
})
it('旧版文件明确拒绝，原数据库不迁移或清空', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-old-schema-')),
    path = join(dir, 'old.sqlite')
  try {
    const db = new DatabaseSync(path)
    db.exec("CREATE TABLE sessions(id TEXT); INSERT INTO sessions VALUES('old');")
    db.close()
    expect(() => new AppStore(path)).toThrow('旧版数据库')
    const original = new DatabaseSync(path)
    try {
      expect(original.prepare('SELECT id FROM sessions').get()?.id).toBe('old')
    } finally {
      original.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('真实会话分支关系保留路径、0 索引、已归档和删除父会话，不读取消息；有环及上限终止', () => {
  const store = new AppStore()
  try {
    store.ensureSession('root', 'scope', 'profile', 'workspace')
    const run = store.start('root', '私密原始内容')
    store.complete(run, [...run.messages, { role: 'assistant', content: '完成' }])
    store.updateSession('root', { title: '独立标题' })
    store.forkSession('root', 'edit', 0)
    store.forkSession('root', 'full')
    store.forkSession('edit', 'nested')
    store.updateSession('full', { archived: true })
    const tree = store.sessionLineage('nested')
    expect(tree).toMatchObject({
      requested: 'nested',
      root: 'root',
      top: 'root',
      cycle: false,
      truncated: false,
    })
    expect(tree.nodes.find((n) => n.id === 'edit')).toMatchObject({
      parentSession: 'root',
      parentMessage: 0,
    })
    expect(tree.nodes.find((n) => n.id === 'full')).toMatchObject({
      archived: true,
      parentSession: 'root',
    })
    expect(tree.nodes.map((n) => n.id).sort()).toEqual(['edit', 'full', 'nested', 'root'])
    expect(JSON.stringify(tree)).not.toContain('私密原始内容')
    expect(store.listRuns('nested')).toHaveLength(0)
    for (let i = 0; i < 110; i++) store.forkSession('root', 'wide-' + i)
    const bounded = store.sessionLineage('nested')
    expect(bounded.nodes).toHaveLength(100)
    expect(bounded.truncated).toBe(true)
    expect(bounded.nodes.map((n) => n.id)).toEqual(
      expect.arrayContaining(['root', 'edit', 'nested'])
    )
    store.deleteSession('root')
    const orphan = store.sessionLineage('nested')
    expect(orphan).toMatchObject({ missingParent: 'root', top: 'edit', truncated: true })
    expect(orphan.root).toBeUndefined()
    expect(orphan.nodes.some((n) => n.id === 'root')).toBe(false)
    expect(orphan.nodes.some((n) => n.id === 'full')).toBe(true)
    store.db.prepare('UPDATE sessions SET parent_session=? WHERE id=?').run('nested', 'edit')
    const corrupt = store.sessionLineage('nested')
    expect(corrupt.cycle).toBe(true)
    expect(corrupt.nodes).toHaveLength(2)
    expect(() => store.sessionLineage('missing')).toThrow('会话不存在')
  } finally {
    store.close()
  }
})
