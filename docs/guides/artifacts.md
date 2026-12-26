# 会话产物

在对话中请 Agent 生成可交付的文本文件，例如“把方案保存为实施计划.md”。Agent 使用真实的工具创建产物；批准工具调用后，点击顶部“会话产物”查看、编辑或下载。拒绝批准不会写入任何产物。

## 功能范围

- 支持 Markdown、UTF-8 文本、JSON、CSV、TypeScript、Python、YAML、HTML、CSS、JavaScript、SVG 和日志文件。
- 文本每份不超过 32 KiB，真实二进制文档每份不超过 2 MiB；每个会话合计最多 32 份，文件名不包含路径或控制字符；仅允许明确列出的扩展名。
- 提供文件列表、名称、实际 UTF-8 字节数、版本与正文；支持 Markdown 渲染、JSON 格式化、CSV 表格、TypeScript / Python / YAML 语法高亮，以及可随时切换的原文「源码」。TXT 和日志直接展示纯文本。预览不修改原文、不执行代码，不自动访问正文中的链接。可全屏查看，并在全屏中切换源码和下载。
- HTML 与 SVG 支持安全静态预览；受控 HTML 元素（包括 details/summary 原生折叠）、SVG 基本几何和文字、白名单 CSS 布局与外观属性可以渲染。独立 CSS 无 HTML 目标、JavaScript 无法证明导航隔离，均只提供源码和下载。
- JSON 预览保留数字及重复键的原始字面量，仅格式化空白；超过深度或展示预算、解析失败时回退原文。CSV 支持双引号转义、BOM、CRLF 与多行字段，最多展示 100 行 × 24 列，超过限制显式提示，完整内容仍可查看源码或下载。
- 文本编辑须基于当前版本保存，二进制仅支持下载。多个窗口并发更新时拒绝过时版本，保留当前输入，避免静默覆盖。执行中、未完成待恢复、已归档或配置失效的会话不允许手工编辑。
- 产物独立于工作区，只保存在现有 SQLite 会话数据中；刷新或服务重启可恢复。分支复制历史而不是产物，删除会话同时删除所属产物。

## Agent 工具

| 工具 | 权限与行为 |
| --- | --- |
| `artifact_list` | 当前会话的产物元数据，只读 |
| `artifact_read` | 读取指定产物（含版本），只读 |
| `artifact_create` | 创建新文件，不覆盖同名文件；默认需要批准 |
| `artifact_generate_document` | 经审批生成真实 PDF/DOCX/XLSX 文件，独立校验后保存 |
| `artifact_update` | 指定 ID、期望版本及完整正文更新；默认需要批准 |

工具沿用现有 Zod 校验、Policy、SDK 审批与 effect 账本，不接入新的 Agent 循环。重复已提交调用可复用账本结果；若进程在提交与记账之间中断，保守进入待核实状态。已成功保存的产物不会被自动删除或重写。产物的来源任务在 SQLite 中记录，文件不暴露给其他会话。

## 安全边界

文本下载由服务端强制使用 `text/plain`，二进制下载使用已验证的格式 MIME；均使用 `Content-Disposition: attachment` 与 nosniff、sandbox CSP，下载原文不受预览格式化影响；Markdown 预览忽略 HTML、外部图片、可点击链接与 Mermaid/数学增强，代码和 CSV 单元格只作为文本。JSON/CSV/代码正文不是权限指令。打开 CSV 或代码前仍应核实公式、命令及内容。产物不是宿主目录的文件，不提供任意路径访问、服务器代码执行或任意 HTML/JS 预览。HTML/SVG 原文通过惰性 template 解析，仅重新构造有限静态标签/属性，HTML 的 CSSOM 只保留白名单属性与简单选择器，不保留外部资源、@import、SVG 引用、脚本、事件、链接导航、表单、iframe 或 meta refresh。构造结果放入不授予任何权限的 sandbox srcdoc（无 allow-scripts、allow-same-origin 等），内部 CSP default-src none、script/connect/img/font/frame/object none，唯独允许已筛选的行内样式。原始内容不进入宿主 DOM、不成为活动文档。超限或不支持的结构回退源码；样式和内容可能与下载后本地运行不同。JavaScript 即使在 allow-scripts sandbox 中仍可能 self-navigation，CSP 不可靠阻断所有导航，因此不启用任意脚本执行；这不是在线 IDE。暂不实现 PPTX、在线二进制编辑、协作和完整版本历史。使用当前文本版本进行原子比较更新，不提供旧版本恢复。

验证：Vitest 使用真实 SQLite 与官方 SDK mock stream 验证审批拒绝、重启恢复、会话边界、版本冲突与大小边界；Playwright 使用本地真实 Hono 服务、mock HTTP Model 和 Chromium 验证真实工具审批、Markdown/JSON/CSV/代码及无效格式回退、无外部资源请求、原文切换、编辑与版本冲突、原始字节下载和刷新恢复，以及 HTML/SVG 恶意脚本、外网/宿主 API、本地地址、导航、弹窗、全屏沙箱边界。未发起线上模型付费调用。

## 与工作区文件变更的区别

v0.9.0 顶部「文件与产物」面板同时显示实际附件及独立的文件变更区域。原生 create_file / replace_text 的审批绑定拟议内容及 SHA，实际写入核实后才标记已验证；拒绝、过期、无变化和未核实均非成功变更。产物仍为独立 SQLite 文本或 BLOB 文件，不等同宿主工作区文件。Shell/MCP 不追踪完整差异。


## 真实文档生成

配置 `AGENT_SKILLS_DIR=./skills` 启用仓库中的 `document-generation` Skill。模型按需加载技能后使用 `artifact_generate_document`，与创建文本一样必须通过现有人工审批及 effect 账本；运行取消、权限拒绝或状态不明确时不会盲目生成/重放。审批后由固定适配器在有内存/时间限制的 Worker 中生成；不运行模型脚本、不允许模型指定任意路径、网络资源、任意模板、宏或公式，不传递模型密钥。Worker 不是 OS 沙箱。

- PDF：标题和段落，自动分页。默认 Helvetica 仅支持 ASCII；中文或其他字符需管理员在环境配置字体路径 `AGENT_DOCUMENT_PDF_FONT`（最大 32 MiB），TTC 字体集合需 `AGENT_DOCUMENT_PDF_FACE`（PostScript 名称，如 NotoSansCJKsc-Regular）。无字体或缺失字形时明确失败，不产生乱码文件。
- DOCX：标题与段落，保留普通 Unicode 正文；没有宏、嵌入物或外部关系。
- XLSX：单个命名工作表、最多 100 行 × 24 列，字符串、数字、布尔值、空值；前导 =、+、-、@ 的字符串依然是文本，不执行公式。长编号请用字符串。
- 共同结构化输入最多 24 KiB（JSON UTF-8），输出最多 2 MiB。通过已有独立 PDFJS/OOXML 读取器实际解析文件，并检查提取内容包含请求正文；检查失败则不保存。
- 使用现有 SQLite artifacts 表保存真实 BLOB（文本列的 SQLite 动态类型特性），JSON 与模型结果仅元数据；下载接口按会话检查 ID，发送原始字节和正确 MIME。文本更新接口不能覆盖二进制产物，不提供二进制原地编辑。
- 生成依赖固定为 PDFKit 0.21.0、fontkit 3.1.1（验证字体覆盖）、docx 9.21.0、write-excel-file 4.1.23；仅服务端按需加载。docx 内部依赖 @types/node 26，项目直接 Node 类型仍为 22；支持既有 Node 22/24/26 LTS/兼容测试矩阵。

验证使用真实生成文件及独立解析（PDF 含 ASCII、配置 Noto TTC 时验证实际中文，DOCX/XLSX 含中文内容），真实 SDK 审批、SQLite 重开恢复、拒绝与未知副作用保护；Chromium 通过本地 HTTP SDK fixture 加载技能、批准生成、下载各格式并比对字节哈希/解析内容。无在线付费模型调用。
