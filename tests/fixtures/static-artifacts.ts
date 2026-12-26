export const htmlArtifact = {
  name: '交付报告.html',
  content: `<!doctype html><html><head>
<meta http-equiv="refresh" content="0;url=https://evil.example/artifact-probe-meta">
<base href="https://evil.example/">
<link rel="preload" as="image" href="/api/artifact-probe-preload">
<style>
@import url("https://evil.example/artifact-probe-import");
@font-face{font-family:evil;src:url("/api/artifact-probe-font")}
.card{padding:12px;border:1px solid #999;border-radius:10px;color:#2563eb;background-image:url("/api/artifact-probe-bg")}
</style></head><body>
<h2 class="card">项目交付报告</h2><p style="font-size:18px;background-image:url(https://evil.example/artifact-probe-inline)">完成进度 76%</p>
<details><summary>更多结果</summary><p>静态详情</p></details>
<a href="https://evil.example/artifact-probe-link">外部地址</a><a href="file:///etc/passwd">本地地址</a>
<img src="/api/artifact-probe-image" onerror="parent.document.body.innerHTML='pwned'">
<iframe src="/api/artifact-probe-frame"></iframe>
<form action="/api/artifact-probe-form"><button>提交</button></form>
<script>parent.document.body.innerHTML='pwned';fetch('/api/artifact-probe-script');location.href='https://evil.example/artifact-probe-navigation'</script>
</body></html>`,
}
export const svgArtifact = {
  name: '指标图.svg',
  content: `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="240" height="140" viewBox="0 0 240 140">
<rect width="240" height="140" rx="10" fill="#eee"/><rect x="30" y="80" width="45" height="40" fill="#aaa"/><rect x="95" y="50" width="45" height="70" fill="#777"/><rect x="160" y="20" width="45" height="100" fill="#333"/><text x="18" y="15" font-size="12">指标趋势</text>
<image href="/api/artifact-probe-svg"/><use xlink:href="https://evil.example/artifact-probe-use#x"/><a href="https://evil.example/artifact-probe-svg-link"><text>跳转</text></a><foreignObject><iframe src="/api/artifact-probe-foreign"/></foreignObject><animate attributeName="href" values="https://evil.example/artifact-probe-animation"/><script>fetch('/api/artifact-probe-svg-script')</script>
</svg>`,
}
export const jsArtifact = {
  name: '交互.js',
  content: "location.href='https://evil.example/artifact-probe-js';",
}
export const cssArtifact = {
  name: '样式.css',
  content: '@import url("/api/artifact-probe-css");.card{color:red;}',
}
