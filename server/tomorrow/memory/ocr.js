// 图片/扫描件文字识别：DeepSeek 官方 OCR（2026-12-10，DS 全家桶接入）。
//
// 事实口径（api-docs.deepseek.com/zh-cn/guides/ocr/，2026-12 实测 200）：
//   POST {DEEPSEEK_BASE_URL}/v1/tools/ocr，multipart：purpose + file（purpose 必须在 file 前）。
//   purpose=text_recognition：纯文字；rich_layout_recognition：图文混排（图也交给模型）。
//   返回 {id,page_count,pages:[{index,text,finish_reason}],usage}；文本是模型原始输出，
//   逐页识别时可能带 <｜ref｜>…<｜/ref｜><｜box｜>[[x1,y1,x2,y2]]<｜/box｜> 标记。
//   限制：100 MiB / 1000 页 / 上传 120s / 总 180s / 同账号并发 15（429）。
//   计费：1.5 元 / 1000 页，按成功页数（page_count）；失败或超时不计费。
//   200 响应也可能是 {"error":{...}}（识别开始后失败），必须查 body.error。
//
// 本模块只做「字节 → 文字」的适配：不发文件到 Files API、不落盘、不碰对话/记忆。
// 纯 node 内置（fetch/FormData/Blob/AbortSignal），无第三方依赖；归 L3 适配层。
export const OCR_ENDPOINT_PATH = '/v1/tools/ocr';
export const OCR_MAX_BYTES = 100 * 1024 * 1024;
export const OCR_MAX_PAGES = 1000;
export const OCR_PRICE_CNY_PER_K_PAGE = 1.5;
export const OCR_DEFAULT_TIMEOUT_MS = 180000;
export const OCR_PURPOSES = new Set(['text_recognition', 'rich_layout_recognition']);

const fail = (code, message, extra) => ({ ok: false, code, message, ...(extra || {}) });

// 只认官方 OCR 支持的图片格式；格式按内容判断，不信 mime/扩展名。
const IMAGE_MAGIC = [
  { format: 'png', mime: 'image/png', test: (b) => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { format: 'jpeg', mime: 'image/jpeg', test: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { format: 'gif', mime: 'image/gif', test: (b) => b.length >= 6 && (b.subarray(0, 6).toString('latin1') === 'GIF87a' || b.subarray(0, 6).toString('latin1') === 'GIF89a') },
  { format: 'webp', mime: 'image/webp', test: (b) => b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  { format: 'bmp', mime: 'image/bmp', test: (b) => b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d && b.readUInt32LE(6) === 0 },
  { format: 'tiff', mime: 'image/tiff', test: (b) => b.length >= 8 && ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 && b[3] === 0x2a)) },
];

/** 图片格式（PNG/JPEG/GIF/WebP/BMP/TIFF）；不是这些返回 null。 */
export function sniffImage(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  for (const item of IMAGE_MAGIC) if (item.test(bytes)) return { format: item.format, mime: item.mime };
  return null;
}

// HEIC/HEIF/AVIF：iPhone 常见，官方 OCR/vision 都不收 —— 明确告知，不落进「认不出格式」。
export function sniffUnsupportedImage(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (bytes.length < 12 || bytes.subarray(4, 8).toString('latin1') !== 'ftyp') return null;
  const brand = bytes.subarray(8, 12).toString('latin1');
  if (['heic', 'heix', 'hevc', 'hevx', 'heif', 'mif1', 'msf1', 'avif', 'avis'].includes(brand)) return brand;
  return null;
}

export function ocrBaseUrl(env = process.env) {
  return String(env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
}

export function ocrEnabled(env = process.env) {
  return env.TOMORROW_OCR_ENABLED !== '0' && typeof env.DEEPSEEK_API_KEY === 'string' && env.DEEPSEEK_API_KEY.trim().length > 0;
}

// 模型原始输出 → 可读文字：去掉 ref/box 定位标记，压空白；坐标标记整段删（不是内容）。
export function cleanOcrText(raw) {
  let text = String(raw ?? '').replace(/\r\n?/g, '\n');
  text = text.replace(/<｜box｜>\s*\[\[[^\]]*\]\]\s*<｜\/box｜>/g, ' ');
  text = text.replace(/<｜\/?ref｜>/g, '');
  text = text.replace(/<｜[^｜\n]*｜>/g, '');
  text = text.split('\n').map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim()).join('\n');
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

// 空白图会被模型「补」出重复字（实测纯白 PNG 返回 200 个「丼」）。
// 只压明显是复读的整页：短文本不动；长文本去空白后不同字符 ≤2，或 ≥8 行里 80% 是同一行且字符 ≤4。
export function isNoiseText(text) {
  const raw = String(text || '').trim();
  const compact = raw.replace(/\s+/g, '');
  if (compact.length < 24) return false;
  const unique = new Set(compact).size;
  if (unique <= 2) return true;
  const lines = raw.split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length >= 8) {
    const counts = new Map();
    for (const line of lines) counts.set(line, (counts.get(line) || 0) + 1);
    const top = Math.max(...counts.values());
    if (top >= 8 && top / lines.length >= 0.8 && unique <= 4) return true;
  }
  return false;
}

const FAILURE_TEXT = {
  ocr_unavailable: '图片识文字还没配置（需要 DEEPSEEK_API_KEY）；先发文字，或让管理员补上密钥。',
  ocr_disabled: '图片识文字已关闭（TOMORROW_OCR_ENABLED=0）。',
  ocr_encrypted: '这份文件有密码，OCR 读不了；去掉密码再传。',
  ocr_too_large: '文件超过 OCR 上限（100 MB / 1000 页），请压缩或拆分后再传。',
  ocr_timeout: 'OCR 识别超时了，换小一点的文件或稍后再试。',
  ocr_busy: 'OCR 服务忙（同时识别数已满），稍后再试。',
  ocr_balance: 'OCR 账户余额不足，暂时识别不了。',
  ocr_unsupported: '这个文件 OCR 认不出格式：支持 PDF、Word、PPT 和 PNG/JPEG/WebP/GIF/BMP/TIFF 图片。',
  ocr_cancelled: '识别已取消。',
  ocr_no_text: '这张图里没认出文字（可能是纯图片或空白图）；如果图里有字，换张清晰一点的再试。',
  ocr_failed: 'OCR 识别失败，稍后再试。',
};

function messageOf(code, override) {
  return override || FAILURE_TEXT[code] || FAILURE_TEXT.ocr_failed;
}

function codeFromError(message) {
  const m = String(message || '').toLowerCase();
  if (m.includes('password-protected')) return 'ocr_encrypted';
  if (m.includes('more than 1000 pages') || m.includes('file is too large')) return 'ocr_too_large';
  if (m.includes('did not finish') || m.includes('timed out') || m.includes('timeout')) return 'ocr_timeout';
  if (m.includes('could not be parsed') || m.includes('format is not supported') || m.includes('could not be decoded')) return 'ocr_unsupported';
  if (m.includes('temporarily unavailable') || m.includes('internal server error')) return 'ocr_busy';
  return 'ocr_failed';
}

function codeFromStatus(status) {
  if (status === 402) return 'ocr_balance';
  if (status === 408 || status === 504) return 'ocr_timeout';
  if (status === 413) return 'ocr_too_large';
  if (status === 429) return 'ocr_busy';
  if (status === 503) return 'ocr_busy';
  if (status === 400) return 'ocr_unsupported';
  if (status === 500) return 'ocr_failed';
  return 'ocr_failed';
}

function parseJsonBody(raw) {
  const text = String(raw || '').replace(/^\uFEFF/, '').trim();
  if (!text) return null;
  try {
    const body = JSON.parse(text);
    return body && typeof body === 'object' ? body : null;
  } catch {
    return null;
  }
}

function pageOf(page, index) {
  const text = cleanOcrText(page && page.text);
  return {
    index: Number.isInteger(page && page.index) ? page.index : index,
    text,
    finishReason: page && page.finish_reason === 'length' ? 'length' : 'stop',
  };
}

/**
 * 识别一个文件（图片 / PDF / Word / PPT），返回按页文字。
 * @returns {{ok:true,id:string,purpose:string,pageCount:number,pages:Array,text:string,usage:object|null,
 *            truncatedPages:number[],emptyPages:number[],billing:{pages:number,cnyPerKPage:number,estimatedCny:number}} |
 *           {ok:false,code:string,message:string,status?:number,pageCount?:number,usage?:object}}
 */
export async function ocrFile({
  buffer, name, mime, purpose = 'text_recognition', env = process.env,
  fetchImpl = globalThis.fetch, timeoutMs = OCR_DEFAULT_TIMEOUT_MS, signal,
} = {}) {
  if (!ocrEnabled(env)) {
    const code = env.TOMORROW_OCR_ENABLED === '0' ? 'ocr_disabled' : 'ocr_unavailable';
    return fail(code, messageOf(code));
  }
  if (!OCR_PURPOSES.has(purpose)) return fail('ocr_unsupported', 'OCR purpose 只能是 text_recognition 或 rich_layout_recognition', { status: 400 });
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (!bytes.length) return fail('ocr_no_text', '文件是空的，没有可识别的文字', { status: 400 });
  if (bytes.length > OCR_MAX_BYTES) return fail('ocr_too_large', messageOf('ocr_too_large'), { status: 413 });

  const filename = String(name || 'upload').replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 180) || 'upload';
  const form = new FormData();
  // 顺序即线上 multipart 顺序：purpose 必须先于 file（官方文档明确要求）。
  form.append('purpose', purpose);
  form.append('file', new Blob([bytes], { type: mime || 'application/octet-stream' }), filename);

  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response;
  try {
    response = await fetchImpl(ocrBaseUrl(env) + OCR_ENDPOINT_PATH, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + String(env.DEEPSEEK_API_KEY).trim() },
      body: form,
      signal: combined,
    });
  } catch {
    if (timeout.aborted) return fail('ocr_timeout', messageOf('ocr_timeout'), { status: 504 });
    if (signal && signal.aborted) return fail('ocr_cancelled', messageOf('ocr_cancelled'), { status: 408 });
    return fail('ocr_failed', '连不上 OCR 服务，检查网络后再试', { status: 502 });
  }

  let raw;
  try {
    raw = await response.text();
  } catch {
    if (timeout.aborted) return fail('ocr_timeout', messageOf('ocr_timeout'), { status: 504 });
    return fail('ocr_failed', messageOf('ocr_failed'), { status: 502 });
  }
  if (raw.length > 32 * 1024 * 1024) return fail('ocr_failed', 'OCR 返回内容过大', { status: 502 });

  const body = parseJsonBody(raw);
  const status = typeof response.status === 'number' ? response.status : 0;
  if (body && body.error && typeof body.error === 'object') {
    const code = codeFromError(body.error.message);
    return fail(code, messageOf(code), { status: status || 400 });
  }
  if (!response.ok) {
    const code = codeFromStatus(status);
    return fail(code, messageOf(code), { status });
  }
  if (!body || !Array.isArray(body.pages)) {
    return fail('ocr_failed', 'OCR 返回格式不认识（缺少 pages）', { status: 502 });
  }

  const pages = body.pages.map(pageOf);
  const pageCount = Number.isInteger(body.page_count) && body.page_count >= 0 ? body.page_count : pages.length;
  if (pageCount > OCR_MAX_PAGES) return fail('ocr_too_large', messageOf('ocr_too_large'), { status: 413 });

  const kept = [];
  const emptyPages = [];
  const truncatedPages = [];
  for (const page of pages) {
    if (!page.text || isNoiseText(page.text)) {
      emptyPages.push(page.index); // 空白/复读页按「没字」处理，不喂给模型
      continue;
    }
    if (page.finishReason === 'length') truncatedPages.push(page.index);
    kept.push(page);
  }
  if (!kept.length) {
    return fail('ocr_no_text', messageOf('ocr_no_text'), { pageCount, usage: body.usage || null });
  }

  const labelled = kept.length > 1 || pageCount > 1;
  const text = kept.map((page) => {
    const head = labelled ? '第 ' + (page.index + 1) + ' 页\n' : '';
    const tail = page.finishReason === 'length' ? '\n（本页识别达到输出上限，文字可能不完整）' : '';
    return head + page.text + tail;
  }).join('\n\n');

  return {
    ok: true,
    id: typeof body.id === 'string' ? body.id : '',
    purpose: typeof body.purpose === 'string' ? body.purpose : purpose,
    pageCount,
    pages: kept,
    text,
    usage: body.usage && typeof body.usage === 'object' ? body.usage : null,
    truncatedPages,
    emptyPages,
    billing: { pages: pageCount, cnyPerKPage: OCR_PRICE_CNY_PER_K_PAGE, estimatedCny: +(pageCount * OCR_PRICE_CNY_PER_K_PAGE / 1000).toFixed(4) },
  };
}
