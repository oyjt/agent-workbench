import { RadioGroup, RadioGroupItem } from '../ui/radio-group.tsx'
import { Textarea } from '../ui/textarea.tsx'
import { useState } from 'react'
import { MessageCircleQuestion } from 'lucide-react'
import { questionSchema } from '@agent-workbench/protocol/question'
import type { Approval } from '../../lib/api.ts'
import { Button } from '../ui/button.tsx'

export function QuestionCard({
  approval,
  busy,
  onReply,
}: {
  approval: Approval
  busy: boolean
  onReply: (allow: boolean, answer?: string) => void
}) {
  const [answer, setAnswer] = useState(''),
    [custom, setCustom] = useState(false)
  const result = questionSchema.safeParse(approval.input)
  if (!result.success)
    return (
      <div role="alert" className="rounded-xl border border-error p-3 text-sm">
        提问数据无效{' '}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => onReply(false)}
        >
          拒绝
        </Button>
      </div>
    )
  const q = result.data
  return (
    <fieldset className="aw-surface p-3">
      <legend className="px-1 text-sm font-medium">
        <MessageCircleQuestion size={15} className="mr-1 inline" />
        Agent 需要你的回答
      </legend>
      <p className="mb-3 whitespace-pre-wrap text-sm">{q.question}</p>
      {approval.decision !== undefined ? (
        <p className="text-xs text-muted-foreground">已记录回答，等待继续</p>
      ) : (
        <>
          <div className="space-y-1.5">
            <RadioGroup
              aria-label="回答选项"
              className="gap-1.5"
              value={custom ? '' : answer}
              disabled={busy}
              onValueChange={(option) => {
                setCustom(false)
                setAnswer(option)
              }}
            >
              {q.options.map((option) => (
                <label
                  key={option}
                  className={
                    'flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ' +
                    (!custom && answer === option ? 'border-primary bg-accent' : '')
                  }
                >
                  <RadioGroupItem value={option} />
                  {option}
                </label>
              ))}
            </RadioGroup>
            {q.allowCustom && (
              <label className="block text-xs text-muted-foreground">
                {q.options.length ? '其他回答' : '你的回答'}
                <Textarea
                  aria-label="回答 Agent"
                  rows={2}
                  maxLength={1000}
                  placeholder="请输入你的回答"
                  className="mt-1 resize-y text-foreground"
                  value={custom ? answer : ''}
                  onChange={(e) => {
                    setCustom(true)
                    setAnswer(e.target.value)
                  }}
                />
              </label>
            )}
          </div>
          <div className="mt-3 flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={busy || !answer.trim()}
              onClick={() => onReply(true, answer)}
            >
              提交回答
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => onReply(false)}
            >
              拒绝回答
            </Button>
          </div>
        </>
      )}
    </fieldset>
  )
}
