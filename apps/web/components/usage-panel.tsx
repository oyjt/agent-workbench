import { useState, useEffect, useRef } from 'react'
import { Activity, Database, ChevronDown } from 'lucide-react'
import { ContextOverview, ContextProjectionOverview } from './context-usage.tsx'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from './ui/dialog.tsx'
import { Button } from './ui/button.tsx'
import { statusName, api, path } from '../lib/api.ts'
import type { Usage, Session } from '../lib/api.ts'
const n = (v: number | null | undefined) => (v == null ? '—' : v.toLocaleString())
const pct = (v: number | null | undefined) => (v == null ? '—' : (v * 100).toFixed(1) + '%')
export function UsagePanel({
  usage,
  sessionId,
  sessionStatus,
  projectionKey,
  onCompact,
  onReset,
  onContextSettings,
  chatMode,
  disabled,
  section,
  compactRequest,
  onCompactRequestHandled,
}: {
  usage?: Usage
  sessionId: string
  sessionStatus: Session['state']['status']
  projectionKey?: string
  onCompact: () => Promise<boolean>
  onReset: () => Promise<boolean>
  onContextSettings: () => void
  chatMode: 'agent' | 'chat'
  disabled: boolean
  section?: 'usage' | 'context'
  compactRequest?: number
  onCompactRequestHandled?: () => void
}) {
  const [confirmCompact, setConfirmCompact] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const handledRequest = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (compactRequest === undefined || handledRequest.current === compactRequest) return
    handledRequest.current = compactRequest
    onCompactRequestHandled?.()
    if (!disabled && section === 'context') setConfirmCompact(true)
  }, [compactRequest])
  const [compacting, setCompacting] = useState(false)
  const [projection, setProjection] = useState<Usage['projection']>()
  const [projectionUnavailable, setProjectionUnavailable] = useState(false)
  const [revision, setRevision] = useState(0)
  // 普通详情与活动轮询不解码完整历史。只在用户打开上下文面板或状态改变时检查。
  const latestCall = disabled ? undefined : usage?.context?.callId
  const lastCompaction = usage?.compactions[0]?.id
  useEffect(() => {
    if (section !== 'context') return
    const controller = new AbortController()
    setProjection(undefined)
    setProjectionUnavailable(false)
    void api<Usage>(
      path(sessionId) + '/usage?context=projection&chatMode=' + chatMode,
      undefined,
      controller.signal
    )
      .then((v) => {
        if (!controller.signal.aborted) {
          setProjection(v.projection)
          setProjectionUnavailable(!v.projection)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setProjectionUnavailable(true)
      })
    return () => controller.abort()
  }, [
    section,
    chatMode,
    sessionId,
    sessionStatus,
    projectionKey,
    disabled,
    latestCall,
    lastCompaction,
    revision,
  ])
  const [mode, setMode] = useState<'session' | 'turn'>('session')
  const stats = usage?.[mode],
    t = stats?.totals
  return (
    <div className="h-full overflow-auto p-4">
      {section === 'context' && (
        <div className="space-y-4">
          <ContextProjectionOverview projection={projection} unavailable={projectionUnavailable} />
          <div className="flex items-center justify-between gap-2 text-xs">
            <span>
              自动压缩：
              {projection?.autoCompact === undefined
                ? '未知'
                : projection.autoCompact
                  ? '已开启'
                  : '已关闭'}
            </span>
            <Button size="sm" variant="outline" onClick={onContextSettings}>
              上下文设置
            </Button>
          </div>
          <ContextOverview usage={usage} />
        </div>
      )}
      <div className={section === 'context' ? 'hidden' : 'mb-4 flex items-center gap-2'}>
        <Activity className="size-4 text-primary" />
        <h2 className="font-semibold">Token 与缓存</h2>
      </div>
      <div
        className={section === 'context' ? 'hidden' : 'mb-4 flex rounded-lg bg-muted p-1 text-xs'}
      >
        <Button
          size="sm"
          variant={mode === 'session' ? 'secondary' : 'ghost'}
          className="flex-1"
          onClick={() => setMode('session')}
        >
          Session 累计
        </Button>
        <Button
          size="sm"
          variant={mode === 'turn' ? 'secondary' : 'ghost'}
          className="flex-1"
          onClick={() => setMode('turn')}
        >
          当前轮次
        </Button>
      </div>
      <div className={section === 'context' ? 'hidden' : 'grid grid-cols-2 gap-2'}>
        {[
          ['输入 Token', t?.inputTokens],
          ['输出 Token', t?.outputTokens],
          ['缓存读取', t?.cacheReadTokens],
          ['缓存写入', t?.cacheWriteTokens],
          ['非缓存输入', t?.nonCachedInputTokens],
          ['推理 Token', t?.reasoningTokens],
          ['总 Token', t?.totalTokens],
        ].map(([label, v]) => (
          <div key={String(label)} className="rounded-xl border bg-card p-3">
            <div className="text-[11px] text-muted-foreground">{label}</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">
              {n(v as number | null | undefined)}
            </div>
          </div>
        ))}
      </div>
      <div
        className={
          section === 'context' ? 'hidden' : 'mt-3 rounded-xl border p-3 text-xs space-y-2'
        }
      >
        <div className="flex justify-between">
          <span>缓存命中率</span>
          <strong>{pct(stats?.cacheHitRate)}</strong>
        </div>
        <div className="flex justify-between">
          <span>最近一次供应商输入 / 窗口</span>
          <strong>{pct(stats?.contextWindowUsage)}</strong>
        </div>
        <div className="flex justify-between">
          <span>估算费用 (USD)</span>
          <strong>{t?.estimatedCostUsd == null ? '—' : '$' + t.estimatedCostUsd.toFixed(6)}</strong>
        </div>
        <p className="text-muted-foreground">
          已返回用量 {stats?.completed ?? 0}/{stats?.calls ?? 0} 次；—
          表示供应商未报、配置缺失或统计不完整，不是 0。
        </p>
      </div>
      <div className={section === 'usage' ? 'hidden' : 'my-4 flex items-center justify-between'}>
        <h3 className="text-sm font-semibold">上下文压缩</h3>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || compacting}
          onClick={() => setConfirmCompact(true)}
        >
          <Database className="size-3.5" />
          压缩
        </Button>
      </div>
      <p className={section === 'usage' ? 'hidden' : 'mb-3 text-xs text-muted-foreground'}>
        仅归档符合条件的长工具输出和早期已完成长助手回答。原始历史、用户原文、最近完整轮及执行记录保持不变；不是语义摘要，不发模型请求。
      </p>
      <Dialog open={confirmCompact} onOpenChange={setConfirmCompact}>
        <DialogContent>
          <DialogTitle>压缩上下文？</DialogTitle>
          <DialogDescription>
            仅归档符合条件的长工具输出与早期已完成的长助手回答，保留明确省略标记与原文。不是 LLM
            摘要，不删除聊天记录或修改原始
            Run、审批及副作用记录。无法安全压缩时保留原投影。普通对话没有归档读取工具，省略部分需查看原聊天或重新提供。压缩统计是本地估算，不代表已计费
            Token。
          </DialogDescription>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirmCompact(false)}>
              取消
            </Button>
            <Button
              disabled={disabled || compacting}
              onClick={async () => {
                setConfirmCompact(false)
                setCompacting(true)
                try {
                  await onCompact()
                  setRevision((v) => v + 1)
                } finally {
                  setCompacting(false)
                }
              }}
            >
              确认压缩
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {section === 'context' && projection?.hasSnapshot && (
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || compacting}
          onClick={() => setConfirmReset(true)}
        >
          使用完整历史
        </Button>
      )}
      <Dialog open={confirmReset} onOpenChange={setConfirmReset}>
        <DialogContent>
          <DialogTitle>使用完整历史？</DialogTitle>
          <DialogDescription>
            仅撤销已保存的派生投影，原始历史、归档与审计记录保留。后续请求可能超过预算；自动压缩开关不改变，开启时新轮仍可能重新压缩。
          </DialogDescription>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirmReset(false)}>
              取消
            </Button>
            <Button
              disabled={disabled || compacting}
              onClick={async () => {
                setConfirmReset(false)
                setCompacting(true)
                try {
                  await onReset()
                  setRevision((v) => v + 1)
                } finally {
                  setCompacting(false)
                }
              }}
            >
              确认使用完整历史
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <div aria-live="polite" className={section === 'usage' ? 'hidden' : 'space-y-2'}>
        {usage?.compactions.length ? (
          usage.compactions.map((c) => (
            <div className="rounded-lg border p-3 text-xs" key={c.id}>
              <p className="mb-2 font-medium">
                {c.trigger === 'restore'
                  ? '已撤销投影 · 完整历史'
                  : c.trigger === 'manual'
                    ? '压缩成功 · 手动'
                    : c.trigger === 'auto'
                      ? '压缩成功 · 自动'
                      : '历史压缩记录'}
              </p>
              <div className="text-base font-semibold">
                {n(c.estimatedBeforeTokens)} → {n(c.estimatedAfterTokens)}{' '}
                <span className="text-muted-foreground">估算 Token</span>
              </div>
              <p className="mt-1 text-muted-foreground">
                字符数 {n(c.beforeChars)} → {n(c.afterChars)}
              </p>
              <p className="text-muted-foreground">
                原始历史及执行记录保持不变。
                {c.coldTextArchived ? `本次归档早期长回答 ${c.coldTextArchived} 条。` : ''}
              </p>
              <div className="text-muted-foreground">
                {c.trigger} · {new Date(c.createdAt).toLocaleTimeString()}
              </div>
            </div>
          ))
        ) : (
          <p className="text-xs text-muted-foreground">暂无压缩记录</p>
        )}
      </div>
      <div className={section === 'context' ? 'hidden' : undefined}>
        <h3 className="mt-5 mb-2 text-sm font-semibold">工具执行耗时</h3>
        <p className="mb-2 text-xs text-muted-foreground">
          最近 100 次本地实际执行；供应商原生工具与复用缓存结果不计入耗时。
        </p>
        <div className="space-y-2">
          {usage?.toolTimings?.map((call) => (
            <div
              className="flex items-center justify-between gap-2 rounded-lg border p-2 text-xs"
              key={call.run + ':' + call.attempt + ':' + call.id}
            >
              <span className="min-w-0 break-words">
                {call.tool} · {call.status === 'started' ? '待返回或中断' : statusName(call.status)}
              </span>
              <strong className="shrink-0">
                {call.durationMs === null ? '未知' : n(call.durationMs) + ' ms'}
              </strong>
            </div>
          ))}
          {!usage?.toolTimings?.length && (
            <p className="text-xs text-muted-foreground">暂无本地工具执行记录</p>
          )}
        </div>
        <h3 className="mt-5 mb-2 text-sm font-semibold">模型调用</h3>
        <div className="space-y-2">
          {[...(usage?.calls ?? [])].reverse().map((call, index) => (
            <details
              className="rounded-lg border p-2 text-xs"
              key={call.run + ':' + call.attempt + ':' + call.id}
            >
              <summary className="flex cursor-pointer items-center gap-1 font-medium">
                <ChevronDown className="size-3" />
                <span className="truncate">{call.model}</span>
                <span className="ml-auto shrink-0">
                  {call.status === 'rejected'
                    ? '429 拒绝 · 用量未知'
                    : call.usage?.inputTokens == null
                      ? '待返回'
                      : n(call.usage.inputTokens) + ' 输入'}
                </span>
              </summary>
              <div className="mt-2 grid grid-cols-2 gap-1 text-muted-foreground">
                <span>第 {index + 1} 条</span>
                <span>{call.provider}</span>
                <span>输出 {n(call.usage?.outputTokens)}</span>
                <span>缓存读 {n(call.usage?.cacheReadTokens)}</span>
                <span>缓存写 {n(call.usage?.cacheWriteTokens)}</span>
                <span>非缓存 {n(call.usage?.nonCachedInputTokens)}</span>
                <span>总量 {n(call.usage?.totalTokens)}</span>
                <span>推理 {n(call.usage?.reasoningTokens)}</span>
                <span>TTFT {n(call.usage?.ttftMs)} ms</span>
                <span>耗时 {n(call.usage?.durationMs)} ms</span>
                <span>可见工具 {call.toolCount}</span>
                <span>
                  工具 Δ{' '}
                  {call.toolDelta
                    ? '+' +
                      call.toolDelta.added.length +
                      ' / -' +
                      call.toolDelta.removed.length +
                      ' / ~' +
                      call.toolDelta.changed.length
                    : '—'}
                </span>
              </div>
            </details>
          ))}
          {!usage?.calls.length && (
            <p className="text-xs text-muted-foreground">等待真实调用数据</p>
          )}
        </div>
      </div>
    </div>
  )
}
