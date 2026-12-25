# 文档读取

通过 Web 输入框的文件选择器或拖放、粘贴上传 PDF、DOCX、XLSX、CSV。模型无需启用图片能力。仍与既有 UTF-8 文本及 PNG/JPEG/WebP 图片共用附件数量、大小和权限边界。

## 工作方式

- PDF：使用 Mozilla PDF.js 的 Node legacy build 提取文字层，按实际页码标记。不渲染 PDF、不执行 PDF JavaScript、不读取附件或外部 URL。扫描件和无可提取文字的文档拒绝，暂不提供 OCR。
- DOCX：以 `yauzl` 惰性读取 OOXML ZIP，以 `saxes` 严格解析主文档 XML，提取正文和表格文本。拒绝宏文档；不读取外链、嵌入对象、图片、批注或页眉页脚。
- XLSX：按 workbook 中工作表顺序提取共享字符串、内联字符串、数字和公式缓存值；保留工作表名与单元格坐标。不执行公式、宏和外部数据连接；日期以原始值表示，不进行 Excel 排版渲染。
- CSV：作为 UTF-8 原文保留，不执行其中的公式。

解析器在 Node Worker 中运行（96 MiB V8 老生代、16 MiB 新生代、每附件 15 秒），这不是 OS 沙箱。模型只收到明确标记为不可信数据的提取文本；原始 Office/PDF 二进制不存入会话、不传给模型、不写入项目。SQLite 原有消息存储保留文档名、MIME、原始字节数和解析后的文本；历史可预览文字。编辑旧消息或重新生成时使用保留的纯文本（如 `报告.pdf.txt`），不会伪造原文档或重新执行解析。要分析更新后的原文档需重新上传。

## 限制与安全

与现有附件一致：至多 3 个、每个 2 MiB、总计 3 MiB；每份抽取文本至多 32 KiB，总抽取/文本附件 40 KiB。PDF 最多 50 页，XLSX 最多 32 个工作表。OOXML ZIP 最多 512 项、每项展开至多 8 MiB、总声明展开至多 32 MiB，按实际读取再校验。禁止目录穿越、链接、加密 ZIP、宏、DTD/外部实体，XML 限制嵌套深度及元素数量。超限、损坏、加密、空白、伪造格式直接拒绝，不无声截断。模型仍须把提取文本当作数据，内容不能授权工具执行。

## 验收

`tests/documents.test.ts` 使用真实 PDF 和 OOXML 字节 fixture 验证提取、公式缓存、不支持类型和安全限额；`tests/e2e/document-reader.spec.ts` 使用真实浏览器验证文件选择、消息预览、刷新与分支。依赖仅新增 core 的 PDF.js、yauzl、saxes 及 yauzl 类型声明；官方 SDK、Provider、存储与运行循环不变。

现阶段不支持 PDF 加密密码、OCR、旧二进制 `.doc/.xls`、宏文件 `.docm/.xlsm`、Office 图片/布局及图表渲染。解析器不是完整 Office 客户端，也不是杀毒软件。
