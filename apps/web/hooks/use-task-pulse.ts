import { useEffect, useRef, useState } from 'react'
import type { TaskFilter, TaskPulse } from '@agent-workbench/protocol/run'
import { api } from '../lib/api.ts'
import { observeTaskPulse, reminderText, type ReminderKind } from '../lib/task-reminders.ts'
export type BrowserReminderState = 'off' | 'enabled' | 'denied' | 'unsupported'
function notificationStatus(): BrowserReminderState {
  return typeof Notification === 'undefined' || !window.isSecureContext
    ? 'unsupported'
    : Notification.permission === 'denied'
      ? 'denied'
      : 'off'
}
/** 页面内有限轮询，只有用户主动点击才申请浏览器权限；不启动后台服务或自动操作。 */
export function useTaskPulse(
  onOpen: (status: TaskFilter['status']) => void,
  visibleRun: () => string | undefined
) {
  const [pulse, setPulse] = useState<TaskPulse>()
  const [stale, setStale] = useState(false)
  const [reminders, setReminders] = useState<{ kind: ReminderKind; count: number }[]>([])
  const [browserState, setBrowserState] = useState<BrowserReminderState>(notificationStatus)
  const browserRef = useRef<BrowserReminderState>(browserState)
  const openRef = useRef(onOpen)
  openRef.current = onOpen
  const visibleRunRef = useRef(visibleRun)
  visibleRunRef.current = visibleRun
  const notification = useRef<Notification | undefined>(undefined)
  const requestingPermission = useRef(false)
  useEffect(() => {
    const abort = new AbortController()
    let previous: TaskPulse | undefined,
      timer: ReturnType<typeof setTimeout> | undefined,
      inFlight = false,
      failures = 0
    const seen = new Set<string>()
    const load = async () => {
      if (abort.signal.aborted || inFlight) return
      inFlight = true
      try {
        const next = await api<TaskPulse>('/api/tasks/pulse', undefined, abort.signal)
        if (abort.signal.aborted) return
        if (previous && next.observedAt < previous.observedAt) return
        const changes = observeTaskPulse(
          previous,
          next,
          seen,
          document.visibilityState === 'visible' ? visibleRunRef.current() : undefined
        )
        previous = next
        setPulse(next)
        setStale(false)
        failures = 0
        if (!next.truncated)
          setReminders((old) =>
            old.filter(
              (item) =>
                item.kind === 'completed' ||
                (item.kind === 'approval' ? next.counts.approval : next.counts.attention) > 0
            )
          )
        if (browserRef.current === 'enabled' && Notification.permission !== 'granted') {
          const status = notificationStatus()
          browserRef.current = status
          setBrowserState(status)
        }
        if (changes.length) {
          const grouped = (['approval', 'completed', 'attention'] as const).flatMap((kind) => {
            const count = changes.filter((change) => change.kind === kind).length
            return count ? [{ kind, count }] : []
          })
          setReminders((old) =>
            (['approval', 'completed', 'attention'] as const).flatMap((kind) => {
              const count =
                old.filter((g) => g.kind === kind).reduce((sum, g) => sum + g.count, 0) +
                grouped.filter((g) => g.kind === kind).reduce((sum, g) => sum + g.count, 0)
              if (!next.truncated && kind === 'approval' && !next.counts.approval) return []
              if (!next.truncated && kind === 'attention' && !next.counts.attention) return []
              return count ? [{ kind, count }] : []
            })
          )
          if (browserRef.current === 'enabled' && Notification.permission === 'granted') {
            try {
              notification.current?.close()
              // Generic text by design: system notifications never contain names, prompts or paths.
              const notice = new Notification('Agent Workbench', {
                body: grouped.map((g) => reminderText[g.kind]).join('；'),
                tag: 'agent-workbench-status',
              })
              notification.current = notice
              notice.onclick = () => {
                window.focus()
                openRef.current(
                  grouped.some((g) => g.kind === 'approval')
                    ? 'approval'
                    : grouped.some((g) => g.kind === 'attention')
                      ? 'attention'
                      : 'finished'
                )
                notice.close()
              }
            } catch {
              /* 页面内提醒仍可用 */
            }
          }
        }
      } catch {
        if (!abort.signal.aborted) {
          setStale(true)
          failures++
        }
      } finally {
        inFlight = false
        if (!abort.signal.aborted)
          timer = setTimeout(
            () => void load(),
            Math.min(30000, (document.hidden ? 10000 : 3000) * 2 ** Math.min(failures, 4))
          )
      }
    }
    const wake = () => {
      if (!document.hidden && !inFlight) {
        clearTimeout(timer)
        void load()
      }
    }
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('focus', wake)
    void load()
    return () => {
      abort.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('focus', wake)
      notification.current?.close()
    }
  }, [])
  async function toggleBrowser() {
    if (browserRef.current === 'enabled') {
      browserRef.current = 'off'
      setBrowserState('off')
      notification.current?.close()
      return
    }
    const status = notificationStatus()
    if (status === 'unsupported') {
      browserRef.current = status
      setBrowserState(status)
      return
    }
    if (requestingPermission.current) return
    requestingPermission.current = true
    try {
      const permission = await Notification.requestPermission()
      // Some headless/embedded browsers return granted but still report denied; fail closed.
      const next =
        permission === 'granted' && Notification.permission === 'granted'
          ? 'enabled'
          : permission === 'denied' || Notification.permission === 'denied'
            ? 'denied'
            : 'off'
      browserRef.current = next
      setBrowserState(next)
    } catch {
      browserRef.current = 'unsupported'
      setBrowserState('unsupported')
    } finally {
      requestingPermission.current = false
    }
  }
  return {
    pulse,
    stale,
    reminders,
    browserState,
    toggleBrowser,
    clearReminders: () => setReminders([]),
  }
}
export type TaskPulseView = ReturnType<typeof useTaskPulse>
