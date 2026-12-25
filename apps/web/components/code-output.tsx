import { json } from '../lib/api.ts'
/** 对真实输出的 JSON 字符串与 unified diff 使用语义 token；不构造虚假文件变更。 */
export function CodeOutput({ value, title }: { value: unknown; title?: string }) {
  const text = typeof value === 'string' ? value : json(value)
  const diff = typeof value === 'string' && /^(diff --git |@@ |--- a\/)/m.test(value)
  const isJson =
    typeof value !== 'string' || text.trim().startsWith('{') || text.trim().startsWith('[')
  const tokens = isJson
    ? text.split(/("(?:\\.|[^"\\])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?)/g)
    : [text]
  return (
    <div>
      {title && <div className="mb-1 text-[11px] text-muted-foreground">{title}</div>}
      <pre className="max-h-64 overflow-auto rounded-lg border bg-code p-3 text-xs leading-5 text-code-foreground">
        <code>
          {diff
            ? text.split('\n').map((line, i) => (
                <span
                  key={i}
                  className={
                    'block ' +
                    (line.startsWith('+') && !line.startsWith('+++')
                      ? 'bg-diff-add'
                      : line.startsWith('-') && !line.startsWith('---')
                        ? 'bg-diff-remove'
                        : line.startsWith('@@')
                          ? 'text-syntax-comment'
                          : '')
                  }
                >
                  {line || ' '}
                </span>
              ))
            : tokens.map((token, i) => (
                <span
                  key={i}
                  className={
                    token.endsWith(':') && token.startsWith('"')
                      ? 'text-syntax-keyword'
                      : token.startsWith('"')
                        ? 'text-syntax-string'
                        : /^(true|false|null|-?\d+(?:\.\d+)?)$/.test(token)
                          ? 'text-syntax-keyword'
                          : ''
                  }
                >
                  {token}
                </span>
              ))}
        </code>
      </pre>
    </div>
  )
}
