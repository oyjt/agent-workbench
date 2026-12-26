import { useEffect, useState } from 'react'
import { Activity, GitBranch, ListChecks, Terminal } from 'lucide-react'
import type { RunEvent, RunSummary } from '@agent-workbench/protocol/run'
import type { Session } from '../../lib/api.ts'
import { api, path, statusName } from '../../lib/api.ts'
import { CodeOutput } from '../code-output.tsx'
import { Button } from '../ui/button.tsx'

const eventLabels: Record<string, string> = {
  'run.started': '运行开始',
  'run.attempt': '执行尝试',
  'model.response': '模型响应',
  'model.checkpoint': '模型状态保存',
  'plan.updated': '计划更新',
  'run.completed': '运行完成',
  'run.failed': '运行失败',
  'run.paused': '运行暂停',
  'run.cancelled': '运行取消',
}
/** 读取服务端持久事件，按 ID 增量拉取；不在 UI 推测或模拟运行进度。 */
export function RunInspector({
  session,
  onChild,
}: {
  session: Session
  onChild: (id: string) => void
}) {
  const [selected, setSelected] = useState<string>('')
  const [events, setEvents] = useState<RunEvent[]>([])
  const [error, setError] = useState('')
  const run: RunSummary | undefined =
    session.runs?.find((r) => r.id === selected) ?? session.runs?.[0]
  const id = run?.id
  useEffect(() => {
    let closed = false,
      cursor = 0,
      timer: ReturnType<typeof setTimeout> | undefined
    setEvents([])
    setError('')
    if (!id) return
    async function read() {
      try {
        const batch = await api<RunEvent[]>(
          path(session.id) + '/runs/' + id + '/events?after=' + cursor
        )
        if (closed) return
        if (batch.length) {
          cursor = batch[batch.length - 1].id
          setEvents((old) =>
            [...old, ...batch.filter((event) => event.id > (old.at(-1)?.id ?? 0))].slice(-500)
          )
        }
        if (batch.length === 200) timer = setTimeout(read, 0)
        else if (['running', 'awaiting', 'paused', 'reconcile'].includes(run?.status ?? ''))
          timer = setTimeout(read, 1500)
      } catch {
        if (!closed) {
          setError('暂时无法读取事件')
          timer = setTimeout(read, 3000)
        }
      }
    }
    void read()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [session.id, id, run?.status])
  return (
    <div className="h-full overflow-y-auto px-4 pt-4 pb-6 text-sm">
      <h2 className="mb-3 flex items-center gap-2 font-semibold">
        <Activity size={17} />
        运行详情
      </h2>
      {!run ? (
        <p className="text-xs text-muted-foreground">发送一条消息后，这里将显示真实的运行记录。</p>
      ) : (
        <>
          <select
            aria-label="运行记录"
            className="aw-field mb-4 text-xs"
            value={run.id}
            onChange={(e) => setSelected(e.target.value)}
          >
            {session.runs?.map((item) => (
              <option key={item.id} value={item.id}>
                {statusName(item.status)} ·{' '}
                {item.createdAt
                  ? new Date(item.createdAt).toLocaleString('zh-CN')
                  : item.id.slice(0, 8)}
              </option>
            ))}
          </select>
          <div className="mb-4 flex justify-between rounded-lg border bg-muted p-3 text-xs">
            <span>运行状态：{statusName(run.status)}</span>
            <span>尝试 {run.attempts} 次</span>
          </div>
          {!!run.plan.length && (
            <section className="mb-4">
              <h3 className="mb-2 flex items-center gap-1.5 font-medium">
                <ListChecks size={16} />
                当前计划
              </h3>
              {run.plan.map((item) => (
                <div key={item.id} className="mb-1.5 flex items-start gap-2 text-xs">
                  <span className="shrink-0 text-muted-foreground">{statusName(item.status)}</span>
                  <span>{item.title}</span>
                </div>
              ))}
            </section>
          )}
          {!!run.children?.length && (
            <section className="mb-4">
              <h3 className="mb-2 flex items-center gap-1.5 font-medium">
                <GitBranch size={16} />子 Agent
              </h3>
              {run.children.map((child) => (
                <Button
                  key={child.session}
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  onClick={() => onChild(child.session)}
                >
                  {child.session.slice(0, 8)} · {statusName(child.status)}
                </Button>
              ))}
            </section>
          )}
          {!!session.jobs?.filter((job) => job.run === run.id).length && (
            <section className="mb-4">
              <h3 className="mb-2 flex items-center gap-1.5 font-medium">
                <Terminal size={16} />
                后台任务
              </h3>
              {session.jobs
                .filter((job) => job.run === run.id)
                .map((job) => (
                  <details key={job.id} className="mb-2 rounded-lg border p-2 text-xs">
                    <summary>
                      {job.name} · {statusName(job.status)}
                    </summary>
                    {job.output !== undefined && <CodeOutput value={job.output} />}
                  </details>
                ))}
            </section>
          )}
          <h3 className="mb-2 font-medium">执行事件</h3>
          {error && (
            <p role="status" className="text-xs text-warning">
              {error}
            </p>
          )}
          {events.length === 0 ? (
            <p className="text-xs text-muted-foreground">暂无事件</p>
          ) : (
            events.map((event) => (
              <details key={event.id} className="mb-1.5 rounded-lg border p-2 text-xs">
                <summary className="cursor-pointer break-words">
                  <span className="mr-2 text-muted-foreground">
                    {new Date(event.createdAt).toLocaleTimeString('zh-CN')}
                  </span>
                  <span>{eventLabels[event.type] ?? event.type}</span>
                  {eventLabels[event.type] && (
                    <span className="ml-1 text-[10px] text-muted-foreground">{event.type}</span>
                  )}
                </summary>
                <CodeOutput value={event.data} />
              </details>
            ))
          )}
        </>
      )}
    </div>
  )
}
