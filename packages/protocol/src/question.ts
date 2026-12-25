import { z } from 'zod'
/** Agent 的结构化提问只能由用户作答，不能由模型自行生成审批决定。 */
export const questionSchema = z
  .object({
    question: z.string().trim().min(1).max(1000),
    options: z.array(z.string().trim().min(1).max(200)).max(5).default([]),
    allowCustom: z.boolean().default(true),
  })
  .strict()
  .refine(
    (q) => new Set(q.options).size === q.options.length && (q.allowCustom || q.options.length > 0),
    '提问选项无效'
  )
export type AgentQuestion = z.infer<typeof questionSchema>
export function validateAnswer(question: AgentQuestion, answer: unknown) {
  const text = z.string().trim().min(1).max(1000).parse(answer)
  if (!question.allowCustom && !question.options.includes(text)) throw Error('请选择所列选项')
  return text
}
