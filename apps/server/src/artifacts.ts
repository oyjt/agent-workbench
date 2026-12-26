import type { Hono } from 'hono'
import { z } from 'zod'
import type { AppStore } from '@agent-workbench/core/storage/index'
import {
  ArtifactConflictError,
  listArtifacts,
  listArtifactVersions,
  readArtifactVersion,
  readArtifact,
  readArtifactDownload,
  updateArtifact,
} from '@agent-workbench/core/storage/artifacts'
import {
  artifactIdSchema,
  artifactUpdateSchema,
  artifactVersionSchema,
} from '@agent-workbench/protocol/artifacts'

const sessionSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const versionParam = z
  .string()
  .regex(/^[1-9][0-9]{0,15}$/)
  .transform(Number)
  .pipe(artifactVersionSchema)
function downloadHeaders(name: string, mediaType?: string) {
  const extension = name.slice(name.lastIndexOf('.') + 1)
  const filename = encodeURIComponent(name).replace(
    /['()*]/g,
    (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase()
  )
  return {
    'content-type': mediaType ?? 'text/plain; charset=utf-8',
    'content-disposition': `attachment; filename="artifact.${extension}"; filename*=UTF-8''${filename}`,
    'content-security-policy': "default-src 'none'; sandbox",
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  }
}

export function mountArtifacts(app: Hono, store: AppStore, canEdit: (session: string) => boolean) {
  const root = '/api/sessions/:id/artifacts'
  app.get(root, (c) => c.json(listArtifacts(store, sessionSchema.parse(c.req.param('id')))))
  app.get(root + '/:artifact', (c) =>
    c.json(
      readArtifact(
        store,
        sessionSchema.parse(c.req.param('id')),
        artifactIdSchema.parse(c.req.param('artifact'))
      )
    )
  )
  app.get(root + '/:artifact/download', (c) => {
    const artifact = readArtifactDownload(
      store,
      sessionSchema.parse(c.req.param('id')),
      artifactIdSchema.parse(c.req.param('artifact'))
    )
    const headers = downloadHeaders(artifact.name, artifact.mediaType)
    return artifact.mediaType
      ? c.body(artifact.bytes, 200, headers)
      : c.text(artifact.text!, 200, headers)
  })
  app.get(root + '/:artifact/versions', (c) => {
    try {
      return c.json(
        listArtifactVersions(
          store,
          sessionSchema.parse(c.req.param('id')),
          artifactIdSchema.parse(c.req.param('artifact'))
        )
      )
    } catch (error) {
      if (error instanceof ArtifactConflictError) return c.json({ error: error.message }, 409)
      throw error
    }
  })
  app.get(root + '/:artifact/versions/:version', (c) => {
    try {
      return c.json(
        readArtifactVersion(
          store,
          sessionSchema.parse(c.req.param('id')),
          artifactIdSchema.parse(c.req.param('artifact')),
          versionParam.parse(c.req.param('version'))
        )
      )
    } catch (error) {
      if (error instanceof ArtifactConflictError) return c.json({ error: error.message }, 409)
      throw error
    }
  })
  app.get(root + '/:artifact/versions/:version/download', (c) => {
    try {
      const file = readArtifactVersion(
        store,
        sessionSchema.parse(c.req.param('id')),
        artifactIdSchema.parse(c.req.param('artifact')),
        versionParam.parse(c.req.param('version'))
      )
      return c.text(file.content, 200, downloadHeaders(file.name))
    } catch (error) {
      if (error instanceof ArtifactConflictError) return c.json({ error: error.message }, 409)
      throw error
    }
  })
  app.post(root + '/:artifact', async (c) => {
    const session = sessionSchema.parse(c.req.param('id')),
      id = artifactIdSchema.parse(c.req.param('artifact')),
      input = artifactUpdateSchema.parse(await c.req.json())
    if (!canEdit(session)) return c.json({ error: '会话只读或执行中，不允许编辑产物' }, 409)
    try {
      updateArtifact(store, session, id, input)
      return c.json(readArtifact(store, session, id))
    } catch (error) {
      if (error instanceof ArtifactConflictError) return c.json({ error: error.message }, 409)
      throw error
    }
  })
}
