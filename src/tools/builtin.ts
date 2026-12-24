import { tool } from 'ai'
import { z } from 'zod'

export const builtinTools = {
  sum: tool({
    description: '计算一组有限数字的和，返回实际计算结果',
    inputSchema: z.object({ numbers: z.array(z.number()).min(1).max(100) }).strict(),
    execute: async ({ numbers }) => {
      const result = numbers.reduce((total, value) => total + value, 0)
      if (!Number.isFinite(result)) throw Error('数值超出有限范围')
      return result
    },
  }),
  current_time: tool({
    description: '获取当前 UTC 时间',
    inputSchema: z.object({}).strict(),
    execute: async () => new Date().toISOString(),
  }),
}
