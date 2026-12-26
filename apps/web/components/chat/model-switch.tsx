import { useState } from 'react'
import { ChevronDown, GitBranch } from 'lucide-react'
import { Popover } from 'radix-ui'
import type { PublicProfile, Session } from '@agent-workbench/protocol/api'
import { Button } from '../ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogFooter,
} from '../ui/dialog.tsx'
import { ModelPicker } from './model-picker.tsx'

/** 切换不会改变当前会话；确认后只创建独立分支，不发送模型请求。 */
export function ModelSwitch({
  session,
  profiles,
  disabled,
  onSwitch,
}: {
  session: Session
  profiles: PublicProfile[]
  disabled: boolean
  onSwitch: (profile: PublicProfile) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [target, setTarget] = useState<PublicProfile>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const available = profiles.filter(
    (p) => p.available && p.switchKey && (session.readOnly || p.id !== session.model?.id)
  )
  const currentLabel = session.model
    ? session.model.provider + ' / ' + session.model.model
    : session.profile
      ? '模型配置已失效 · ' + session.profile
      : '模型配置未知'
  const blocked = disabled || session.canSwitchModel !== true || !available.length
  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            id="model"
            type="button"
            aria-label="切换模型"
            disabled={blocked}
            title={blocked ? '当前会话不可切换模型或没有其他可用配置' : '创建独立分支切换模型'}
            className="flex max-w-full items-center gap-1 text-xs text-muted-foreground hover:text-foreground disabled:cursor-not-allowed"
          >
            <span className="truncate">
              {currentLabel}
              {session.readOnly ? ' · 只读' : ''}
            </span>
            {!blocked && <ChevronDown size={12} className="shrink-0" />}
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            align="start"
            sideOffset={8}
            className="z-40 w-[min(320px,calc(100vw-2rem))] rounded-lg border bg-popover p-3 shadow-lg"
          >
            <ModelPicker
              profiles={available}
              value=""
              disabled={blocked}
              label="目标模型"
              inputId="switch-model"
              onChange={(id) => {
                const profile = available.find((p) => p.id === id)
                if (profile) {
                  setError('')
                  setTarget(profile)
                  setOpen(false)
                }
              }}
            />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <Dialog
        open={!!target}
        onOpenChange={(v) => {
          if (!v && !pending) setTarget(undefined)
        }}
      >
        <DialogContent showCloseButton={!pending}>
          <DialogTitle className="flex items-center gap-2">
            <GitBranch size={18} />
            创建分支并切换模型
          </DialogTitle>
          <DialogDescription className="space-y-2" asChild>
            <div>
              <p>
                目标模型：
                <strong className="text-foreground">
                  {target?.label}（{target?.provider} / {target?.model}）
                </strong>
              </p>
              <p>
                保留原会话，并在同一工作区及权限范围内创建独立分支。新分支只继承兼容的模型消息，不复制运行、审批账本、后台任务、产物或外部副作用。
              </p>
              <p className="font-medium text-warning">
                后续发送消息时，继承的历史内容将传给所选模型服务（包括可能不同的供应商或中转地址）。确认后不会自动发送消息或重放历史工具。
              </p>
            </div>
          </DialogDescription>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="ghost" disabled={pending} onClick={() => setTarget(undefined)}>
              取消
            </Button>
            <Button
              disabled={pending || disabled || !target}
              onClick={async () => {
                if (!target) return
                setPending(true)
                setError('')
                try {
                  await onSwitch(target)
                  setTarget(undefined)
                } catch (e) {
                  setError(e instanceof Error ? e.message : '模型切换失败')
                } finally {
                  setPending(false)
                }
              }}
            >
              {pending ? '创建中…' : '确认创建分支'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
