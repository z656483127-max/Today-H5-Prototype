// 对话附件（cc 2026-12-10，对齐 Today「附件先上传拿 fileRef，再随消息发」+ Muse「附件可预览、可撤回」）【应用服务 L4】
// 他在对话里「+ → 附件 / 拍照」选一份 PDF / Word / 纯文本 / 图片：
//   1) 先上传：服务端解析成文本（PDF/Word/文本走 memory/fileParse.js，图片走 DeepSeek OCR，
//      加密/超大/坏文件/图片没文字明确报错），存一份带期限的副本，回 fileId；
//   2) 再发消息：消息只带 fileId，服务端把这份文件的文字贴给模型（只进发给模型的副本），
//      存下来的用户消息只多一行「〔附件：名 · PDF/图片 · 1.2 MB〕」——历史里看得到发过什么，文件全文不进对话记录、不进自动记忆；
//   3) 同一个对话里接着问：24 小时内在这个对话发过的文件，后面几轮也给模型看（最多 2 份）。
// 要把文件里和他有关的事记下来，走「读进记忆」（memoryFiles.js），是他明确的另一个动作。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { withFileLock } from '../fileLock.js';
import { persistStateAtomic } from '../../../lib/atomicJson.js';
import { parseFileToText, decodeBase64 } from '../memory/fileParse.js';
import { uploadFile, filesEnabled, purposeForFile, fileKind } from '../memory/dsFiles.js';
import { getMemoryFile } from './memoryFiles.js';
import { parseUpload } from './uploadParse.js';
import { recordSuiteUse } from '../runtime/capUsage.js'; // 底座第一期：全家桶记能力用量（Files API / OCR 页数）

export const CHAT_FILE_MAX_CHARS = 60000; // 存下来的文字上限（约 30 页）；更长的如实标 truncated
export const CHAT_FILE_PROMPT_CHARS = 20000; // 这一轮发给模型的一份文件最多带这么多字
export const CHAT_FILE_EARLIER_CHARS = 6000; // 之前几轮发过的文件，每份只带开头这么多字
export const MAX_ATTACH_PER_TURN = 3;
export const MAX_CHAT_FILES = 30;
export const CHAT_FILE_TTL_MS = 7 * 86400e3; // 副本留 7 天（之后对话里只剩那行附件标记）
export const FOLLOWUP_MS = 24 * 3600e3;
// 审计 F10：「同一份又发了一次」只在短时间内成立（隔久了多半是想重新看/上次没看成），超过就按正常附件处理。
export const REPEAT_WINDOW_MS = 30 * 60e3;
const NAME_RE = /^[^\\/\u0000-\u001f]{1,80}$/u;
const ID_RE = /^cf-[0-9a-f-]{36}$/;
const MEMORY_ID_RE = /^mf-[0-9a-f-]{36}$/;
// 2026-12-15：PPT（.pptx）/ Excel（.xlsx）走官方 Files API 时也能读；标记与前端 ATT_MARK_RE 同一口径。
const FORMAT_LABEL = { pdf: 'PDF', docx: 'Word', txt: '文本', image: '图片', pptx: 'PPT', xlsx: 'XLS' };
const UNSUPPORTED_MESSAGE = '这种格式还读不了。现在能读 PDF、Word（.docx）、PPT（.pptx）、Excel（.xlsx，需服务端文档解析可用）、图片和纯文本；PPT/Excel 解析失败时可另存为 PDF 再传。';

const fail = (code, message) => ({ ok: false, code, message });
const validActor = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;

export function chatFilesEnabled(env = process.env) { return env.TOMORROW_CHAT_FILES !== '0'; }
export function chatFilesPath(env = process.env) {
  return env.TOMORROW_CHAT_FILES_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'chat-files.json');
}

function readState(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return s && s.version === 1 && Array.isArray(s.files) ? { ok: true, state: s } : fail('storage_error', '附件记录格式不对');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, state: { version: 1, files: [] } };
    return fail('storage_error', '附件记录读不了');
  }
}
function mutate(file, fn) {
  try {
    return withFileLock(file, () => {
      const cur = readState(file);
      if (!cur.ok) return cur;
      const out = fn(cur.state);
      if (!out || out.ok === false) return out;
      const w = persistStateAtomic(file, cur.state);
      return w.ok ? out : fail('storage_error', w.message || '写入失败');
    });
  } catch (e) { return fail('storage_error', String((e && e.message) || e)); }
}

export function sizeLabel(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1).replace(/\.0$/, '') + ' MB';
  if (n >= 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
  return n + ' B';
}
/** 存进对话记录的那一行（前端把它画成附件小条；给模型看的历史里它就是「发过这份文件」的记号） */
export function fileMarker(f) {
  return '〔附件：' + f.name + ' · ' + (FORMAT_LABEL[f.format] || '文件') + ' · ' + sizeLabel(f.bytes) + '〕';
}
export const FILE_MARKER_RE = /〔附件：([^〔〕\n]{1,80}) · (PDF|Word|文本|图片|PPT|XLS|文件) · ([0-9.]+ (?:MB|KB|B))〕/;

const FORMAT_OF_KIND = { pdf: 'pdf', word: 'docx', ppt: 'pptx', sheet: 'xlsx', text: 'txt', ebook: 'epub', image: 'image' };
const summaryOf = (f) => ({ fileId: f.fileId, name: f.name, format: f.format, mime: f.mime, bytes: f.bytes, chars: f.chars, truncated: !!f.truncated, createdAt: f.createdAt,
  ...(f.pages ? { pages: f.pages } : {}), ...(f.ocr ? { ocr: true } : {}),
  // 官方 Files API：fileRef = DeepSeek file_id（本轮对话以 Chat Completions file part 引用）；本地解析失败但官方成功时 chars=0。
  ...(f.dsFileId ? { fileRef: f.dsFileId, via: 'deepseek' } : {}), ...(f.officialFallback ? { via: 'local', fallback: f.officialFallback } : {}) });

/** 上传：base64（PDF / docx / 纯文本字节）或纯文本 text → 官方文件解析（优先）→ 本地解析（回退/展示）→ 存副本（过期的顺手清掉） */
export async function addChatFile(actor, { name, mime, base64, text } = {}, { env = process.env, nowMs = Date.now(), parse = parseFileToText, upload = uploadFile, ocr = undefined } = {}) {
  if (!chatFilesEnabled(env)) return fail('disabled', '对话附件未开启');
  if (!validActor(actor)) return fail('invalid_input', 'actor required');
  const n = String(name || '').trim();
  if (!NAME_RE.test(n)) return fail('invalid_input', '文件名 1–80 字，不能含 / \\');
  if (base64 !== undefined && text !== undefined) return fail('invalid_input', 'text 和 base64 只能传一个');
  let parsed;
  let official = null;
  let digest = null; // 任务卡 20261217-01：内容指纹（sha256），同一对话里重发同一份文件/图片时判「刚看过、没变化」
  if (base64 !== undefined) {
    const decoded = decodeBase64(base64);
    if (!decoded.ok) return decoded;
    digest = createHash('sha256').update(decoded.buffer).digest('hex');
    const kind = fileKind({ mime, name: n });
    if (filesEnabled(env)) {
      try { official = await upload({ buffer: decoded.buffer, name: n, mime, purpose: purposeForFile({ format: kind, mime, name: n, vision: true }), env }); }
      catch (error) { official = { ok: false, code: 'unavailable', message: String((error && error.message) || error).slice(0, 160) }; }
      if (official && official.ok === false) official = { ok: false, code: official.code || 'unavailable', message: official.message || '官方文件解析不可用' };
    }
    // 合并口径（cc 12-10 方案 A）：官方 Files API 主路（上面）；本地这一路 = 本地解析 + 图片/扫描 PDF 走 OCR（uploadParse），给展示/回退/卡片素材用
    // 2026-12-15：对话图片改为 purpose=user_data 走官方「图像理解」通道（deepseek-flash 直接看图，场景/人物/图表/文字都能分析）；
    // 不再用 text_recognition 只提字（纯照片无字会只剩噪声「1」）。官方收下后本地文字留空，模型按 file_id 直接看图；本地 OCR 仅在官方不可用时兜底。
    if (official && official.ok && kind === 'image') parsed = { ok: true, text: '', format: 'image', mime: mime || null, bytes: decoded.buffer.length };
    else try { parsed = await parseUpload({ buffer: decoded.buffer, mime, name: n, maxChars: 100000 }, { env, parse, ...(ocr ? { ocr } : {}) }); }
    catch { parsed = { ok: false, code: 'parse_failed', message: '文件解析失败（文件可能损坏或格式不标准）' }; }
    if (!parsed.ok) {
      // 官方能读、本地装不上解析器（cc 环境）：只留引用与元信息，正文为空；两路都不行才报错
      if (official && official.ok) {
        parsed = { ok: true, text: '', format: FORMAT_OF_KIND[kind] || kind, mime: mime || null, bytes: decoded.buffer.length };
      } else {
        if (parsed.code === 'unsupported') return { ...parsed, message: UNSUPPORTED_MESSAGE };
        return parsed;
      }
    }
  } else {
    const t = String(text ?? '');
    digest = createHash('sha256').update(t).digest('hex');
    parsed = { ok: true, text: t, format: 'txt', mime: 'text/plain', bytes: Buffer.byteLength(t) };
  }
  const full = String(parsed.text || '').trim();
  const officialOk = !!(official && official.ok);
  if (official) recordSuiteUse({ actor, name: 'ds_files', ok: officialOk, env });
  if (parsed && parsed.ok && parsed.ocr) recordSuiteUse({ actor, name: 'ds_ocr', units: Number(parsed.billingPages || parsed.pages) || 1, ok: true, env });
  if (full.length < 2 && !officialOk) return fail('no_text', '文件里没有可读文字（可能是扫描件/图片，或字体不支持提取）');
  const at = new Date(nowMs).toISOString();
  const rec = { actor, fileId: 'cf-' + randomUUID(), name: n, format: parsed.format || FORMAT_OF_KIND[fileKind({ mime, name: n })] || 'txt', mime: parsed.mime || null,
    bytes: Number(parsed.bytes) || Buffer.byteLength(full), chars: full.length, truncated: full.length > CHAT_FILE_MAX_CHARS, text: full.slice(0, CHAT_FILE_MAX_CHARS), createdAt: at, conversationId: null, usedAt: null,
    ...(officialOk ? { dsFileId: official.fileId, dsPurpose: official.purpose } : {}),
    ...(official && official.ok === false ? { officialFallback: official.code } : {}),
    ...(parsed.pages ? { pages: parsed.pages } : {}), ...(parsed.ocr ? { ocr: true } : {}), ...(parsed.billingPages ? { billingPages: parsed.billingPages } : {}),
    ...(digest ? { digest } : {}) };
  const w = mutate(chatFilesPath(env), (state) => {
    state.files = state.files.filter((f) => nowMs - Date.parse(f.createdAt) < CHAT_FILE_TTL_MS);
    const mine = state.files.filter((f) => f.actor === actor);
    if (mine.length >= MAX_CHAT_FILES) { // 满了挤掉他自己最早的一份（副本只是对话里用，不是档案）
      const oldest = mine.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0];
      state.files = state.files.filter((f) => f !== oldest);
    }
    state.files.push(rec);
    return { ok: true };
  });
  if (!w.ok) return w;
  return { ok: true, file: summaryOf(rec) };
}

/**
 * 发消息时：校验这几个 fileId 是他本人的、没过期；标上用在哪个对话。
 * 支持两种 id：cf-（对话附件副本）与 mf-（「文件读进记忆」里已上传的文件）——
 * 后者上传时若已拿到官方 file_id，这里就能在后续对话里直接引用（不重新上传、不再解析）。
 * 返回 { ok, files:[完整记录], markers:'〔附件：…〕\n…' }；任何一个对不上就整轮拒（不静默丢附件）。
 */
export function attachToTurn(actor, ids, conversationId, { env = process.env, nowMs = Date.now() } = {}) {
  if (ids === undefined || ids === null) return { ok: true, files: [], markers: '' };
  if (!Array.isArray(ids) || ids.length > MAX_ATTACH_PER_TURN || ids.some((x) => typeof x !== 'string' || (!ID_RE.test(x) && !MEMORY_ID_RE.test(x)))) {
    return fail('invalid_input', '附件一次最多 ' + MAX_ATTACH_PER_TURN + ' 份');
  }
  const uniq = [...new Set(ids)];
  if (!uniq.length) return { ok: true, files: [], markers: '' };
  const conv = typeof conversationId === 'string' && conversationId ? conversationId : 'main';
  const at = new Date(nowMs).toISOString();
  const byId = new Map();
  const chatIds = [];
  // 「读进记忆」的文件：按 mf- id 取记录（含官方 file_id）；别人的/不存在的整轮拒
  for (const id of uniq) {
    if (!MEMORY_ID_RE.test(id)) { chatIds.push(id); continue; }
    let info = null;
    try { info = getMemoryFile(actor, id, { env }); } catch { info = null; }
    if (!info || !info.ok) return fail('not_found', '附件找不到了（可能已删除），重新选一次');
    byId.set(id, {
      fileId: id, name: info.name, format: info.format || null, mime: info.mime || null,
      bytes: info.bytes || 0, chars: info.chars || 0, truncated: false,
      text: typeof info.text === 'string' ? info.text : '', createdAt: info.createdAt,
      ...(info.fileRef ? { dsFileId: info.fileRef } : {}), fromMemory: true,
    });
  }
  if (chatIds.length) {
    const files = [];
    const w = mutate(chatFilesPath(env), (state) => {
      for (const id of chatIds) {
        const f = state.files.find((x) => x.actor === actor && x.fileId === id && nowMs - Date.parse(x.createdAt) < CHAT_FILE_TTL_MS);
        if (!f) return fail('not_found', '附件找不到了（可能过期），重新选一次');
        files.push(f);
      }
      for (const f of files) { f.conversationId = conv; f.usedAt = at; }
      return { ok: true };
    });
    if (!w.ok) return w;
    for (const f of files) byId.set(f.fileId, { ...f });
  }
  const ordered = uniq.map((id) => byId.get(id));
  return { ok: true, files: ordered, markers: ordered.map(fileMarker).join('\n') };
}

/** 这一轮给模型看的附件：本轮带的 + 24 小时内这个对话发过的（最多 2 份、只带开头）。
 *  官方 Files API 能引用的文件单独列在 currentDocs（file_id），正文不再重复贴给模型；
 *  本地回退/演示模式（mock）时用 currentDocsText 兜底。没有官方引用时返回形状与旧版逐字一致。 */
export function chatFilesContext(actor, conversationId, current = [], { env = process.env, nowMs = Date.now() } = {}) {
  const conv = typeof conversationId === 'string' && conversationId ? conversationId : 'main';
  const ids = new Set(current.map((f) => f.fileId));
  let earlier = [];
  const cur = readState(chatFilesPath(env));
  if (cur.ok) {
    earlier = cur.state.files
      .filter((f) => f.actor === actor && f.conversationId === conv && !ids.has(f.fileId) && f.usedAt && nowMs - Date.parse(f.usedAt) < FOLLOWUP_MS && nowMs - Date.parse(f.createdAt) < CHAT_FILE_TTL_MS)
      .sort((a, b) => Date.parse(b.usedAt) - Date.parse(a.usedAt)).slice(0, 2);
  }
  const block = (f, max) => {
    const cut = f.text.length > max || f.truncated;
    const label = f.format === 'image' ? '图片 OCR' : (f.format === 'pdf' && f.ocr ? 'PDF OCR' : (FORMAT_LABEL[f.format] || '文件'));
    return '【附件「' + f.name + '」（' + label + '，' + f.chars + ' 字' + (cut ? '，下面只是开头 ' + Math.min(max, f.text.length) + ' 字' : '') + '）】\n' + f.text.slice(0, max) + '\n【附件「' + f.name + '」到此为止】';
  };
  // P0（2026-12-17）：只有本轮带的附件进 currentDocs（会变成发给模型的 file part）。
  // 之前（12-15）把 24h 内发过的图片也带进来，供应商侧旧 file_id 过期/删除后整轮被 400 拒（生产「file_ids do not exist」）；
  // 之前发过的图片改成只在 earlierText 里留名字和说明，要再看画面请他重新发。
  const docs = current
    .filter((f) => f.dsFileId).map((f) => ({ fileId: f.dsFileId, name: f.name, ...(f.format === 'image' ? { format: 'image' } : {}) }));
  const earlierImages = earlier.filter((f) => f.format === 'image' && !(typeof f.text === 'string' && f.text));
  const imageLine = (f) => '【图片「' + f.name + '」：之前发过的图片，这一轮看不到画面；要再看就请他重新发一次，别凭印象编细节】';
  const localCurrent = current.filter((f) => !f.dsFileId && typeof f.text === 'string' && f.text);
  const docsText = docs.length ? current.filter((f) => f.dsFileId && typeof f.text === 'string' && f.text).map((f) => block(f, CHAT_FILE_PROMPT_CHARS)).join('\n\n') : '';
  // 任务卡 20261217-01：本轮附件与本对话 24h 内发过的完全一样（内容指纹相同；旧记录无指纹时按 名字+字节数+格式 精确相同）→ 标 repeated，
  // 由 ResponsePlan 决定「简短说刚看过、不复述」。只有全部附件都重复才标；形状加性（不重复时不出现该键）。
  // 有指纹就只认指纹；只有两边都没有指纹（旧记录）才退回 名字+字节数+格式；一边有一边没有 → 不判重复（宁可再看一遍）。
  const sameFile = (a, b) => (a.digest && b.digest ? a.digest === b.digest
    : (!a.digest && !b.digest && a.name === b.name && Number(a.bytes) === Number(b.bytes) && a.format === b.format));
  let sentBefore = [];
  if (current.length && cur.ok) {
    sentBefore = cur.state.files.filter((f) => f.actor === actor && f.conversationId === conv && !ids.has(f.fileId) && f.usedAt && nowMs - Date.parse(f.usedAt) < REPEAT_WINDOW_MS);
  }
  const repeated = current.length > 0 && current.every((f) => sentBefore.some((g) => sameFile(f, g)));
  return {
    ...(repeated ? { repeated: true } : {}),
    // 审计 F2：分清「本轮带的」和「之前发过的」——材料分析要求、ResponsePlan 的附件判断只看本轮（加性键，0 时不出现）。
    ...(current.length ? { currentCount: current.length } : {}),
    currentText: localCurrent.map((f) => block(f, CHAT_FILE_PROMPT_CHARS)).join('\n\n'),
    earlierText: earlier.length ? '【本对话里他之前发过的文件（接着问时以这里的文字为准；只给了开头的，后面的内容你看不到，要照实说）】\n' + [...earlier.filter((f) => typeof f.text === 'string' && f.text).map((f) => block(f, CHAT_FILE_EARLIER_CHARS)), ...earlierImages.map(imageLine)].join('\n\n') : '',
    ...(docs.length ? { currentDocs: docs, currentDocsText: docsText } : {}),
  };
}

/** 导出（数据权利）：他在对话里发过、还没过期的附件副本（含解析出的文字）；读不了如实失败 */
export function listChatFilesForExport(actor, { env = process.env, nowMs = Date.now() } = {}) {
  const cur = readState(chatFilesPath(env));
  if (!cur.ok) return cur;
  return { ok: true, items: cur.state.files.filter((f) => f.actor === actor && nowMs - Date.parse(f.createdAt) < CHAT_FILE_TTL_MS)
    .map((f) => ({ ...summaryOf(f), conversationId: f.conversationId, usedAt: f.usedAt, text: f.text })) };
}

/** 卡片素材用：他在某个对话里发过的这份文件（按名字找最近一份，没过期的）；找不到 = null */
export function findChatFileText(actor, conversationId, name, { env = process.env, nowMs = Date.now() } = {}) {
  const cur = readState(chatFilesPath(env));
  if (!cur.ok) return null;
  const hit = cur.state.files.filter((f) => f.actor === actor && f.name === name && (!conversationId || f.conversationId === conversationId) && nowMs - Date.parse(f.createdAt) < CHAT_FILE_TTL_MS)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
  return hit ? hit.text : null;
}

/**
 * 撤回附件（输入框上点 ×）：还没随消息发出去的副本立即删掉（文字全文不留到 7 天过期）。
 * 已经发出去的（usedAt 有值）不删：对话记录里那行「〔附件：…〕」和接着问还要用它；要删走注销/过期。
 */
export function removeChatFile(actor, fileId, { env = process.env } = {}) {
  if (!validActor(actor) || typeof fileId !== 'string' || !ID_RE.test(fileId)) return fail('invalid_input', '附件编号不合法');
  return mutate(chatFilesPath(env), (state) => {
    const f = state.files.find((x) => x.actor === actor && x.fileId === fileId);
    if (!f) return { ok: true, removed: false };
    if (f.usedAt) return fail('in_use', '这份附件已经发出去了，跟着对话保留');
    state.files = state.files.filter((x) => x !== f);
    return { ok: true, removed: true };
  });
}
