export function Welcome({ ready }: { ready: boolean }) {
  return (
    <div id="welcome" className="aw-content text-center">
      <h2 className="text-[clamp(1.5rem,3vw,1.85rem)] font-semibold tracking-tight">
        {ready ? '今天想完成什么？' : '欢迎使用 Agent Workbench'}
      </h2>
      {!ready && <p className="mt-2 text-sm text-muted-foreground">请在左下角设置中配置模型。</p>}
    </div>
  )
}
