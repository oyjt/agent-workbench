import { memo, useEffect, useState } from 'react'
import { Streamdown, defaultComponents, type PluginConfig } from 'streamdown'
import type { WebSource } from '@agent-workbench/protocol/search'
import { CitationMarker, SourcePanel } from './sources.tsx'
import { citationIndex, numberedSources } from '../../lib/search-sources.ts'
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
  sources = [],
  citationUrls = [],
  showSources = true,
  safePreview = false,
}: {
  text: string
  streaming?: boolean
  sources?: WebSource[]
  citationUrls?: string[]
  showSources?: boolean
  safePreview?: boolean
}) {
  const [selected, setSelected] = useState<number | undefined>(undefined)
  const verified = numberedSources(sources)
  const native = [
    ...new Set(
      citationUrls.map((url) => citationIndex(verified, url)).filter((index) => index >= 0)
    ),
  ]
  const [plugins, setPlugins] = useState<PluginConfig>({ cjk })
  const [failed, setFailed] = useState(false)
  const needsCode = /(?:^|\n)\s*[`~]{3,}/.test(text)
  const needsMath = !safePreview && /\$[^\n$]+\$|\$\$|\\\(|\\\[/.test(text)
  const needsMermaid = !safePreview && /(?:^|\n)\s*[`~]{3,}mermaid\b/i.test(text)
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
    <div className="aw-message-text">
      <Streamdown
        mode={streaming ? 'streaming' : 'static'}
        isAnimating={streaming}
        plugins={plugins}
        skipHtml
        urlTransform={(url, key) =>
          safePreview || key === 'src' || !/^https?:\/\//i.test(url) ? '' : url
        }
        components={{
          a: (props) => {
            if (safePreview) return <span>{props.children}</span>
            const index = citationIndex(verified, props.href)
            return index < 0 ? (
              <defaultComponents.a {...props} />
            ) : (
              <>
                {props.children}
                <CitationMarker
                  index={index}
                  title={verified[index].title}
                  onSelect={setSelected}
                />
              </>
            )
          },
          img: ({ alt }) => (
            <span className="text-muted-foreground">[图片{alt ? ': ' + alt : ''}，未自动加载]</span>
          ),
        }}
        linkSafety={{ enabled: true }}
        shikiTheme={['github-light', 'github-dark']}
        controls={
          safePreview
            ? false
            : {
                code: { copy: true, download: true },
                table: { copy: true, download: true },
                mermaid: { copy: true, fullscreen: true },
                image: false,
              }
        }
        mermaid={{ config: { securityLevel: 'strict', flowchart: { htmlLabels: false } } }}
        translations={{ copyCode: '复制代码', copied: '已复制', close: '关闭' }}
      >
        {text}
      </Streamdown>
      {!!native.length && (
        <div className="mt-2 text-xs text-muted-foreground">
          供应商标注来源{' '}
          {native.map((index) => (
            <CitationMarker
              key={index}
              index={index}
              title={verified[index].title}
              onSelect={setSelected}
            />
          ))}
        </div>
      )}
      {!!verified.length && (showSources || selected !== undefined) && (
        <SourcePanel sources={verified} selected={selected} />
      )}
      {failed && (
        <p className="mt-1 text-xs text-muted-foreground">部分增强渲染器加载失败，保留原始内容。</p>
      )}
    </div>
  )
})
