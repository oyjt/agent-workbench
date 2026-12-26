import { randomUUID } from 'node:crypto'
import {
  artifactCreateSchema,
  artifactContentSchema,
  artifactVersionSchema,
  artifactMaxVersions,
  type ArtifactVersionList,
  artifactIdSchema,
  artifactMaxFiles,
  artifactMaxBinaryBytes,
  binaryArtifactNameSchema,
  artifactUpdateSchema,
  type Artifact,
  type ArtifactMeta,
} from '@agent-workbench/protocol/artifacts'
import {
  documentMediaTypeForName,
  type DocumentMediaType,
} from '@agent-workbench/protocol/attachments'
import type { AppStore, ChatRun } from './index.ts'

export class ArtifactConflictError extends Error {}

const meta = (row: Record<string, unknown>): ArtifactMeta => {
  const name = String(row.name)
  const mediaType = row.kind === 'blob' ? documentMediaTypeForName(name) : undefined
  if (row.kind === 'blob' && !mediaType) throw new ArtifactConflictError('产物类型无效')
  return {
    id: String(row.id),
    name,
    version: Number(row.version),
    size: Number(row.size),
    created: Number(row.created),
    updated: Number(row.updated),
    ...(mediaType ? { mediaType } : {}),
  }
}
const columns =
  'id,name,version,typeof(content) AS kind,length(CAST(content AS BLOB)) AS size,created,updated'

/** 同一会话、同一表、同一版本边界；SQLite TEXT affinity 同时支持真实 BLOB。 */
export function listArtifacts(store: AppStore, session: string): ArtifactMeta[] {
  store.session(session)
  return store.db
    .prepare('SELECT ' + columns + ' FROM artifacts WHERE session=? ORDER BY updated DESC,id')
    .all(session)
    .map(meta)
}

export function readArtifact(store: AppStore, session: string, id: string): Artifact {
  // 二进制字节绝不离开下载接口；工具结果及会话 JSON 只有元数据。
  const row = store.db
    .prepare(
      'SELECT ' +
        columns +
        ",CASE WHEN typeof(content)='text' THEN content END AS text_content FROM artifacts WHERE session=? AND id=?"
    )
    .get(session, artifactIdSchema.parse(id))
  if (!row) throw new ArtifactConflictError('当前会话中没有此产物')
  const metadata = meta(row)
  if (metadata.mediaType) return { ...metadata, mediaType: metadata.mediaType }
  if (typeof row.text_content !== 'string') throw new ArtifactConflictError('产物正文无效')
  return { ...metadata, mediaType: undefined, content: row.text_content }
}

/** 当前与已经保存的历史文本版本一次有序读取；旧项目中缺失的版本不补造。 */
export function listArtifactVersions(
  store: AppStore,
  session: string,
  id: string
): ArtifactVersionList {
  const key = artifactIdSchema.parse(id)
  const rows = store.db
    .prepare(`
    SELECT a.version, length(CAST(a.content AS BLOB)) AS size,a.updated,1 AS current
    FROM artifacts a WHERE a.session=? AND a.id=? AND typeof(a.content)='text'
    UNION ALL
    SELECT v.version,length(CAST(v.content AS BLOB)),v.updated,0
    FROM artifact_versions v JOIN artifacts a ON a.id=v.artifact
    WHERE a.session=? AND a.id=? AND typeof(a.content)='text'
    ORDER BY version DESC LIMIT ?
  `)
    .all(session, key, session, key, artifactMaxVersions + 1)
  const current = rows.find((row) => row.current === 1)
  if (!current || rows.length > artifactMaxVersions)
    throw new ArtifactConflictError('当前会话中没有此文本产物或版本记录无效')
  return {
    currentVersion: Number(current.version),
    versions: rows.map((row) => ({
      version: Number(row.version),
      size: Number(row.size),
      updated: Number(row.updated),
      current: row.current === 1,
    })),
  }
}

/** 严格按会话和不可变版本读取，不接受二进制，也不回退到最新版本。 */
export function readArtifactVersion(
  store: AppStore,
  session: string,
  id: string,
  version: number
): ArtifactMeta & { mediaType?: undefined; content: string } {
  const key = artifactIdSchema.parse(id),
    selected = artifactVersionSchema.parse(version)
  const row = store.db
    .prepare(`
    SELECT a.id,a.name,a.version,length(CAST(a.content AS BLOB)) AS size,a.created,a.updated,a.content
    FROM artifacts a WHERE a.session=? AND a.id=? AND a.version=? AND typeof(a.content)='text'
    UNION ALL
    SELECT a.id,a.name,v.version,length(CAST(v.content AS BLOB)),a.created,v.updated,v.content
    FROM artifact_versions v JOIN artifacts a ON a.id=v.artifact
    WHERE a.session=? AND a.id=? AND v.version=? AND typeof(a.content)='text'
  `)
    .get(session, key, selected, session, key, selected)
  if (
    !row ||
    typeof row.content !== 'string' ||
    !artifactContentSchema.safeParse(row.content).success
  )
    throw new ArtifactConflictError('文本产物版本不存在或不可读取')
  return { ...meta(row), mediaType: undefined, content: row.content }
}

export function readArtifactDownload(store: AppStore, session: string, id: string) {
  const row = store.db
    .prepare('SELECT ' + columns + ',content FROM artifacts WHERE session=? AND id=?')
    .get(session, artifactIdSchema.parse(id))
  if (!row) throw new ArtifactConflictError('当前会话中没有此产物')
  const metadata = meta(row)
  if (metadata.mediaType) {
    if (
      !(row.content instanceof Uint8Array) ||
      row.content.byteLength <= 0 ||
      row.content.byteLength > artifactMaxBinaryBytes
    )
      throw new ArtifactConflictError('二进制产物无效')
    return { ...metadata, mediaType: metadata.mediaType, bytes: row.content }
  }
  if (typeof row.content !== 'string') throw new ArtifactConflictError('产物正文无效')
  return { ...metadata, mediaType: undefined, text: row.content }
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

function insertArtifact(
  store: AppStore,
  run: ChatRun,
  name: string,
  content: string | Uint8Array
): ArtifactMeta {
  return store.transaction(() => {
    running(store, run)
    const count = Number(
      store.db.prepare('SELECT count(*) AS n FROM artifacts WHERE session=?').get(run.session)?.n
    )
    if (count >= artifactMaxFiles) throw new ArtifactConflictError('已达每个会话的 32 项产物上限')
    if (
      store.db.prepare('SELECT 1 FROM artifacts WHERE session=? AND name=?').get(run.session, name)
    )
      throw new ArtifactConflictError('同名产物已存在，请选择其他文件名或读取文本后更新')
    const id = randomUUID(),
      now = Date.now()
    store.db
      .prepare(
        'INSERT INTO artifacts(id,session,origin_run,name,content,version,created,updated) VALUES(?,?,?,?,?,1,?,?)'
      )
      .run(id, run.session, run.id, name, content, now, now)
    return metadata(readArtifact(store, run.session, id))
  })
}

export function createArtifact(store: AppStore, run: ChatRun, value: unknown): ArtifactMeta {
  const input = artifactCreateSchema.parse(value)
  return insertArtifact(store, run, input.name, input.content)
}

/** 仅用于已经由受控文档生成器独立校验的真实内存文件；无任意上传入口。 */
export function createDocumentArtifact(
  store: AppStore,
  run: ChatRun,
  value: { name: string; mediaType: DocumentMediaType; bytes: Uint8Array }
): ArtifactMeta {
  const name = binaryArtifactNameSchema.parse(value.name)
  if (
    documentMediaTypeForName(name) !== value.mediaType ||
    !value.bytes.byteLength ||
    value.bytes.byteLength > artifactMaxBinaryBytes ||
    !(value.mediaType === 'application/pdf'
      ? Buffer.from(value.bytes.subarray(0, 5)).equals(Buffer.from('%PDF-'))
      : Buffer.from(value.bytes.subarray(0, 4)).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])))
  )
    throw new ArtifactConflictError('二进制产物格式或大小无效')
  return insertArtifact(store, run, name, value.bytes)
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
    const key = artifactIdSchema.parse(id)
    const previous = store.db
      .prepare(
        "SELECT version,content,updated FROM artifacts WHERE session=? AND id=? AND version=? AND typeof(content)='text'"
      )
      .get(session, key, input.expectedVersion)
    if (
      !previous ||
      typeof previous.content !== 'string' ||
      Number(previous.version) >= Number.MAX_SAFE_INTEGER
    )
      throw new ArtifactConflictError(
        '产物不存在、版本已变化或二进制产物不支持文本编辑，请重新打开'
      )
    const count = Number(
      store.db.prepare('SELECT count(*) AS n FROM artifact_versions WHERE artifact=?').get(key)?.n
    )
    if (count >= artifactMaxVersions - 1)
      throw new ArtifactConflictError('已达 64 个文本版本上限；历史不自动删除，请创建新产物')
    // 旧正文与 CAS 更新同一事务，不可能出现已成功更新而丢失旧版本的中间状态。
    store.db
      .prepare('INSERT INTO artifact_versions(artifact,version,content,updated) VALUES(?,?,?,?)')
      .run(key, Number(previous.version), previous.content, Number(previous.updated))
    if (
      store.db
        .prepare(
          "UPDATE artifacts SET content=?,version=version+1,updated=? WHERE session=? AND id=? AND version=? AND typeof(content)='text'"
        )
        .run(input.content, Date.now(), session, key, input.expectedVersion).changes !== 1
    )
      throw new ArtifactConflictError('产物不存在或版本已变化，请重新打开')
    return metadata(readArtifact(store, session, id))
  })
}
