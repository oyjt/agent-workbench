import { useEffect, useRef, useState } from 'react'
import type { SessionActivity } from '@agent-workbench/protocol/run'
import { api } from '../lib/api.ts'
import {
  observeSessionActivity,
  reminderText,
  type SessionReminder,
} from '../lib/session-reminders.ts'
export type BrowserReminderState = 'off' | 'enabled' | 'denied' | 'unsupported'
function notificationStatus(): BrowserReminderState {
  return typeof Notification === 'undefined' || !window.isSecureContext
    ? 'unsupported'
    : Notification.permission === 'denied'
      ? 'denied'
      : 'off'
}
/** 页面内有限轮询，只有用户主动点击才申请浏览器权限；不启动后台服务或自动操作。 */
export function useSessionActivity(
  onOpen: (target: SessionReminder) => Promise<boolean>,
  sessionIds: string[],
  visibleRun: () => string | undefined
) {
  const [pulse, setPulse] = useState<SessionActivity>()
  const [stale, setStale] = useState(false)
  const [reminders, setReminders] = useState<SessionReminder[]>([])
  const [browserState, setBrowserState] = useState<BrowserReminderState>(notificationStatus)
  const browserRef = useRef<BrowserReminderState>(browserState)
  const openRef = useRef(onOpen)
  openRef.current = onOpen
  const idsRef = useRef(sessionIds)
  idsRef.current = sessionIds
  const visibleRunRef = useRef(visibleRun)
  visibleRunRef.current = visibleRun
  const wakeRef = useRef<() => void>(() => {})
  const notification = useRef<Notification | undefined>(undefined)
  const requestingPermission = useRef(false)
  useEffect(() => {
    const abort = new AbortController()
    let previous: SessionActivity | undefined,
      timer: ReturnType<typeof setTimeout> | undefined,
      inFlight = false,
      failures = 0
    const seen = new Set<string>()
    const load = async () => {
      if (abort.signal.aborted || inFlight) return
      inFlight = true
      try {
        const next = await api<SessionActivity>(
          '/api/sessions/activity?ids=' + encodeURIComponent(idsRef.current.join(',')),
          undefined,
          abort.signal
        )
        if (abort.signal.aborted) return
        if (previous && next.observedAt < previous.observedAt) return
        const changes = observeSessionActivity(
          previous,
          next,
          seen,
          document.visibilityState === 'visible' ? visibleRunRef.current() : undefined
        )
        previous = next
        setPulse(next)
        setStale(false)
        failures = 0
        setReminders((old) =>
          old.filter((r) => {
            const item = next.items.find(
              (v) => v.session === r.session && v.run === r.run && v.id === (r.job ?? r.run)
            )
            if (!item) return next.truncated
            return (
              r.kind === 'completed' ||
              (r.kind === 'approval'
                ? item.status === 'awaiting' && item.pendingApprovals > 0
                : ['paused', 'reconcile', 'interrupted', 'failed'].includes(item.status))
            )
          })
        )
        if (browserRef.current === 'enabled' && Notification.permission !== 'granted') {
          const status = notificationStatus()
          browserRef.current = status
          setBrowserState(status)
        }
        if (changes.length) {
          const grouped = [...new Set(changes.map((r) => r.kind))]
          setReminders((old) => [...old, ...changes].slice(-20))
          if (browserRef.current === 'enabled' && Notification.permission === 'granted') {
            try {
              notification.current?.close()
              // Generic text by design: system notifications never contain names, prompts or paths.
              const notice = new Notification('Agent Workbench', {
                body: grouped.map((kind) => reminderText[kind]).join('；'),
                tag: 'agent-workbench-status',
              })
              notification.current = notice
              notice.onclick = () => {
                window.focus()
                if (changes.length === 1)
                  void openRef.current(changes[0]).then((ok) => {
                    if (ok) setReminders((old) => old.filter((r) => r.key !== changes[0].key))
                  })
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
    wakeRef.current = wake
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('focus', wake)
    void load()
    return () => {
      wakeRef.current = () => {}
      abort.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('focus', wake)
      notification.current?.close()
    }
  }, [])
  useEffect(() => {
    wakeRef.current()
  }, [sessionIds.join(',')])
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
    dismiss: (key: string) => setReminders((old) => old.filter((r) => r.key !== key)),
  }
}
export type SessionActivityView = ReturnType<typeof useSessionActivity>
