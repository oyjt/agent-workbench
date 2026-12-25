import { randomUUID } from 'node:crypto'
import {
  artifactCreateSchema,
  artifactIdSchema,
  artifactMaxFiles,
  artifactUpdateSchema,
  type Artifact,
  type ArtifactMeta,
} from '@agent-workbench/protocol/artifacts'
import type { AppStore, ChatRun } from './index.ts'

export class ArtifactConflictError extends Error {}

const meta = (row: Record<string, unknown>): ArtifactMeta => ({
  id: String(row.id),
  name: String(row.name),
  version: Number(row.version),
  size: Number(row.size),
  created: Number(row.created),
  updated: Number(row.updated),
})

/** 仅操作当前会话的数据库文本产物，绝不访问工作区或任意宿主路径。 */
export function listArtifacts(store: AppStore, session: string): ArtifactMeta[] {
  store.session(session)
  return store.db
    .prepare(
      'SELECT id,name,version, length(CAST(content AS BLOB)) AS size,created,updated FROM artifacts WHERE session=? ORDER BY updated DESC,id'
    )
    .all(session)
    .map(meta)
}

export function readArtifact(store: AppStore, session: string, id: string): Artifact {
  const row = store.db
    .prepare(
      'SELECT id,name,version,content,length(CAST(content AS BLOB)) AS size,created,updated FROM artifacts WHERE session=? AND id=?'
    )
    .get(session, artifactIdSchema.parse(id))
  if (!row) throw new ArtifactConflictError('当前会话中没有此产物')
  return { ...meta(row), content: String(row.content) }
}

function running(store: AppStore, run: ChatRun) {
  if (
    !store.db
      .prepare("SELECT 1 FROM chat_runs WHERE session=? AND id=? AND status='running' AND owner=?")
      .get(run.session, run.id, store.owner)
  )
    throw new ArtifactConflictError('当前任务不允许修改产物')
}

function metadata(artifact: Artifact): ArtifactMeta {
  const { content: _, ...result } = artifact
  return result
}

export function createArtifact(store: AppStore, run: ChatRun, value: unknown): ArtifactMeta {
  const input = artifactCreateSchema.parse(value)
  return store.transaction(() => {
    running(store, run)
    const count = Number(
      store.db.prepare('SELECT count(*) AS n FROM artifacts WHERE session=?').get(run.session)?.n
    )
    if (count >= artifactMaxFiles) throw new ArtifactConflictError('已达每个会话的 32 项产物上限')
    if (
      store.db
        .prepare('SELECT 1 FROM artifacts WHERE session=? AND name=?')
        .get(run.session, input.name)
    )
      throw new ArtifactConflictError('同名产物已存在，请读取后更新')
    const id = randomUUID(),
      now = Date.now()
    store.db
      .prepare(
        'INSERT INTO artifacts(id,session,origin_run,name,content,version,created,updated) VALUES(?,?,?,?,?,1,?,?)'
      )
      .run(id, run.session, run.id, input.name, input.content, now, now)
    return metadata(readArtifact(store, run.session, id))
  })
}

/** 使用版本比较更新，避免模型或其他窗口基于过时正文覆盖用户修改。 */
export function updateArtifact(
  store: AppStore,
  session: string,
  id: string,
  value: unknown,
  run?: ChatRun
): ArtifactMeta {
  const input = artifactUpdateSchema.parse(value)
  return store.transaction(() => {
    if (run) {
      if (run.session !== session) throw new ArtifactConflictError('任务不属于此会话')
      running(store, run)
    } else if (store.session(session).archived || store.activeRow(session)) {
      throw new ArtifactConflictError('请结束未完成任务并恢复归档会话后再编辑')
    }
    if (
      store.db
        .prepare(
          'UPDATE artifacts SET content=?,version=version+1,updated=? WHERE session=? AND id=? AND version=?'
        )
        .run(input.content, Date.now(), session, artifactIdSchema.parse(id), input.expectedVersion)
        .changes !== 1
    )
      throw new ArtifactConflictError('产物不存在或版本已变化，请重新打开')
    return metadata(readArtifact(store, session, id))
  })
}
