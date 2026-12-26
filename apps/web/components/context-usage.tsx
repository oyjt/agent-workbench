import type { Usage } from '../lib/api.ts'
import { contextPressure } from '@agent-workbench/protocol/context'
import { Button } from './ui/button.tsx'
const n = (x: number | null | undefined) => (x == null ? '未知' : x.toLocaleString())
export function ContextRing({ usage, onOpen }: { usage?: Usage; onOpen: () => void }) {
  const c = usage?.context,
    p = contextPressure(c?.windowTokens, c?.estimatedInputTokens)
  if (!p) return null
  const text =
    '最近请求估算上下文 ' + (p.ratio * 100).toFixed(1) + '%' + (p.ratio >= 1 ? ' · 超出窗口' : '')
  const color = { neutral: 'text-muted-foreground', warning: 'text-warning', error: 'text-error' }[
    p.tone
  ]
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      type="button"
      aria-label={text}
      title={text + '，查看上下文'}
      onClick={onOpen}
      className={color}
    >
      <svg viewBox="0 0 24 24" className="size-5" aria-hidden="true">
        <circle
          cx="12"
          cy="12"
          r="8"
          fill="none"
          stroke="currentColor"
          strokeOpacity=".2"
          strokeWidth="2.5"
        />
        <circle
          cx="12"
          cy="12"
          r="8"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={2 * Math.PI * 8}
          strokeDashoffset={2 * Math.PI * 8 * (1 - Math.min(1, p.ratio))}
          transform="rotate(-90 12 12)"
        />
      </svg>
    </Button>
  )
}
export function ContextOverview({ usage }: { usage?: Usage }) {
  const c = usage?.context,
    p = contextPressure(c?.windowTokens, c?.estimatedInputTokens)
  const actual = usage?.calls.find(
    (call) => c && call.run === c.run && call.attempt === c.attempt && call.id === c.callId
  )?.usage
  return (
    <section className="space-y-3" aria-label="最近请求上下文">
      <h2 className="font-semibold">最近请求 · 上下文</h2>
      {!c ? (
        <p className="text-sm text-muted-foreground">
          尚无请求估算数据。发送消息后显示实际 SDK 调用的上下文估算。
        </p>
      ) : (
        <>
          <div className="rounded-lg border p-3">
            <p className="text-xs text-muted-foreground">本地估算输入 / 模型窗口</p>
            <p className="my-2 text-lg font-semibold tabular-nums">
              {n(c.estimatedInputTokens)} / {n(c.windowTokens)} Token
            </p>
            {p && (
              <>
                <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div
                    className={
                      'h-full ' +
                      { neutral: 'bg-primary', warning: 'bg-warning', error: 'bg-error' }[p.tone]
                    }
                    style={{ width: Math.min(100, p.ratio * 100) + '%' }}
                  />
                </div>
                <p className="mt-1 text-xs">
                  {(p.ratio * 100).toFixed(1)}% {p.ratio >= 1 ? '已超出配置窗口' : ''}
                </p>
              </>
            )}
          </div>
          <dl className="space-y-2 text-xs">
            {(
              [
                ['消息（含附件、工具调用及结果）', c.messageTokens],
                ['系统/Agent 指令', c.instructionTokens],
                ['工具定义', c.toolDefinitionTokens],
                ['投影消息条数', c.messages],
                ['投影字符 / 字符预算', n(c.projectedChars) + ' / ' + n(c.charBudget)],
                ['单次输出预算', c.maxOutputTokens === null ? '供应商默认' : n(c.maxOutputTokens)],
                ['运行 Token 上限', c.runTokenBudget],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="flex justify-between gap-2">
                <dt className="text-muted-foreground">{label}</dt>
                <dd>{typeof value === 'number' ? n(value) : value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-muted-foreground">
            字符/UTF-8 字节启发式估算，图片近似计入消息；供应商内部封装、视觉 Token
            等无法准确分摊。不是计费数据。
          </p>
          <div className="rounded-lg border p-3 text-xs space-y-2">
            <h3 className="font-medium">同一次调用 · 供应商返回</h3>
            {(
              [
                ['输入', actual?.inputTokens],
                ['输出', actual?.outputTokens],
                ['缓存读取', actual?.cacheReadTokens],
                ['缓存写入', actual?.cacheWriteTokens],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="flex justify-between">
                <span>{label}</span>
                <strong>{n(value)}</strong>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  )
}
