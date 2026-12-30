import { SelectField, SelectOption } from '../ui/select-field.tsx'
import { useEffect, useState } from 'react'
import {
  Activity,
  GitBranch,
  ListChecks,
  Terminal,
  Circle,
  CheckCircle2,
  AlertCircle,
  CircleX,
  ChevronRight,
} from 'lucide-react'
import type { RunEvent, RunSummary } from '@agent-workbench/protocol/run'
import type { Session } from '../../lib/api.ts'
import { api, path, statusName } from '../../lib/api.ts'
import { CodeOutput } from '../code-output.tsx'
import { ProjectTestResults } from './project-test-results.tsx'
import { Button } from '../ui/button.tsx'

import {
  deliveredNotice,
  deliveryDetail,
  mergeRunEvents,
  timelineItem,
} from '../../lib/run-timeline.ts'
function TimelineRow({ event }: { event: RunEvent }) {
  const item = timelineItem(event)
  const [expanded, setExpanded] = useState(false)
  const Icon = { neutral: Circle, success: CheckCircle2, warning: AlertCircle, error: CircleX }[
    item.tone
  ]
  const color = {
    neutral: 'text-muted-foreground',
    success: 'text-success',
    warning: 'text-warning',
    error: 'text-error',
  }[item.tone]
  return (
    <li className="relative border-l ml-2 pl-4 pb-3">
      <Icon size={15} className={'absolute -left-2 top-1 bg-background ' + color} />
      <details
        className="aw-run-event group"
        open={expanded}
        onToggle={(e) => setExpanded(e.currentTarget.open)}
      >
        <summary className="min-h-7 cursor-pointer list-none space-y-1 rounded-md px-2 py-1 hover:bg-muted">
          <div className="flex items-center gap-2 text-sm">
            <span className="font-medium">{item.title}</span>
            <time className="ml-auto shrink-0 text-xs text-muted-foreground">
              {new Date(event.createdAt).toLocaleTimeString('zh-CN')}
            </time>
            <ChevronRight
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground group-open:rotate-90"
            />
          </div>
          {(item.detail || item.duration !== undefined) && (
            <div
              className={
                'break-words text-ui-caption text-muted-foreground ' +
                (event.type === 'model.started' && !expanded ? 'line-clamp-2' : '')
              }
            >
              {item.detail && (
                <span>
                  {item.detail}
                  {item.duration !== undefined ? ' · ' : ''}
                </span>
              )}
              {item.duration !== undefined && (
                <span>
                  {item.duration === null ? '耗时未知' : Math.round(item.duration) + ' ms'}
                </span>
              )}
            </div>
          )}
        </summary>
        {expanded && <CodeOutput value={event.data} title={event.type} />}
      </details>
    </li>
  )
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
    const abort = new AbortController()
    let closed = false,
      cursor = 0,
      timer: ReturnType<typeof setTimeout> | undefined
    setEvents([])
    setError('')
    if (!id) return
    async function read() {
      try {
        const batch = await api<RunEvent[]>(
          path(session.id) + '/runs/' + id + '/events?after=' + cursor,
          undefined,
          abort.signal
        )
        if (closed) return
        if (batch.length) {
          cursor = Math.max(cursor, ...batch.map((e) => e.id))
          setEvents((old) => mergeRunEvents(old, batch, id!))
          setError('')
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
      abort.abort()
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
          <SelectField
            aria-label="运行记录"
            className="mb-4 text-xs"
            value={run.id}
            onValueChange={(nextValue) => setSelected(nextValue)}
          >
            {session.runs?.map((item) => (
              <SelectOption key={item.id} value={item.id}>
                {statusName(item.status)} ·{' '}
                {item.createdAt
                  ? new Date(item.createdAt).toLocaleString('zh-CN')
                  : item.id.slice(0, 8)}
              </SelectOption>
            ))}
          </SelectField>
          <div className="mb-4 flex flex-wrap justify-between gap-1 rounded-lg border bg-muted p-3 text-ui-caption">
            <span
              className={
                run.status === 'failed'
                  ? 'font-medium text-error'
                  : ['paused', 'reconcile', 'awaiting', 'cancelled'].includes(run.status)
                    ? 'font-medium text-warning'
                    : ''
              }
            >
              运行状态：{statusName(run.status)}
            </span>
            <span>尝试 {run.attempts} 次</span>
          </div>
          {run.delivery && (
            <p className="mb-3 text-xs text-muted-foreground" aria-label="交付检查结果">
              {deliveredNotice(run) || deliveryDetail(run.delivery)}
            </p>
          )}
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
          {run.plan.length > 0 && run.verification?.status === 'unconfigured' && (
            <p className="mb-3 text-xs text-muted-foreground">
              当前任务未配置客观验收；运行状态不代表验收通过。
            </p>
          )}
          {run.verification && run.verification.status !== 'unconfigured' && (
            <section className="mb-4" aria-label="任务验收">
              <h3 className="mb-2 flex items-center gap-1.5 font-medium">
                <CheckCircle2 size={16} />
                任务验收 ·{' '}
                {
                  {
                    pending: '待验证',
                    passed: '全部通过',
                    partial: '部分通过',
                    failed: '未通过',
                    blocked: '受阻',
                  }[run.verification.status]
                }
              </h3>
              {run.verification.items.map((item) => (
                <div key={item.condition.id} className="mb-2 rounded-md border p-2 text-xs">
                  <div className="flex items-start gap-2">
                    <span
                      className={
                        'shrink-0 ' +
                        (item.status === 'failed'
                          ? 'text-error'
                          : item.status === 'blocked'
                            ? 'text-warning'
                            : item.status === 'passed'
                              ? 'text-success'
                              : 'text-muted-foreground')
                      }
                    >
                      {
                        {
                          pending: '待验证',
                          running: '验证中',
                          passed: '通过',
                          failed: '失败',
                          skipped: '跳过',
                          blocked: '受阻',
                        }[item.status]
                      }
                    </span>
                    <span className="break-words">{item.condition.title}</span>
                  </div>
                  <details className="mt-1">
                    <summary className="cursor-pointer text-muted-foreground">条件与预期</summary>
                    <CodeOutput value={item.condition} />
                  </details>
                  {item.evidence && (
                    <p className="mt-1 break-all text-muted-foreground">{item.evidence}</p>
                  )}
                  <p className="mt-1 text-muted-foreground">验证 {item.attempts} 次</p>
                </div>
              ))}
            </section>
          )}
          {!!run.projectTests?.length && <ProjectTestResults results={run.projectTests} />}
          {!!run.recovery?.length && (
            <section aria-label="安全恢复" className="mb-4">
              <h3 className="mb-2 flex items-center gap-1.5 font-medium">
                <AlertCircle size={16} />
                安全恢复
              </h3>
              {run.recovery.slice(-8).map((item) => (
                <div key={item.id} className="mb-2 rounded-md border p-2 text-xs">
                  <div className="font-medium">
                    {
                      {
                        provider_connection: '供应商连接或服务异常',
                        provider_rate_limit: '供应商限流',
                        provider_error: '供应商拒绝',
                        model_output: '模型输出格式异常',
                        tool_input: '工具参数错误',
                        tool_timeout: '执行超时',
                        tool_error: '工具结果错误',
                        child_failed: '子任务失败',
                        process_exit: '进程异常退出',
                        checkpoint_incomplete: '检查点不完整',
                        unknown_effect: '外部效果不确定',
                        approval: '等待人工审批',
                        cancelled: '已取消',
                        verification: '任务验收未通过',
                        budget: '预算限制',
                        unknown: '原因未确认',
                      }[item.cause]
                    }
                  </div>
                  <div className="mt-1 text-muted-foreground">
                    {
                      {
                        retry: '有限重试',
                        replan: '重新规划',
                        fallback: '已授权替代',
                        resume: '检查点恢复',
                        reconcile: '人工核实',
                        escalate: '等待处理',
                      }[item.strategy]
                    }{' '}
                    ·{' '}
                    {
                      {
                        started: '已记录开始',
                        stream_opened: '响应流已打开',
                        failed: '失败',
                        reported: '已记录错误',
                        blocked: '受阻',
                        resumed: '已恢复运行',
                      }[item.outcome]
                    }
                  </div>
                </div>
              ))}
              <p className="text-xs text-muted-foreground">不确定的外部操作不会自动重放。</p>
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
          {session.state.id === run.id &&
            session.state.approvals?.some((a) => a.decision === undefined) && (
              <div className="mb-3 rounded-md border p-2 text-xs text-warning">
                有待处理审批或提问，请在会话消息中作答。详情不创建新审批。
              </div>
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
            <ol aria-label="真实执行时间线">
              {events.map((event) => (
                <TimelineRow key={event.id} event={event} />
              ))}
            </ol>
          )}
        </>
      )}
    </div>
  )
}
