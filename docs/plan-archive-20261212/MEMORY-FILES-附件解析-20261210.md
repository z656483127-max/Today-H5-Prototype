# 文件读进记忆：PDF / Word 附件解析（C1，2026-12-10）

> 归属：DSH 后端已完成；cc 前端按本契约放开附件入口。基线 master `97acf0e`，分支 `feat/c1c2-batches`。
> 现状（旧）：`POST /api/tomorrow/memory/files` 只收 `{name, text}` 纯文本，前端如实提示「只能读纯文本」。
> 现在：同一个端点新增 base64 附件上传，服务端解析 PDF / Word `.docx` / 纯文本字节 → 文本 → 走原来的
> `memory.file` 作业（写明直写、推断进待确认），前端不需要自己转文字。

## 1. 接口（只改这一个端点）

`POST /api/tomorrow/memory/files`（账号/owner 口径不变；demo 模式仍需 `x-p5-session`）

两种 body 二选一，同时传 `text` 和 `base64` → 400：

```jsonc
// A. 旧：纯文本（保持兼容，行为不变）
{ "name": "我的简历.md", "text": "……" }

// B. 新：附件字节（推荐）
{
  "name": "我的简历.pdf",
  "mime": "application/pdf",
  "base64": "JVBERi0xLjMK……"   // 标准 base64，可省略 padding；data: 前缀不要带
}
```

- `mime` 仅作校验/提示，服务端按内容嗅探（PDF 看 `%PDF-`，DOCX 看 ZIP 里的 `word/document.xml`）；
  声明与内容不一致 → `memory_files.invalid_input`。`application/octet-stream`/空 mime 允许，按内容判断。
- 文件名 1–80 字，不能含 `/` `\`（与旧口径一致）。

成功：`202 { ok: true, object: 'memory_file', file: {...} }`
`file` 在旧字段（`fileId/name/chars/status/createdAt/updatedAt/remembered/pendingAdded/truncated`）之外新增：

| 字段 | 含义 |
|---|---|
| `format` | `pdf` / `docx` / `txt`（旧纯文本上传没有这个字段） |
| `mime` | 归一化后的 MIME（`application/pdf` / `…wordprocessingml.document` / `text/plain`） |
| `bytes` | 原始文件字节数（解析后的文本长度仍是 `chars`） |

`GET /api/tomorrow/memory/files` 的列表项同样带 `format/mime/bytes`（列表仍不返回原文）；
`GET /api/tomorrow/memory/files/:id` 返回原文 + 记下的事实，不变。

## 2. 上限与错误（都不静默）

| 限制 | 值 |
|---|---|
| 原始文件 | ≤ 5 MiB（解码后字节） |
| 解析出的文本 | ≤ 100,000 字（与 `MAX_FILE_CHARS` 一致） |
| 请求体（JSON） | ≤ 8 MiB（5 MiB × 4/3 + 余量） |
| 单次解析 | 20 秒超时 |
| 每账号文件数 | 50 份（旧口径不变） |

错误 envelope 与旧文件接口一致：`{ object: 'error', code: 'memory_files.<code>', message: '<中文原因>' }`：

| HTTP | `code` | 场景 / 前端提示建议 |
|---|---|---|
| 400 | `memory_files.invalid_input` | 字段不合法、mime 与内容不一致、text/base64 同传 |
| 400 | `memory_files.invalid_base64` | base64 不完整或含非法字符 |
| 400 | `memory_files.invalid_encoding` | 文本不是 UTF-8 |
| 403 | `memory_files.disabled` | 开关 `TOMORROW_MEMORY_FILES=0` |
| 409 | `memory_files.limit` | 超过 50 份 |
| 413 | `memory_files.too_large` | 文件 > 5 MiB（请求体本身超 8 MiB 时是通用 413 `demo.invalid_input`，message 里写上上限 KB） |
| 413 | `memory_files.text_too_large` | 解析出的文字 > 10 万字 |
| 415 | `memory_files.unsupported` | 旧版 `.doc`、xlsx/pptx/zip 等暂不支持 |
| 422 | `memory_files.encrypted` | PDF/Word 有密码 |
| 422 | `memory_files.parse_failed` | 文件损坏/格式不标准 |
| 422 | `memory_files.no_text` | 扫描件/图片 PDF，没有可提取文字 |
| 422 | `memory_files.parse_timeout` | 解析超时 |

前端建议：上传前先看文件大小（>5 MiB 直接提示，不必发请求）；失败时直接显示 `message`（已是中文，
可直接给用户看）；成功后就按旧逻辑轮询列表看 `status: reading → done/failed`。

## 3. 支持范围（本轮）

- ✅ PDF（文本型；含 CJK，走 CMap；不渲染、不 OCR）
- ✅ Word `.docx`（OOXML）
- ✅ 纯文本字节（`text/plain`、`.md`、`.csv`、`.json`）
- ❌ 扫描版 PDF / 图片（无文字层）→ `no_text`
- ❌ 旧版 `.doc`、`.xlsx`/`.pptx`、压缩包 → `unsupported`
- ❌ 加密 PDF/Word → `encrypted`

## 4. 依赖评估（为什么引这两个）

| 包 | 版本 | 许可证 | 原生依赖 | 用途 / 结论 |
|---|---|---|---|---|
| `mammoth` | 1.13.1 | BSD-2-Clause | 无（纯 JS：jszip/xmldom 等） | `.docx` → 文本；采用 |
| `pdfjs-dist` | 2.16.105 | Apache-2.0 | 无（deps 只有 dommatrix/web-streams-polyfill，均纯 JS） | PDF → 文本；采用 |
| `pdf-parse` v2 | 2.4.5 | Apache-2.0 | **有**：`@napi-rs/canvas` | 拒绝（违反无 native） |
| `pdfjs-dist` ≥3 | 3.11 / 5.x / 6.x | Apache-2.0 | **可选 native** `canvas`/`@napi-rs/canvas`；v6 在 Node 下 CMap 走 fetch，`file://` 读不到 | 拒绝（部署多一个 native 可选包；CJK CMap 会静默 0 字） |
| `officeparser` | 8.9.0 | MIT | **有**：tesseract.js + pdfjs-dist | 拒绝（重、含 OCR 依赖） |

结论：只加 **2 个纯 JS、无编译、许可证宽松** 的包；PDF 固定 `isEvalSupported:false`（CVE-2024-4367 缓解），
只做文字提取、不执行页面脚本、不渲染；`next.config.mjs` 的 `serverExternalPackages` 已登记这两个包
（CMap/字体资源要按真实路径读，不能被打包器打散）。

## 5. 测试与门禁

- 新增 `server/tomorrow/memory-file-parse.test.mjs`（17 例）：
  - 正例：PDF（内嵌带中文夹具，2540 字节）、DOCX（测试内用 TCK zip 写 OOXML）、纯文本 base64；
  - 负例：加密 PDF、坏 PDF/DOCX、>5 MiB、CFB（加密 docx / 旧 .doc）、xlsx/zip、mime 不一致、无文字、
    文字超 10 万字、坏 base64；
  - 基线：`{name,text}` 旧路径行为不变；应用层「写明直写/推断待确认/删文件连带」沿用旧测试；
  - 路由契约：202 返回 `format/mime`、422/413/400/401、body 上限 8 MiB 静态锁。
- 全量 p5 与清单刷新见报告 `C:/todaycap/c1c2-C1.md`。
