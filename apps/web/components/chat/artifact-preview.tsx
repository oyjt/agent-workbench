import { Table, TableBody, TableRow, TableHead, TableCell } from '../ui/table.tsx'
import { useMemo } from 'react'
import { artifactFormat, codeMarkdown, parseCsv, prettyJson } from '../../lib/artifact-preview.ts'
import { staticArtifactDocument } from '../../lib/static-artifact.ts'
import { CodeOutput } from '../code-output.tsx'
import { MarkdownMessage } from './markdown-message.tsx'

export function ArtifactSource({
  content,
  fullscreen = false,
}: {
  content: string
  fullscreen?: boolean
}) {
  return (
    <pre
      aria-label="产物正文"
      className={
        'min-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs ' +
        (fullscreen ? 'max-h-[70dvh]' : 'max-h-[48dvh]')
      }
    >
      {content}
    </pre>
  )
}

/** 只展示有界、非执行的文本内容。结构错误可直接回看原文。 */
export function ArtifactPreview({
  name,
  content,
  fullscreen = false,
}: {
  name: string
  content: string
  fullscreen?: boolean
}) {
  const format = artifactFormat(name)
  const parsed = useMemo(() => {
    if (format === 'html' || format === 'svg') return staticArtifactDocument(content, format)
    if (format === 'json') return prettyJson(content)
    if (format === 'csv') return parseCsv(content)
    return undefined
  }, [format, content])
  const fallback = (
    <>
      <p role="status" className="mb-2 text-xs text-muted-foreground">
        无法解析此格式，显示原文。
      </p>
      <ArtifactSource content={content} />
    </>
  )
  let display
  switch (format) {
    case 'html':
    case 'svg':
      display =
        typeof parsed === 'string' ? (
          <>
            <p className="mb-2 text-xs text-muted-foreground">
              安全静态预览 · 仅保留受控结构和样式；脚本、导航及网络访问已禁用。
            </p>
            <iframe
              title="隔离产物预览"
              sandbox=""
              referrerPolicy="no-referrer"
              srcDoc={parsed}
              className={
                'w-full rounded-md border bg-background ' + (fullscreen ? 'h-[65dvh]' : 'h-72')
              }
            />
          </>
        ) : (
          fallback
        )
      break
    case 'javascript':
    case 'css':
      display = <ArtifactSource content={content} fullscreen={fullscreen} />
      break
    case 'markdown':
      display = <MarkdownMessage text={content} safePreview />
      break
    case 'json':
      display = typeof parsed === 'string' ? <CodeOutput value={parsed} /> : fallback
      break
    case 'csv':
      display =
        parsed && typeof parsed !== 'string' ? (
          <>
            {parsed.truncated && (
              <p role="status" className="mb-2 text-xs text-muted-foreground">
                仅预览前 100 行、24 列；完整数据请查看源码或下载。
              </p>
            )}
            {parsed.rows.length ? (
              <Table aria-label="CSV 数据" className="w-full text-xs">
                <TableBody>
                  {parsed.rows.map((row, i) => (
                    <TableRow key={i}>
                      <TableHead
                        scope="row"
                        className="h-auto bg-muted/50 px-3 py-2 text-right tabular-nums"
                      >
                        {i + 1}
                      </TableHead>
                      {row.map((field, j) => (
                        <TableCell
                          key={j}
                          className="min-w-24 max-w-72 whitespace-pre-wrap break-words align-top"
                        >
                          {field}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <p className="text-xs text-muted-foreground">CSV 文件为空。</p>
            )}
          </>
        ) : (
          fallback
        )
      break
    case 'typescript':
    case 'python':
    case 'yaml': {
      const code = codeMarkdown(content, format)
      display = code ? (
        <MarkdownMessage text={code} safePreview />
      ) : (
        <ArtifactSource content={content} />
      )
      break
    }
    default:
      display = <ArtifactSource content={content} />
  }
  return (
    <section
      aria-label="产物预览"
      className={
        'min-w-0 overflow-auto rounded-md border p-3 ' +
        (fullscreen ? 'max-h-[74dvh]' : 'max-h-[48dvh]')
      }
    >
      {display}
    </section>
  )
}
