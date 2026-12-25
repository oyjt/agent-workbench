import { BrainCircuit, Code2, FileText, GitPullRequest, Sparkles } from 'lucide-react'
import { Button } from '../ui/button.tsx'

const suggestions = [
  { Icon: Code2, title: '分析项目', text: '分析当前项目架构，列出关键模块与潜在风险' },
  {
    Icon: GitPullRequest,
    title: '审查变更',
    text: '审查当前工作区的 Git 变更并给出建议，不修改文件',
  },
  { Icon: FileText, title: '整理资料', text: '帮我梳理以下资料的关键观点并形成清晰摘要：' },
  { Icon: Sparkles, title: '头脑风暴', text: '围绕以下目标提出三个可执行方案，并比较利弊：' },
]
export function Welcome({ ready }: { ready: boolean }) {
  return (
    <div id="welcome" className="aw-content text-center">
      <div className="mx-auto mb-4 grid size-11 place-items-center rounded-xl bg-primary text-primary-foreground">
        <BrainCircuit size={25} />
      </div>
      <h2 className="text-[clamp(1.5rem,3vw,2rem)] font-semibold tracking-tight">
        {ready ? '今天想完成什么？' : '欢迎使用 Agent Workbench'}
      </h2>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">
        {ready
          ? '对话、分析项目或委托 Agent 执行任务。'
          : '请在右上角设置中配置模型，然后开始新会话。'}
      </p>
    </div>
  )
}
export function WelcomeSuggestions({ onSelect }: { onSelect: (text: string) => void }) {
  return (
    <div className="aw-content mt-4 flex flex-wrap justify-center gap-2">
      {suggestions.map(({ Icon, title, text }) => (
        <Button
          key={title}
          variant="outline"
          size="sm"
          className="aw-action rounded-full"
          onClick={() => onSelect(text)}
        >
          <Icon size={15} /> {title}
        </Button>
      ))}
    </div>
  )
}
