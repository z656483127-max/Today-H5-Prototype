// 文件读进记忆（cc 2026-12-09，对齐 Today「添加与你有关的文件 / 上传你的文件，帮助它更了解你 / 正在分析文件…」）【应用服务 L4】
// 他主动上传一份关于自己的文本（简历、自我介绍、健康记录、喜好清单…）→ 分段交给记忆管家抽取：
//   文件里写明的事（stated，原文锚点对得上）直接记进记忆，来源「文件 · <文件名>」——上传本身就是「帮我记住」；
//   推出来的（inferred）进待确认，和对话里一样。
// 删文件 = 连它记下的事一起删（数据权利联动：只删来源仍是这份文件、且没被他改过的条目）。
// 两种来源：
//   · 纯文本（txt/md/csv/json）：前端读成文字传 {name, text}；
//   · 附件（PDF / Word .docx / 纯文本字节）：前端读成 base64 传 {name, mime, base64}，由 memory/fileParse.js
//     在服务端解析成文本（加密/超大/坏文件明确报错，不静默）。格式/大小记进文件记录，列表可见。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { withFileLock } from '../fileLock.js';
import { persistStateAtomic } from '../../../lib/atomicJson.js';
import { createMemoryStore } from '../memory.js';
import { extractFileChunks, defaultFileRequest } from '../memory/fileReader.js';
import { decodeBase64 } from '../memory/fileParse.js';
import { parseUpload } from './uploadParse.js';
import { addPending, listPending, removePending } from '../extractStore.js';
// 调度内核：读文件是 memory.file 作业（记忆车道，与本人的记忆维护串行），开关 TOMORROW_MEMORY_FILES / 超时 / 审计
import { runJob } from '../kernel/scheduler.js';

export const FILE_SOURCE_PREFIX = '文件 · ';
export const MAX_FILE_CHARS = 100000;
export const MAX_FILES = 50;
const CHUNK_CHARS = 800; // 一段 800 字、每段最多抽 8 条（12-09 真机：整份 100 字只抽 3 条，漏了目标/爱好）
const MAX_CHUNKS = 12; // 一份文件最多读前 12 段（约 1 万字）；更长的只读开头，记录里如实标 truncated
const NAME_RE = /^[^\\/\u0000-\u001f]{1,80}$/u;

export function memoryFilesEnabled(env = process.env) { return env.TOMORROW_MEMORY_FILES !== '0'; }
export function memoryFilesPath(env = process.env) {
  return env.TOMORROW_MEMORY_FILES_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'memory-files.json');
}

const fail = (code, message) => ({ ok: false, code, message });
const validActor = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;

function readState(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (s && s.version === 1 && Array.isArray(s.files)) return { ok: true, state: s };
    return fail('storage_error', '文件记录格式不对');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, state: { version: 1, files: [] } };
    return fail('storage_error', '文件记录读不了');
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

// 按段落切，段内超长再硬切；只取前 MAX_CHUNKS 段
export function chunkText(text, size = CHUNK_CHARS, max = MAX_CHUNKS) {
  const chunks = [];
  let cur = '';
  for (const para of String(text || '').replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const p = para.trim();
    if (!p) continue;
    for (let i = 0; i < p.length; i += size) {
      const piece = p.slice(i, i + size);
      if (cur && cur.length + piece.length + 1 > size) { chunks.push(cur); cur = ''; }
      cur = cur ? cur + '\n' + piece : piece;
    }
  }
  if (cur) chunks.push(cur);
  return { chunks: chunks.slice(0, max), truncated: chunks.length > max };
}

// 读到一半进程没了（重启/崩溃）：记录停在 reading——超过 10 分钟就如实显示中断（只读视图，不写盘）
const READING_STALE_MS = 10 * 60e3;
const statusOf = (f) => (f.status === 'reading' && Date.now() - Date.parse(f.updatedAt) > READING_STALE_MS ? 'failed' : f.status);
const summaryOf = (f) => ({ fileId: f.fileId, name: f.name, chars: f.chars, status: statusOf(f), createdAt: f.createdAt, updatedAt: f.updatedAt,
  remembered: (f.factIds || []).length, pendingAdded: f.pendingAdded || 0, truncated: !!f.truncated,
  ...(f.format ? { format: f.format } : {}), ...(f.mime ? { mime: f.mime } : {}), ...(f.bytes ? { bytes: f.bytes } : {}),
  ...(f.error ? { error: f.error } : statusOf(f) !== f.status ? { error: 'interrupted' } : {}) });

export function listMemoryFiles(actor, { env = process.env } = {}) {
  if (!validActor(actor)) return fail('invalid_input', 'actor required');
  const cur = readState(memoryFilesPath(env));
  if (!cur.ok) return cur;
  return { ok: true, items: cur.state.files.filter((f) => f.actor === actor).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).map(summaryOf) };
}

export function getMemoryFile(actor, fileId, { env = process.env, store = createMemoryStore() } = {}) {
  const cur = readState(memoryFilesPath(env));
  if (!cur.ok) return cur;
  const f = cur.state.files.find((x) => x.actor === actor && x.fileId === fileId);
  if (!f) return fail('not_found', '没有这份文件');
  let facts = [];
  try {
    const live = new Map((store.list({ actor, scope: 'global' }).items || []).map((x) => [x.factId, x]));
    facts = (f.factIds || []).map((id) => live.get(id)).filter(Boolean).map((x) => ({ factId: x.factId, text: x.text }));
  } catch { facts = []; }
  return { ok: true, ...summaryOf(f), text: f.text, facts };
}

// 读一份文件：分段抽取 → 写明的直写记忆、推断进待确认；返回记下了什么
export async function readFileIntoMemory(actor, fileId, { env = process.env, store = createMemoryStore(), request = defaultFileRequest(), signal } = {}) {
  const file = memoryFilesPath(env);
  const cur = readState(file);
  if (!cur.ok) return cur;
  const rec = cur.state.files.find((x) => x.actor === actor && x.fileId === fileId);
  if (!rec) return fail('not_found', '没有这份文件');
  const { chunks, truncated } = chunkText(rec.text);
  const source = FILE_SOURCE_PREFIX + rec.name;
  const factIds = [];
  const gone = () => { const c = readState(file); return c.ok && !c.state.files.some((x) => x.actor === actor && x.fileId === fileId); };
  const got = await extractFileChunks(actor, chunks, { request, signal, gone });
  const pending = got.pending.map((f) => ({ ...f, source: source + '（待确认）' }));
  const modelFailed = got.ok ? null : got.code;
  // 上传就是要记：文件里写明的直写（来源「文件 · 名」）；推断进待确认
  for (const f of got.commit) {
    const saved = store.save(actor, { text: String(f.text).trim(), scope: 'global', certainty: 'stated', source });
    if (saved && saved.ok && saved.fact && !saved.duplicate) factIds.push(saved.fact.factId);
  }
  if (pending.length) { try { addPending(actor, pending, { originText: rec.name }); } catch { /* 待确认写失败不影响已记下的 */ } }
  const status = modelFailed && !factIds.length ? 'failed' : 'done';
  const at = new Date().toISOString();
  mutate(file, (state) => {
    const f = state.files.find((x) => x.actor === actor && x.fileId === fileId);
    if (!f) return { ok: true }; // 读的过程中他删了文件：刚记下的也一并清掉（见下）
    f.status = status; f.updatedAt = at; f.truncated = truncated; f.factIds = [...new Set([...(f.factIds || []), ...factIds])]; f.pendingAdded = pending.length;
    if (modelFailed) f.error = modelFailed; else delete f.error;
    return { ok: true };
  });
  // 读的过程中文件被删了：这次记下的不留
  if (!readState(file).state?.files?.some((x) => x.actor === actor && x.fileId === fileId)) {
    for (const id of factIds) { try { store.removeForce(actor, id); } catch { /* 尽力清 */ } }
    dropFilePending(actor, source);
    return fail('not_found', '文件已删除');
  }
  return { ok: status === 'done', code: modelFailed || undefined, remembered: factIds.length, pendingAdded: pending.length, truncated };
}

const inflight = new Map();

// 上传：先落记录（status=reading），后台读（memory.file 作业），这次直接返回记录
export function addMemoryFile(actor, { name, text, mime, format, bytes } = {}, { env = process.env, store = createMemoryStore(), request } = {}) {
  if (!memoryFilesEnabled(env)) return fail('disabled', '文件读进记忆未开启');
  if (!validActor(actor)) return fail('invalid_input', 'actor required');
  const n = String(name || '').trim();
  const t = String(text || '').trim();
  if (!NAME_RE.test(n)) return fail('invalid_input', '文件名 1–80 字，不能含 / \\');
  if (t.length < 2 || t.length > MAX_FILE_CHARS) return fail('invalid_input', '文件内容 2–' + MAX_FILE_CHARS + ' 字（先转成纯文本）');
  const at = new Date().toISOString();
  const rec = { actor, fileId: 'mf-' + randomUUID(), name: n, chars: t.length, text: t, status: 'reading', createdAt: at, updatedAt: at, factIds: [], pendingAdded: 0,
    ...(mime ? { mime: String(mime).slice(0, 120) } : {}), ...(format ? { format: String(format).slice(0, 16) } : {}), ...(Number.isSafeInteger(bytes) && bytes > 0 ? { bytes } : {}) };
  const w = mutate(memoryFilesPath(env), (state) => {
    if (state.files.filter((f) => f.actor === actor).length >= MAX_FILES) return fail('limit', '最多放 ' + MAX_FILES + ' 份文件，先删几份');
    state.files.push(rec);
    return { ok: true };
  });
  if (!w.ok) return w;
  const opts = { env, store, ...(request ? { request } : {}) };
  const job = runJob('memory.file', { actor, key: rec.fileId, trigger: 'upload', env, timeoutMs: 5 * 60e3 }, (signal) => readFileIntoMemory(actor, rec.fileId, { ...opts, signal }))
    .then((r) => {
      if (r && r.skipped) mutate(memoryFilesPath(env), (state) => { const f = state.files.find((x) => x.fileId === rec.fileId); if (f && f.status === 'reading') { f.status = 'failed'; f.error = 'skipped:' + r.skipped; } return { ok: true }; });
      return r;
    })
    .catch(() => null).finally(() => inflight.delete(rec.fileId));
  inflight.set(rec.fileId, job);
  return { ok: true, file: summaryOf(rec) };
}

// 附件上传：base64（含 mime）在服务端解析成文本（图片走 DeepSeek OCR、PDF 扫描件 OCR 兜底），
// 再走同一条「落记录 → memory.file 作业」。
// 解析失败（加密/超大/坏文件/没有文字/文字超 10 万字）直接返回可显示的错误，不落记录、不静默。
export async function addMemoryFileBinary(actor, { name, mime, base64 } = {}, { env = process.env, store = createMemoryStore(), request, parse = undefined, ocr = undefined } = {}) {
  if (!memoryFilesEnabled(env)) return fail('disabled', '文件读进记忆未开启');
  if (!validActor(actor)) return fail('invalid_input', 'actor required');
  const n = String(name || '').trim();
  if (!NAME_RE.test(n)) return fail('invalid_input', '文件名 1–80 字，不能含 / \\');
  const decoded = decodeBase64(base64);
  if (!decoded.ok) return decoded;
  const parsed = await parseUpload({ buffer: decoded.buffer, mime, name: n, maxChars: MAX_FILE_CHARS }, {
    env, ...(parse ? { parse } : {}), ...(ocr ? { ocr } : {}),
  });
  if (!parsed.ok) return parsed;
  if (parsed.text.trim().length < 2) return fail('no_text', '文件里没有可读文字（可能是扫描件/图片，或字体不支持提取）');
  return addMemoryFile(actor, { name: n, text: parsed.text, mime: parsed.mime, format: parsed.format, bytes: parsed.bytes }, { env, store, ...(request ? { request } : {}) });
}

// 这份文件进的待确认也一起撤（交叉验证抓到：删了文件，它推出来的还挂在待确认里能被点进记忆）
function dropFilePending(actor, source) {
  let n = 0;
  try {
    for (const p of listPending(actor, { limit: 500 })) {
      if (p.source === source + '（待确认）') { try { if (removePending(actor, p.id)?.ok !== false) n++; } catch { /* 尽力撤 */ } }
    }
  } catch { /* 待确认读不了只少撤几条 */ }
  return n;
}

// 删文件：连它记下、且他没改过的条目一起删（他改过的 = 已经是他自己的话了，留着）
export function deleteMemoryFile(actor, fileId, { env = process.env, store = createMemoryStore() } = {}) {
  let removed = null;
  const w = mutate(memoryFilesPath(env), (state) => {
    const i = state.files.findIndex((x) => x.actor === actor && x.fileId === fileId);
    if (i < 0) return fail('not_found', '没有这份文件');
    removed = state.files[i];
    state.files.splice(i, 1);
    return { ok: true };
  });
  if (!w.ok) return w;
  let forgotten = 0;
  const source = FILE_SOURCE_PREFIX + removed.name;
  let live = new Map();
  try { live = new Map((store.list({ actor, scope: 'global' }).items || []).map((x) => [x.factId, x])); } catch { live = new Map(); }
  for (const id of removed.factIds || []) {
    const f = live.get(id);
    if (!f || f.source !== source) continue;
    try { const r = store.removeForce(actor, id); if (r && r.ok) forgotten++; } catch { /* 尽力删 */ }
  }
  const withdrawn = dropFilePending(actor, source);
  return { ok: true, fileId, forgotten, withdrawn };
}

// 测试用：等某份文件读完
export function memoryFileJob(fileId) { return inflight.get(fileId) || null; }
