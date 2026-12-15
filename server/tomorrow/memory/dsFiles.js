// DeepSeek 官方文件解析（Files API）客户端【L3 适配层，2026-12-10】
// 官方口径（api-docs.deepseek.com/zh-cn/guides/）：
//   ① POST /files（multipart，purpose 在前、file 在后）→ file_id；
//      purpose：text_recognition（纯文字 PDF/Word/PPT）/ rich_layout_recognition（带图、版式）/
//               user_data（纯文本、表格、电子书）；
//   ② 对话里引用文件（Chat Completions）：content part {"type":"file","file_id":"..."}，
//      由服务端解析文件内容——本地不必再装 mammoth/pdfjs。
//      ⚠ 只有 deepseek-flash 支持文件引用（官方文档）；主对话是 deepseek-chat 时由 lib/llm.js
//        按 content 里的 file part 自动切到 deepseek-flash（见 FILES_MODEL）。
// 本模块只做「字节 → file_id」和「file_id → content part」两件事：不外呼聊天、不碰记忆存储、不决定业务。
// 诚实失败：未配置 / 超限 / 鉴权 / 限流 / 网络 / 超时 / 回执缺 file_id 都回显式 code + 中文原因，绝不抛给调用方。
// 上限（官方）：单文件 100 MiB、1000 页；本仓 /memory/files 与对话附件入口目前仍按 5 MiB 收（JSON body 8 MiB），
// 官方上限留作本层的上限判断——入口放宽时不用改这里。
export const DS_FILES_DEFAULT_BASE_URL = 'https://api.deepseek.com';
export const DS_FILES_UPLOAD_PATH = '/files';
export const DS_FILES_MAX_BYTES = 100 * 1024 * 1024;
export const DS_FILES_MAX_PAGES = 1000;
export const DS_FILES_DEFAULT_TIMEOUT_MS = 30 * 1000;

export const DS_PURPOSES = Object.freeze({
  TEXT_RECOGNITION: 'text_recognition',
  RICH_LAYOUT_RECOGNITION: 'rich_layout_recognition',
  USER_DATA: 'user_data',
});
const PURPOSES = new Set(Object.values(DS_PURPOSES));

const fail = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });

export function normalizeMime(value) {
  return String(value || '').split(';')[0].trim().toLowerCase();
}

// 官方按「内容类型」选 purpose；这里只从 mime / 文件名判断，不依赖本地解析器（cc 环境装不上包也要能选对）。
const MIME_KIND = [
  [/^application\/pdf$/, 'pdf'],
  [/^application\/(?:vnd\.openxmlformats-officedocument\.wordprocessingml\.document|docx|x-docx|msword|vnd\.ms-word)$/, 'word'],
  [/^application\/(?:vnd\.openxmlformats-officedocument\.presentationml\.presentation|vnd\.ms-powerpoint|pptx)$/, 'ppt'],
  [/^application\/(?:vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|vnd\.ms-excel|xlsx)$/, 'sheet'],
  [/^text\/csv$/, 'sheet'],
  [/^text\/(?:plain|markdown|x-markdown)$/, 'text'],
  [/^application\/(?:json|x-ndjson)$/, 'text'],
  [/^application\/epub\+zip$/, 'ebook'],
  [/^image\/(?:png|jpe?g|webp|gif|bmp|tiff?)$/, 'image'],
];
const EXT_KIND = [
  [/\.pdf$/i, 'pdf'],
  [/\.docx?$/i, 'word'],
  [/\.pptx?$/i, 'ppt'],
  [/\.(?:xlsx?|csv)$/i, 'sheet'],
  [/\.(?:txt|md|markdown|json|jsonl)$/i, 'text'],
  [/\.epub$/i, 'ebook'],
  [/\.(?:png|jpe?g|webp|gif|bmp|tiff?)$/i, 'image'],
];

/** 文件种类：pdf / word / ppt / sheet / text / ebook / image / unknown（只按名字和 mime 猜，不读字节）。 */
export function fileKind({ format, mime, name } = {}) {
  const f = String(format || '').toLowerCase();
  if (['pdf', 'docx', 'txt', 'xlsx', 'pptx'].includes(f)) {
    return f === 'docx' ? 'word' : f === 'xlsx' ? 'sheet' : f === 'pptx' ? 'ppt' : f;
  }
  const m = normalizeMime(mime);
  for (const [re, kind] of MIME_KIND) if (re.test(m)) return kind;
  const n = String(name || '');
  for (const [re, kind] of EXT_KIND) if (re.test(n)) return kind;
  return 'unknown';
}

/**
 * 按文件类型选 purpose（对齐官方口径）：
 *   纯文本 / 表格 / 电子书 → user_data；PDF / Word / PPT → text_recognition；
 *   图片：默认 text_recognition（OCR 提字，供「读进记忆」等文本流）；vision=true（对话附件）→ user_data（官方图像理解通道，
 *   deepseek-flash 直接看图：场景/人物/图表/版面/文字都能分析；text_recognition 只提字，纯照片会只剩噪声）。
 *   需要保留版面/图（rich=true）→ rich_layout_recognition。
 * 未知类型按 text_recognition 交官方判断（官方不支持的格式会在上传时明确拒绝，由调用方回退本地）。
 */
export function purposeForFile({ format, mime, name, rich = false, vision = false } = {}) {
  if (rich) return DS_PURPOSES.RICH_LAYOUT_RECOGNITION;
  const kind = fileKind({ format, mime, name });
  if (kind === 'image' && vision) return DS_PURPOSES.USER_DATA;
  if (kind === 'text' || kind === 'sheet' || kind === 'ebook') return DS_PURPOSES.USER_DATA;
  return DS_PURPOSES.TEXT_RECOGNITION;
}

export function filesConfigured(env = process.env) {
  return String(env.DEEPSEEK_API_KEY || '').startsWith('sk-');
}

/** 总开关：有 sk- 密钥且 TOMORROW_DS_FILES !== '0' 才走官方；默认有密钥即启用（无密钥自动本地）。 */
export function filesEnabled(env = process.env) {
  return env.TOMORROW_DS_FILES !== '0' && filesConfigured(env);
}

export function filesConfig(env = process.env) {
  const baseUrl = String(env.DEEPSEEK_FILES_BASE_URL || env.DEEPSEEK_BASE_URL || DS_FILES_DEFAULT_BASE_URL).replace(/\/+$/, '');
  const rawTimeout = Number.parseInt(String(env.DEEPSEEK_FILES_TIMEOUT_MS ?? ''), 10);
  const timeoutMs = Number.isInteger(rawTimeout) && rawTimeout >= 1000 ? rawTimeout : DS_FILES_DEFAULT_TIMEOUT_MS;
  return { baseUrl, apiKey: String(env.DEEPSEEK_API_KEY || ''), timeoutMs };
}

/** 对话引用：官方 Chat Completions 的 file content part（与 content 数组一起发）。
 *  官方三种协议形状不同：这里走 /chat/completions，必须用扁平 file 块；
 *  {"type":"document","source":{...}} 是 Anthropic Messages 协议的形状，发给 Chat Completions 会 422
 *  （unknown variant 'document', expected text/image_url/file）。 */
export function documentPart(fileId) {
  const id = String(fileId || '').trim();
  if (!id) return null;
  return { type: 'file', file_id: id };
}

/** 文本 + 若干文件引用 → content 数组；没有有效引用时原样返回文本（旧请求形状不变）。 */
export function userContentWithDocuments(text, fileIds) {
  const parts = (Array.isArray(fileIds) ? fileIds : []).map(documentPart).filter(Boolean);
  if (!parts.length) return text;
  const head = String(text ?? '').trim();
  return [...(head ? [{ type: 'text', text: head }] : []), ...parts];
}

// multipart：官方要求 purpose 字段在前、file 在后。FormData 按 append 顺序编码，这里固定顺序。
export function buildUploadForm({ buffer, name, mime, purpose } = {}, { FormDataCtor = FormData, BlobCtor = Blob } = {}) {
  const form = new FormDataCtor();
  form.append('purpose', String(purpose || ''));
  const filename = String(name || 'file').slice(0, 200);
  const type = normalizeMime(mime) || 'application/octet-stream';
  form.append('file', new BlobCtor([buffer], { type }), filename);
  return form;
}

const STATUS_CODE = {
  400: 'invalid_input',
  401: 'auth_error',
  403: 'auth_error',
  404: 'unavailable',
  413: 'too_large',
  415: 'unsupported',
  422: 'parse_failed',
  429: 'rate_limited',
};

// 官方错误体可能是 {error:{message}} / {message} / 纯文本；只取一句可读原因，不透传整段响应。
function errorMessageOf(data, text) {
  const raw = (data && ((data.error && (data.error.message || data.error)) || data.message)) || String(text || '');
  return String(raw).replace(/\s+/g, ' ').trim().slice(0, 200) || '官方文件接口返回错误';
}

function codeOfStatus(status, message) {
  if (status === 400) {
    if (/encrypt|password|密码/i.test(message)) return 'encrypted';
    if (/unsupported|not support|format|类型|格式/i.test(message)) return 'unsupported';
    return 'invalid_input';
  }
  return STATUS_CODE[status] || (status >= 500 ? 'unavailable' : 'invalid_input');
}

/**
 * 上传一份文件：POST {base}/files（multipart：purpose 在前、file 在后）→ file_id。
 * 返回 {ok:true, fileId, purpose, bytes, filename, baseUrl} 或 {ok:false, code, message, status?}。
 * 绝不抛：网络/超时/坏回执都转成显式 code（调用方据此决定回退本地还是报错）。
 */
export async function uploadFile({ buffer, name, mime, purpose, env = process.env, fetchImpl = fetch, timeoutMs } = {}) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (!bytes.length) return fail('empty', '文件是空的');
  if (bytes.length > DS_FILES_MAX_BYTES) {
    return fail('too_large', '文件太大（' + (bytes.length / 1024 / 1024).toFixed(1) + ' MB，官方上限 100 MB），请压缩或拆分后再传');
  }
  const use = String(purpose || '');
  if (!PURPOSES.has(use)) return fail('invalid_input', 'purpose 不合法（text_recognition / rich_layout_recognition / user_data）');
  const cfg = filesConfig(env);
  if (!cfg.apiKey.startsWith('sk-')) return fail('disabled', '未配置 DeepSeek 密钥，官方文件解析不可用');

  const ms = Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : cfg.timeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => { try { controller.abort(); } catch { /* 已结束 */ } }, ms);
  try {
    const form = buildUploadForm({ buffer: bytes, name, mime, purpose: use });
    const res = await fetchImpl(cfg.baseUrl + DS_FILES_UPLOAD_PATH, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + cfg.apiKey },
      body: form,
      signal: controller.signal,
    });
    const text = await res.text().catch(() => '');
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) {
      const message = errorMessageOf(data, text);
      return fail(codeOfStatus(res.status, message), '官方文件解析失败（' + res.status + '）：' + message, { status: res.status });
    }
    const fileId = data && (data.id || data.file_id || (data.data && (data.data.id || data.data.file_id)));
    if (!fileId) return fail('bad_response', '官方文件接口没有返回 file_id', { status: res.status });
    return {
      ok: true,
      fileId: String(fileId),
      purpose: String((data && data.purpose) || use),
      bytes: Number.isSafeInteger(data && data.bytes) ? data.bytes : bytes.length,
      filename: String((data && data.filename) || name || '').slice(0, 200),
      baseUrl: cfg.baseUrl,
    };
  } catch (error) {
    if (error && (error.name === 'AbortError' || error.code === 'ABORT_ERR')) {
      return fail('timeout', '官方文件解析超时（' + Math.round(ms / 1000) + ' 秒），请稍后再试或先用更小的文件');
    }
    return fail('unavailable', '官方文件解析暂时不可用：' + String((error && error.message) || error).slice(0, 160));
  } finally {
    clearTimeout(timer);
  }
}
