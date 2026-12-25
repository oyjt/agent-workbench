import { useState } from 'react'
import { Wrench } from 'lucide-react'
import type { ToolInfo } from '@agent-workbench/protocol/search'
import { api } from '../lib/api.ts'
import { Button } from './ui/button.tsx'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog.tsx'

export function ToolManager({ session }: { session?: string }) {
  const [open, setOpen] = useState(false),
    [items, setItems] = useState<ToolInfo[]>([]),
    [error, setError] = useState('')
  async function show() {
    setOpen(true)
    setError('')
    try {
      const res = await api<{ tools: ToolInfo[] }>(
        '/api/tools' + (session ? '?session=' + encodeURIComponent(session) : '')
      )
      setItems(res.tools)
    } catch {
      setError('无法读取当前工具列表')
    }
  }
  return (
    <>
      <Button
        size="icon-sm"
        variant="ghost"
        className="aw-action"
        title="工具管理"
        aria-label="工具管理"
        onClick={() => void show()}
      >
        <Wrench size={16} />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[82dvh] overflow-auto sm:max-w-xl">
          <DialogTitle>工具管理</DialogTitle>
          <DialogDescription>
            当前执行配置中已注册的工具。权限由服务端策略管理，运行时还会检查搜索模式、工作区和审批。
          </DialogDescription>
          {error && <p role="alert">{error}</p>}
          {!items.length && !error && (
            <p className="text-sm text-muted-foreground">无可用工具或正在读取。</p>
          )}
          <div className="divide-y">
            {items.map((item) => (
              <div className="py-3" key={item.name}>
                <div className="flex items-center gap-2 text-sm font-medium">
                  <span>{item.name}</span>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {({ allow: '允许', ask: '待审批', deny: '禁止' } as const)[item.permission]}
                    {item.deferred ? ' · 按需' : ''}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{item.description}</p>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
