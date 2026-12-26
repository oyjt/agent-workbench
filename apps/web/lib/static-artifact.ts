/**
 * HTML/CSS/SVG 只做静态白名单投影。原文件从不成为 iframe 文档；
 * template 惰性解析，重新序列化安全结构，再由无权限沙箱和拒绝网络 CSP 兜底。
 */
const html = new Set(
  'article section main header footer aside div span h1 h2 h3 h4 h5 h6 p pre code blockquote ul ol li dl dt dd table thead tbody tfoot tr th td caption strong b em i u s small sub sup br hr details summary progress meter'.split(
    ' '
  )
)
const svg = new Set(
  'svg g rect circle ellipse line polyline polygon path text tspan title desc'.split(' ')
)
const svgAttributes = new Set(
  'viewBox width height x y x1 x2 y1 y2 cx cy r rx ry d points fill stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray fill-rule opacity fill-opacity stroke-opacity transform text-anchor dominant-baseline font-size font-weight'.split(
    ' '
  )
)
const styleProperties = new Set(
  'color background-color border border-color border-style border-width border-radius border-top border-right border-bottom border-left box-shadow opacity display flex flex-direction flex-wrap flex-grow flex-shrink flex-basis align-items align-self justify-content gap row-gap column-gap grid-template-columns grid-template-rows width min-width max-width height min-height max-height margin margin-top margin-right margin-bottom margin-left padding padding-top padding-right padding-bottom padding-left font font-family font-size font-weight font-style line-height letter-spacing text-align text-decoration text-transform white-space word-break overflow-wrap vertical-align list-style-type table-layout border-collapse border-spacing overflow overflow-x overflow-y'.split(
    ' '
  )
)
const svgNamespace = 'http://www.w3.org/2000/svg'
const htmlNamespace = 'http://www.w3.org/1999/xhtml'
const escape = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

function safeCss(style: CSSStyleDeclaration) {
  const declarations: string[] = []
  for (const property of Array.from(style)) {
    const value = style.getPropertyValue(property)
    // CSSOM 解析后仍拒绝转义、引用、任意资源函数和字符串。只保留有限布局/样式属性。
    if (
      styleProperties.has(property) &&
      /^[\w\s#%(),.+/-]+$/u.test(value) &&
      !/(?:url|image-set|expression|var|attr|paint|element)\s*\(/i.test(value)
    )
      declarations.push(property + ':' + value)
  }
  return declarations.join(';')
}

function safeRules(css: string) {
  // 构造样式表从不挂载到宿主；@import 与其它 at-rule 不进入结果。
  try {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(css)
    return Array.from(sheet.cssRules)
      .slice(0, 128)
      .flatMap((rule) => {
        if (!(rule instanceof CSSStyleRule) || !/^[\w\s,.#>+~*:()-]+$/u.test(rule.selectorText))
          return []
        const style = safeCss(rule.style)
        return style ? [rule.selectorText + '{' + style + '}'] : []
      })
      .join('\n')
  } catch {
    return ''
  }
}

export const staticArtifactCsp = [
  "default-src 'none'",
  "script-src 'none'",
  "style-src 'unsafe-inline'",
  "connect-src 'none'",
  "img-src 'none'",
  "font-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

export function staticArtifactDocument(
  content: string,
  format: 'html' | 'svg'
): string | undefined {
  try {
    const template = document.createElement('template')
    template.innerHTML = content
    const styles: string[] = []
    let count = 0
    const render = (node: Node, depth: number, insideSvg: boolean): string => {
      if (++count > 1500 || depth > 40) throw Error('预览结构超过上限')
      if (node.nodeType === Node.TEXT_NODE) return escape(node.textContent ?? '')
      if (!(node instanceof Element)) return ''
      const tag = node.localName
      const isSvg = node.namespaceURI === svgNamespace
      if (isSvg && !svg.has(tag)) return ''
      if (!isSvg && (insideSvg || node.namespaceURI !== htmlNamespace)) return ''
      if (format === 'svg' && !isSvg) return ''
      if (tag === 'style' && !isSvg) {
        if (styles.length < 8) styles.push(safeRules(node.textContent ?? ''))
        return ''
      }
      const outputTag = !isSvg && tag === 'a' ? 'span' : tag
      if (!isSvg && !html.has(outputTag)) return ''
      const attributes: string[] = []
      for (const attr of Array.from(node.attributes)) {
        if (attr.namespaceURI) continue
        const name = attr.name
        let value = attr.value
        if (name === 'style' && !isSvg) {
          const dummy = document.createElement('div')
          dummy.setAttribute('style', value)
          value = safeCss(dummy.style)
          if (!value) continue
        } else if (isSvg && svgAttributes.has(name)) {
          // SVG 不支持 URI 引用、外部资源、动画或 foreignObject。
          if (!/^[\w\s#%(),.+/-]+$/u.test(value) || /url\s*\(/i.test(value)) continue
        } else if (!isSvg && ['class', 'id'].includes(name)) {
          if (!/^[\w\s-]+$/u.test(value)) continue
        } else if (!isSvg && ['colspan', 'rowspan', 'value', 'max', 'min'].includes(name)) {
          if (!/^\d{1,4}(?:\.\d{1,3})?$/.test(value)) continue
        } else if (!isSvg && tag === 'details' && name === 'open') {
          value = ''
        } else continue
        attributes.push(name + '="' + escape(value) + '"')
      }
      const start = '<' + outputTag + (attributes.length ? ' ' + attributes.join(' ') : '') + '>'
      if (!isSvg && ['br', 'hr'].includes(outputTag)) return start
      return (
        start +
        Array.from(node.childNodes)
          .map((child) => render(child, depth + 1, isSvg))
          .join('') +
        '</' +
        outputTag +
        '>'
      )
    }
    const sourceNodes = Array.from(template.content.childNodes)
    if (
      format === 'svg' &&
      !sourceNodes.some(
        (node) =>
          node instanceof Element && node.localName === 'svg' && node.namespaceURI === svgNamespace
      )
    )
      return undefined
    const body = sourceNodes.map((node) => render(node, 0, false)).join('')
    if (!body.trim()) return undefined
    const css = styles.join('\n')
    if (body.length + css.length > 128 * 1024) return undefined
    return (
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
      staticArtifactCsp +
      '"><meta name="referrer" content="no-referrer"><style>html{color-scheme:light dark}body{margin:12px;font:14px/1.6 system-ui;overflow-wrap:anywhere}svg{max-width:100%;height:auto}pre{white-space:pre-wrap}table{max-width:100%;border-collapse:collapse}td,th{padding:4px 8px;border:1px solid #9995}' +
      css +
      '</style></head><body>' +
      body +
      '</body></html>'
    )
  } catch {
    return undefined
  }
}
