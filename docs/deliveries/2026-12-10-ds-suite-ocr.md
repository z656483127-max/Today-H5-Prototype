# DS 全家桶接入·OCR / 图片消息（2026-12-10）

> 分支 `dsh/ds-suite-ocr`（基线 master `0a11c8c`），独立 worktree。
> 目标：解决「拍照/附件图片 → DeepSeek 看不了图 → 提示不支持」。先走官方 OCR，不动 ASR/TTS。
> 官方口径：<https://api-docs.deepseek.com/zh-cn/guides/ocr/>、<.../files_api/>、<.../vision/>。

## 1. 事实核对（文档 + 实测）

- `POST https://api.deepseek.com/v1/tools/ocr`，multipart 两个字段：`purpose` + `file`；`purpose` 必须在 `file` 前。
- `purpose=text_recognition`（只文字）/ `rich_layout_recognition`（图文混排）。
- 返回 `{id,object,purpose,page_count,pages:[{index,text,finish_reason}],usage}`；`text` 是模型原始输出，逐页识别可能带 `<｜ref｜>…<｜/ref｜><｜box｜>[[x1,y1,x2,y2]]<｜/box｜>`，坐标按页面宽高归一化 0–1000。
- 限制：100 MiB / 1000 页；上传 120s、总 180s；同账号并发 15（429）。
- 计费：1.5 元 / 1000 页，按成功页数（`page_count`）；失败/超时不计费。200 响应也可能是 `{error:{...}}`（识别开始后失败），必须查 `body.error`。
- 支持：PDF / Word(DOC/DOCX) / PPT(PPTX) / PNG / JPEG / WebP / GIF / BMP / TIFF；格式按内容判断。
- 2026-12-10 实测（本机 key）：
  - 700×220 文字 PNG → 200 / 2.2s / 1 页 / “明天下午三点开会\nMeeting 3PM” / usage 119+10 / `page_count=1`。
  - 纯白 PNG → 200 / 12.2s / `page_count=1`，模型补出 200 行「丼」（复读）→ 本仓判为 `ocr_no_text`；这一页仍按 1 页计费。
  - 12 字节坏 PNG → 200 + `{error:{message:"...format is not supported"}}` → `ocr_unsupported`。
  - 2 页纯图 PDF（无文字层）→ 200 / 2.5s / `page_count=2`，两页文字正确，带「第 1/2 页」标注。
  - 有文字层 PDF → 本地 pdfjs 直接出字，未调 OCR（0 元）。

## 2. 改动

| 文件 | 作用 |
|---|---|
| `server/tomorrow/memory/ocr.js`（新，L3） | DeepSeek OCR 适配：multipart 顺序、Bearer、180s 超时、错误分类、ref/box 标记清理、空白图复读判噪、按页文字/计费页数 |
| `server/tomorrow/application/uploadParse.js`（新，L4） | 上传解析门面：图片→OCR；PDF/Word/文本→本地解析；扫描 PDF（本地 `no_text`）→OCR 兜底；HEIC/AVIF 明确不支持；`parse_failed` 不浪费 OCR |
| `server/tomorrow/application/chatFiles.js` | 对话附件接 `parseUpload`；新增 `format=image`、页数/OCR 标记；附件标记支持「图片」；给模型的块标「图片 OCR」 |
| `server/tomorrow/application/memoryFiles.js` | 「读进记忆」的 base64 上传同样走 `parseUpload`（图片可读进记忆） |
| `app/api/tomorrow/conversations/files/route.js`、`memory/files/route.js` | OCR 错误码 → 402/403/408/413/415/422/429/502/503/504；`maxDuration=180` |
| `public/tomorrow-v4.js`、`public/tomorrow.html` | 「拍照」带 `capture=environment`；接受 PNG/JPEG/WebP/GIF/BMP/TIFF；图片条标「图片 · 认出 N 字」；OCR 错误文案；历史附件标记支持「图片」；「读进记忆」也收图片；HEIC 提前提示 |
| `docs/env-registry.json`、`.env.example` | 登记 `TOMORROW_OCR_ENABLED`（默认 1，需 `DEEPSEEK_API_KEY`；=0 关） |
| `server/tomorrow/archtest/fiveLayers.mjs` | 新模块归层：ocr=L3、uploadParse=L4 |
| `package.json`、`scripts/p5-manifest.json` | 注册新测试，P5 用例 3912 → 3926 |

## 3. 行为与边界

- 图片消息：上传即 OCR，文字随附件进本轮 prompt（最多 2 万字）；对话记录只留 `〔附件：名 · 图片 · 大小〕`，不落全文、不自动进记忆（与既有附件口径一致）。
- 「读进记忆」：图片 OCR 后走原 `memory.file` 作业（写明直写、推断待确认）。
- 大小：沿用 5 MiB 原始文件 / 8 MiB JSON 请求体上限；OCR 官方 100 MiB/1000 页的大文件走不到本入口（要放开需改请求体上限）。
- PDF：只有本地确定 `no_text` 才 OCR；`encrypted`/`parse_failed` 不 OCR。
- 未配置 key：明确 `ocr_unavailable`（503），不静默当「没文字」。
- 空白图：可能被模型补字，本仓按「整页复读」判 `ocr_no_text`；仍按页计费 1 页。
- 不支持：HEIC/HEIF/AVIF（提示转 JPEG/PNG）；PPT/DOC 本轮仍走既有不支持（OCR 能力已在适配层，后续可路由）。

## 4. 测试

- 新增 `server/tomorrow/chat-image-ocr.test.mjs`：14 例（嗅探/清洗/噪声/multipart 顺序/多页/错误映射/超时/PDF 兜底/图片附件/读进记忆/路由状态码/前端接线）。
- 相关既有测试：`chat-files`、`memory-files`、`memory-file-parse` 32 例全过；`env-registry`、`fiveLayers`、`layerReview` 17 例全过；`repo-syntax` + 前端接线 21 例全过。
- 全量 P5：3926 例，pass 3925 / fail 0 / skip 1（允许跳过文件），266.7s，exit 0（基线 3912 → +14）。
- `npm run build`：exit 0（仅有既有 `documents/ooxml` 导出告警，与本线无关）。
- 实测负例：纯白图（复读→no_text）、坏图（200+error→unsupported）、超 5 MiB（路由前 413）、HEIC（本地明确拒绝）。

## 5. ASR / TTS 评估结论（本轮不改）

- 现状：ASR=DashScope `qwen3-asr-flash-realtime`（WS、raw PCM 16k、30s、15s 超时）；TTS=火山 `seed-tts-2.0`（mp3、30+ 音色、可调语速、单次 2000 字、15s 超时）。
- DeepSeek ASR：`POST /v1/tools/asr`，WAV/Ogg Opus，≤8 MiB/≤120s，无流式，0.78 元/小时（限时 0.39）。实测 3.1s 中文 WAV → 815ms，文字逐字正确；直接传 raw PCM → 400。
- DeepSeek TTS：`/v1/tools/tts`，2 个音色（stella/tide），wav/pcm，无语速，10,000 计费字符/次，3 元/万字（限时 1.5）。实测 1.8s 出 3.1s 音频，TTS→ASR 往返文字一致。
- 结论：现有 ASR/TTS 能用且已上线，本轮不切。切 DeepSeek 的收益是单供应商/少一套 key、ASR 时长上限 120s；代价是 ASR 必须加 WAV 头、失去流式与固定中文提示，TTS 只剩 2 音色/无 mp3/无语速。建议后续以适配器开关做 20 条真实录音 A/B，再决定是否切 ASR；TTS 维持火山。

## 6. 风险 / 未覆盖

- 未做真机 iPhone 拍照链路（浏览器 `capture` + HEIC 实际相册行为需真机核）。
- 未测 100 MiB / 1000 页大文件的线上上限（本入口 5 MiB 先挡）。
- OCR 空白图会「幻觉复读」，目前用启发式判噪；极端排版（纯表格、竖排、手写）质量未评估。
- OCR 计费未进 billingLedger（只在记录里留 `billingPages`）；并发 15/429 未做排队重试。
- 未走官方 vision（`deepseek-flash` 支持图片）；OCR 只取文字，图表/版面理解仍缺，后续可评估 vision 或 `rich_layout_recognition`。
- PPT/DOC 已有 OCR 能力但本轮未路由；如果要把「PPT/旧 Word」也吃进来，在 `uploadParse` 加两个分支即可。
