import { memo, useEffect, useState } from 'react'
import { Streamdown, type PluginConfig } from 'streamdown'
import { cjk } from '@streamdown/cjk'

let mathStyles: Promise<void> | undefined
function loadMathStyles() {
  return (mathStyles ??= new Promise<void>((resolve, reject) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = '/assets/math.css'
    link.onload = () => resolve()
    link.onerror = () => {
      link.remove()
      mathStyles = undefined
      reject(Error('公式样式加载失败'))
    }
    document.head.append(link)
  }))
}

/** 每次只加载实际出现的增强渲染器；原始 Markdown 不因增强功能失败而消失。 */
export const MarkdownMessage = memo(function MarkdownMessage({
  text,
  streaming = false,
}: {
  text: string
  streaming?: boolean
}) {
  const [plugins, setPlugins] = useState<PluginConfig>({ cjk })
  const [failed, setFailed] = useState(false)
  const needsCode = /(?:^|\n)\s*[`~]{3,}/.test(text)
  const needsMath = /\$[^\n$]+\$|\$\$|\\\(|\\\[/.test(text)
  const needsMermaid = /(?:^|\n)\s*[`~]{3,}mermaid\b/i.test(text)
  useEffect(() => {
    let cancelled = false
    void Promise.allSettled([
      needsCode
        ? import('@streamdown/code').then((module) => ({ code: module.code }))
        : Promise.resolve({}),
      needsMath
        ? Promise.all([import('@streamdown/math'), loadMathStyles()]).then(([module]) => ({
            math: module.createMathPlugin({ singleDollarTextMath: true }),
          }))
        : Promise.resolve({}),
      needsMermaid
        ? import('@streamdown/mermaid').then((module) => ({
            mermaid: module.createMermaidPlugin({
              config: { securityLevel: 'strict', flowchart: { htmlLabels: false } },
            }),
          }))
        : Promise.resolve({}),
    ]).then((results) => {
      if (cancelled) return
      setPlugins((old) =>
        Object.assign(
          {},
          old,
          ...results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
        )
      )
      setFailed(results.some((result) => result.status === 'rejected'))
    })
    return () => {
      cancelled = true
    }
  }, [needsCode, needsMath, needsMermaid])
  return (
    <div className="min-w-0 break-words text-[15px] leading-7">
      <Streamdown
        mode={streaming ? 'streaming' : 'static'}
        isAnimating={streaming}
        plugins={plugins}
        skipHtml
        urlTransform={(url, key) => (key === 'src' || !/^https?:\/\//i.test(url) ? '' : url)}
        components={{
          img: ({ alt }) => (
            <span className="text-muted-foreground">[图片{alt ? ': ' + alt : ''}，未自动加载]</span>
          ),
        }}
        linkSafety={{ enabled: true }}
        shikiTheme={['github-light', 'github-dark']}
        controls={{
          code: { copy: true, download: true },
          table: { copy: true, download: true },
          mermaid: { copy: true, fullscreen: true },
          image: false,
        }}
        mermaid={{ config: { securityLevel: 'strict', flowchart: { htmlLabels: false } } }}
        translations={{ copyCode: '复制代码', copied: '已复制', close: '关闭' }}
      >
        {text}
      </Streamdown>
      {failed && (
        <p className="mt-1 text-xs text-muted-foreground">部分增强渲染器加载失败，保留原始内容。</p>
      )}
    </div>
  )
})
