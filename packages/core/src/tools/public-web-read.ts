// 仅由已注册的内置网络读取工具标记；对象展开（计时、权限和发现层）保留 Symbol。
const trustedPublicRead = Symbol('workbench.public-web-read')
export function markPublicWebRead<T extends object>(definition: T): T {
  return Object.assign(definition, { [trustedPublicRead]: true })
}
export function isPublicWebRead(name: string, definition: unknown) {
  return (
    name === 'web_fetch' &&
    !!definition &&
    typeof definition === 'object' &&
    trustedPublicRead in definition &&
    definition[trustedPublicRead] === true
  )
}

// 对 UI 和 SDK 仅保留内置工具已知错误，不转发 DNS/代理/HTTP 服务商原始响应或密钥。
export function safeWebErrorText(error: unknown): string | undefined {
  const value = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return /^(?:仅支持无凭据的公网 HTTP\/HTTPS 网页|拒绝本地主机名|拒绝本地网络|拒绝非公网地址|拒绝解析到非公网地址的网页|网页未提取到可阅读正文|网页结构超过安全解析限制|网页解析正在繁忙，请稍后重试|网页解析超时|网页无法安全解析|网页读取已取消或超时|网页重定向无效或次数超限|不支持该网页内容类型|网页请求失败（HTTP \d{3}）|网页读取已取消|网页读取超时|网页连接失败|网页重定向次数超限|网页读取失败，请核对链接或网络|本轮已尝试读取该网址；请根据实际结果答复，不要重复请求|不读取猜测的网址；仅可使用用户给出的链接或本轮真实检索来源|响应超过大小限制)$/.test(
    value
  )
    ? value
    : undefined
}
