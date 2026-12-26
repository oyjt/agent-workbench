import { useMemo } from 'react'
import { artifactFormat, codeMarkdown, parseCsv, prettyJson } from '../../lib/artifact-preview.ts'
import { CodeOutput } from '../code-output.tsx'
import { MarkdownMessage } from './markdown-message.tsx'

export function ArtifactSource({ content }: { content: string }) {
  return (
    <pre
      aria-label="产物正文"
      className="min-h-32 max-h-[48dvh] overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs"
    >
      {content}
    </pre>
  )
}

/** 只展示有界、非执行的文本内容。结构错误可直接回看原文。 */
export function ArtifactPreview({ name, content }: { name: string; content: string }) {
  const format = artifactFormat(name)
  const parsed = useMemo(() => {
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
              <table aria-label="CSV 数据" className="w-full border-collapse text-xs">
                <tbody>
                  {parsed.rows.map((row, i) => (
                    <tr key={i} className="odd:bg-muted/50">
                      <th scope="row" className="border p-2 text-muted-foreground">
                        {i + 1}
                      </th>
                      {row.map((field, j) => (
                        <td
                          key={j}
                          className="min-w-16 max-w-72 whitespace-pre-wrap break-words border p-2"
                        >
                          {field}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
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
      className="min-w-0 max-h-[48dvh] overflow-auto rounded-md border p-3"
    >
      {display}
    </section>
  )
}
