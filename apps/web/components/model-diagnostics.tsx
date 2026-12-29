import { Badge } from './ui/badge.tsx'
import { Table, TableHeader, TableRow, TableHead, TableBody, TableCell } from './ui/table.tsx'
import { Checkbox } from './ui/checkbox.tsx'
import { useEffect, useRef, useState } from 'react'
import { Info } from 'lucide-react'
import {
  diagnosticProbeSchema,
  type DiagnosticProbe,
  type DiagnosticResult,
  type ModelSetting,
} from '@agent-workbench/protocol/api'
import { api } from '../lib/api.ts'
import { Button } from './ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from './ui/dialog.tsx'

const titles = {
  connection: '基础连接',
  streaming: '流式输出',
  tools: '工具调用',
  reasoning: '推理',
  vision: '视觉输入',
  structured: '结构化输出',
  'native-search': '原生搜索',
  usage: 'Usage',
}
const statuses = {
  verified: '验证通过',
  unknown: '未能验证',
  error: '请求失败',
  'not-run': '未测试',
  blocked: '未授权或不可用',
}
const declarations = { declared: '已声明', undeclared: '未声明', 'protocol-candidate': '协议候选' }
export function ModelDiagnostics({
  profile,
  revision,
  onClose,
}: {
  profile: ModelSetting
  revision: string
  onClose: () => void
}) {
  const [selected, setSelected] = useState<DiagnosticProbe[]>(['connection', 'streaming', 'tools']),
    [result, setResult] = useState<DiagnosticResult>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const active = useRef<AbortController>(undefined)
  useEffect(() => () => active.current?.abort(), [])
  async function start() {
    if (active.current || !selected.length) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setError('')
    setResult(undefined)
    try {
      const response = await api<DiagnosticResult>(
        '/api/settings/models/' + encodeURIComponent(profile.id) + '/diagnose',
        { confirmed: true, revision, probes: selected },
        controller.signal
      )
      if (!controller.signal.aborted) setResult(response)
    } catch {
      if (!controller.signal.aborted)
        setError('诊断请求未完成；配置可能已变更或服务忙，请重新打开设置后重试。')
    } finally {
      if (active.current === controller) active.current = undefined
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-[660px]">
        <DialogTitle>模型能力诊断</DialogTitle>
        <DialogDescription>
          {profile.label} · {profile.provider} / {profile.model}　|　仅已保存配置
        </DialogDescription>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto">
          <div className="flex gap-2 rounded-lg border bg-muted/40 p-3 text-xs leading-relaxed text-muted-foreground">
            <Info size={16} className="shrink-0" />
            <p>
              诊断会向模型供应商发送固定测试内容，可能产生费用。每项最多一次模型请求，Usage
              随请求采集；原生搜索也可能产生额外费用。不会发送会话、项目文件或用户附件，不会执行本地工具。诊断取消不保证撤回已计费请求。
            </p>
          </div>
          <div className="flex justify-between gap-2 text-xs text-muted-foreground" role="status">
            <span>
              {result
                ? `本次尝试 ${result.requests} 项 · ${result.elapsedMs} ms`
                : `已选择 ${selected.length} 项 · 最多 ${selected.length} 次模型请求`}
            </span>
            <span>{busy ? '诊断进行中…' : result ? '本次结果' : '尚未执行'}</span>
          </div>
          {error && (
            <p role="alert" className="text-sm text-error">
              {error}
            </p>
          )}
          <Table
            aria-label="模型诊断结果"
            className="w-full min-w-[320px] table-fixed text-xs sm:text-sm"
          >
            <TableHeader className="bg-muted/60 text-xs">
              <TableRow>
                <TableHead
                  scope="col"
                  className="w-[38%] whitespace-normal p-2 text-left font-medium"
                >
                  诊断项目
                </TableHead>
                <TableHead
                  scope="col"
                  className="w-[25%] whitespace-normal p-2 text-left font-medium"
                >
                  已声明
                </TableHead>
                <TableHead scope="col" className="whitespace-normal p-2 text-left font-medium">
                  实际验证
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {([...diagnosticProbeSchema.options, 'usage'] as const).map((probe) => {
                const row = result?.rows.find((item) => item.probe === probe)
                const declaration =
                  row?.declaration ??
                  ((probe === 'reasoning' && profile.reasoning) ||
                  (probe === 'vision' && profile.supportsImages)
                    ? 'declared'
                    : 'undeclared')
                return (
                  <TableRow key={probe}>
                    <TableHead
                      scope="row"
                      className="h-auto whitespace-normal p-2 text-left font-medium text-foreground"
                    >
                      {probe === 'usage' ? (
                        <span>
                          Usage{' '}
                          <small className="block text-muted-foreground font-normal">
                            随请求采集
                          </small>
                        </span>
                      ) : (
                        <label className="flex items-center gap-2">
                          <Checkbox
                            checked={selected.includes(probe)}
                            disabled={busy}
                            onCheckedChange={(checked) => {
                              setResult(undefined)
                              setSelected((old) =>
                                checked === true
                                  ? [...old, probe]
                                  : old.filter((item) => item !== probe)
                              )
                            }}
                          />
                          {titles[probe]}
                        </label>
                      )}
                    </TableHead>
                    <TableCell className="whitespace-normal p-2 text-muted-foreground">
                      {declarations[declaration]}
                    </TableCell>
                    <TableCell className="whitespace-normal break-words p-2">
                      <Badge
                        variant="secondary"
                        className={
                          row?.status === 'verified'
                            ? 'bg-success/10 text-success'
                            : row?.status === 'error'
                              ? 'bg-error/10 text-error'
                              : row?.status === 'blocked'
                                ? 'bg-warning/10 text-warning'
                                : 'text-muted-foreground'
                        }
                      >
                        {statuses[row?.status ?? 'not-run']}
                      </Badge>
                      {row && (row.status !== 'not-run' || row.detail !== '未选择或未执行') && (
                        <small className="block mt-1 leading-relaxed text-muted-foreground">
                          {row.detail}
                          {row.elapsedMs === undefined ? '' : ` · ${row.elapsedMs} ms`}
                        </small>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          {result && (
            <p className="text-xs text-muted-foreground">
              报告 Token：输入 {result.usage.inputTokens ?? '未知'} · 输出{' '}
              {result.usage.outputTokens ?? '未知'} · 总计 {result.usage.totalTokens ?? '未知'}
            </p>
          )}
        </div>
        <DialogFooter className="items-stretch border-t pt-3 sm:items-center sm:justify-between">
          <p className="flex-1 text-center text-xs text-muted-foreground sm:text-left">
            本次结果不自动修改模型声明。
          </p>
          <Button variant="outline" onClick={onClose}>
            {busy ? '取消诊断' : '关闭'}
          </Button>
          <Button disabled={busy || !selected.length} onClick={() => void start()}>
            {busy ? '诊断中…' : result ? '重新诊断' : '确认开始诊断'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
