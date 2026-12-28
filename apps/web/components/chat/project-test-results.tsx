import { Terminal } from 'lucide-react'
import type { ProjectTestResult } from '@agent-workbench/protocol/run'
import { CodeOutput } from '../code-output.tsx'
const statuses = {
  awaiting: '等待审批',
  rejected: '已拒绝',
  running: '执行中',
  unknown: '结果未核实',
  passed: '退出码通过',
  failed: '执行失败',
  truncated: '输出截断 · 未完全核实',
}

/** 不推断测试数量；只呈现真实的受控命令记录及可安全关联的诊断。 */
export function ProjectTestResults({ results }: { results: ProjectTestResult[] }) {
  return (
    <section className="mb-4 space-y-2" aria-label="项目测试">
      <h3 className="flex items-center gap-1.5 font-medium">
        <Terminal size={16} />
        项目测试
      </h3>
      {results.map((item) => (
        <details className="rounded-lg border p-2 text-xs" key={item.callId}>
          <summary className="cursor-pointer list-none">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium break-all">{item.script ?? item.name}</span>
              <span
                className={
                  item.status === 'passed'
                    ? 'text-success'
                    : item.status === 'failed'
                      ? 'text-error'
                      : 'text-muted-foreground'
                }
              >
                {statuses[item.status]}
              </span>
            </div>
            <div className="mt-1 text-muted-foreground">
              退出码 {item.exitCode ?? '未知'} ·{' '}
              {item.durationMs === null ? '耗时未知' : Math.round(item.durationMs) + ' ms'}
            </div>
            {item.frameworks?.length ? (
              <p className="mt-1 text-muted-foreground">{item.frameworks.join(' / ')}</p>
            ) : null}
            {item.reportedCounts && (
              <p className="mt-1 text-muted-foreground">
                输出报告：通过 {item.reportedCounts.passed} / 失败 {item.reportedCounts.failed} /
                总计 {item.reportedCounts.tests}（跳过 {item.reportedCounts.skipped} · TODO{' '}
                {item.reportedCounts.todo}）
              </p>
            )}
            {item.git && (
              <p className="mt-1 text-muted-foreground">
                可见 Git 快照：
                {
                  { unchanged: '前后证据一致', changed: '测试期间发生变化', unknown: '未完全核实' }[
                    item.git.state
                  ]
                }
              </p>
            )}
          </summary>
          {!!item.diagnostics?.length && (
            <div className="mt-2 space-y-1">
              <p className="font-medium">诊断</p>
              {item.diagnostics.map((diagnostic, i) => (
                <div className="rounded border p-2" key={i}>
                  <p className="break-all font-medium">
                    {diagnostic.path}:{diagnostic.line}
                    {diagnostic.column ? ':' + diagnostic.column : ''}
                    {diagnostic.code ? ' · ' + diagnostic.code : ''}
                  </p>
                  <p className="mt-1 break-words text-muted-foreground">{diagnostic.message}</p>
                </div>
              ))}
            </div>
          )}
          {item.stdout && (
            <div className="mt-2">
              <CodeOutput title="标准输出预览" value={item.stdout} />
            </div>
          )}
          {item.stderr && (
            <div className="mt-2">
              <CodeOutput title="标准错误预览" value={item.stderr} />
            </div>
          )}
          {item.git && (item.git.before || item.git.after) && (
            <p className="mt-2 break-all text-muted-foreground">
              Git 证据：{item.git.before?.slice(0, 12) ?? '未知'} →{' '}
              {item.git.after?.slice(0, 12) ?? '未知'}
            </p>
          )}
        </details>
      ))}
      <p className="text-xs text-muted-foreground">
        只记录已登记且经批准的真实命令。输出摘要不独立证明测试真实性，完整有界输出见工具历史。退出码不等于所有需求已验收。
      </p>
    </section>
  )
}
