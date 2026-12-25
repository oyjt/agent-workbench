import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import type { AppStore, ChatRun } from '../storage/index.ts'
import type { Workspace } from '../workspace/index.ts'

/** 仅执行启动时由用户配置的固定命令。后台进程未知结果绝不自动重放。 */
export class JobManager {
  private active = new Map<
    string,
    { session: string; abort: AbortController; done: Promise<void> }
  >()
  private readonly workspace: Workspace
  constructor(workspace: Workspace) {
    this.workspace = workspace
  }
  tools(store: AppStore, run: ChatRun): ToolSet {
    const names = Object.keys(this.workspace.commands)
    if (!names.length) return {}
    return {
      start_job: tool({
        description:
          '经人工批准后在后台运行固定项目命令；返回任务 ID，可以稍后查询，不等待执行完成',
        inputSchema: z.object({ name: z.enum(names as [string, ...string[]]) }).strict(),
        execute: ({ name }) => this.start(store, run, name),
      }),
      job_status: tool({
        description: '查询当前会话后台任务的真实状态和有限输出，不启动或重试任务',
        inputSchema: z.object({}).strict(),
        execute: () => store.jobs(run.session).slice(0, 3),
      }),
      cancel_job: tool({
        description: '请求停止当前会话的后台命令；不保证已发生副作用可以撤销',
        inputSchema: z.object({ id: z.uuid() }).strict(),
        execute: ({ id }) => this.cancel(store, run.session, id),
      }),
    }
  }
  start(store: AppStore, run: ChatRun, name: string) {
    if (!Object.hasOwn(this.workspace.commands, name)) throw Error('命令未配置')
    if (this.active.size >= 2) return { status: 'rejected', message: '后台命令并发已满' }
    const id = store.createJob(run, name),
      abort = new AbortController()
    const done = this.workspace
      .command(name, abort.signal)
      .then(
        (result) => {
          store.finishJob(id, result.exitCode === 0 ? 'succeeded' : 'failed', {
            ...result,
            stdout: result.stdout.slice(0, 8192),
            stderr: result.stderr.slice(0, 8192),
          })
        },
        () =>
          store.finishJob(id, 'interrupted', {
            message: '命令被终止或启动失败；如有外部副作用须核实',
          })
      )
      .finally(() => this.active.delete(id))
    this.active.set(id, { session: run.session, abort, done })
    return { id, status: 'running' }
  }
  async cancel(store: AppStore, session: string, id: string) {
    const job = this.active.get(id)
    if (!job || job.session !== session) throw Error('当前进程没有可取消的任务')
    job.abort.abort()
    await job.done
    return store.jobs(session).find((j) => j.id === id)
  }
  async close() {
    for (const job of this.active.values()) job.abort.abort()
    await Promise.allSettled([...this.active.values()].map((j) => j.done))
  }
}
