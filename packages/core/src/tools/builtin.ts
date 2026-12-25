import { tool } from 'ai'
import { z } from 'zod'

export const builtinTools = {
  current_time: tool({
    description: '获取当前 UTC 时间',
    inputSchema: z.object({}).strict(),
    execute: async () => new Date().toISOString(),
  }),
}
