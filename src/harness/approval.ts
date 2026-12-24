import { randomUUID } from 'node:crypto'
import type { ApprovalRequest, Approve } from './tools.ts'

// 审批只能由应用层发起和确认，模型不能伪造批准结果。
export class ApprovalBroker {
  #pending = new Map<string, (allow: boolean) => void>()
  request(notify: (request: ApprovalRequest) => void): Approve {
    return (request, signal) => new Promise<boolean>(resolve => {
      if (signal.aborted) return resolve(false)
      const id = randomUUID()
      const settle = (allow: boolean) => {
        this.#pending.delete(id)
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        resolve(allow)
      }
      const cancel = () => settle(false)
      const timer = setTimeout(cancel, 60_000)
      this.#pending.set(id, settle)
      signal.addEventListener('abort', cancel, { once: true })
      try { notify({ ...request, id }) } catch { cancel() }
    })
  }
  respond(id: string, allow: boolean): boolean {
    const callback = this.#pending.get(id)
    if (!callback) return false
    callback(allow)
    return true
  }
}
