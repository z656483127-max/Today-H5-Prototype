// 记忆候选「不对」负反馈指纹（呈现→反馈审计 PF-03，2026-12-08）：
// 此前用户拒绝候选只从待确认队列移出，同一句话再抽取会原样重现（新 id），"不对"等于无效。
// 这里按 owner 记「文本指纹」（NFKC 归一：去空白/标点/开头"用户|我"、小写后 SHA-256），
// 抽取入队前过滤；指纹只用归一文本，不存原文敏感上下文（text 截断 200 字仅作排查提示）。
// 隔离：文件与 extract-pending.json 同目录（TOMORROW_EXTRACT_PATH 优先），按 owner 独立，单 owner 最多 200 条。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { persistStateAtomic } from './feedback.js';
import { withFileLock } from './fileLock.js';

export const NEGATIVE_VERSION = 1;
export const MAX_NEGATIVES_PER_OWNER = 200;
export const NEGATIVE_FP_PATTERN = /^[0-9a-f]{64}$/;

export function negativeFilePath(env = process.env) {
  if (env.TOMORROW_EXTRACT_NEGATIVE_PATH) return env.TOMORROW_EXTRACT_NEGATIVE_PATH;
  if (env.TOMORROW_EXTRACT_PATH) return path.join(path.dirname(env.TOMORROW_EXTRACT_PATH), 'extract-negative.json');
  const dir = env.STORE_DATA_DIR || env.LEGACY_STORE_DIR || path.join(process.cwd(), '.data');
  return path.join(dir, 'extract-negative.json');
}

// 文本指纹：只做无损归一，不做同义推断（宁可少过滤，不吞掉用户真说的新内容）。
export function negativeFingerprint(text) {
  const norm = String(text == null ? '' : text)
    .normalize('NFKC')
    .replace(/^\s*(?:用户|我)/u, '')
    .replace(/[\s。！？!?，,、：:；;．.·（）()【】[\]{}<>《》"'“”‘’]/gu, '')
    .toLowerCase();
  if (!norm) return '';
  return createHash('sha256').update(norm, 'utf8').digest('hex');
}

function validOwner(actor) {
  return typeof actor === 'string' && actor.trim().length > 0 && actor.length <= 200;
}

function read() {
  let state;
  try {
    state = JSON.parse(fs.readFileSync(negativeFilePath(), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { version: NEGATIVE_VERSION, entries: [] };
    throw error;
  }
  if (!state || state.version !== NEGATIVE_VERSION || !Array.isArray(state.entries)) throw new Error('负反馈存储格式或版本不受支持');
  const keys = new Set();
  for (const e of state.entries) {
    if (!e || !validOwner(e.actor) || typeof e.fp !== 'string' || !NEGATIVE_FP_PATTERN.test(e.fp)
      || typeof e.text !== 'string' || typeof e.at !== 'string' || !Number.isFinite(Date.parse(e.at))) throw new Error('负反馈存储格式或版本不受支持');
    const key = JSON.stringify([e.actor, e.fp]);
    if (keys.has(key)) throw new Error('负反馈指纹重复');
    keys.add(key);
  }
  return state;
}

// 只读过滤（抽取入队前调用）：读失败 = 原样放行（同 withoutKnownFacts 口径：宁可多问一次，不因读失败吞新信息）。
export function filterRejectedFacts(actor, facts) {
  const list = Array.isArray(facts) ? facts : [];
  if (!validOwner(actor) || !list.length) return { facts: list, rejected: [] };
  let state;
  try { state = read(); } catch { return { facts: list, rejected: [] }; }
  const fps = new Set(state.entries.filter((e) => e.actor === actor).map((e) => e.fp));
  if (!fps.size) return { facts: list, rejected: [] };
  const keep = [];
  const rejected = [];
  for (const f of list) {
    const fp = negativeFingerprint(f && f.text);
    (fp && fps.has(fp) ? rejected : keep).push(f);
  }
  return { facts: keep, rejected };
}

export function isRejectedText(actor, text) {
  const fp = negativeFingerprint(text);
  if (!validOwner(actor) || !fp) return false;
  try { return read().entries.some((e) => e.actor === actor && e.fp === fp); } catch { return false; }
}

// 记录拒绝（PATCH decision=reject 时调用）：同 owner 同指纹幂等（刷新 at，不重复），超上限丢最早。
export function recordRejections(actor, texts, { nowMs = Date.now() } = {}) {
  if (!validOwner(actor)) return { ok: false, code: 'extract.invalid_input', message: '账号不合法' };
  const rows = (Array.isArray(texts) ? texts : [texts])
    .map((t) => ({ text: String(t == null ? '' : t).trim().slice(0, 200), fp: negativeFingerprint(t) }))
    .filter((r) => r.fp);
  if (!rows.length) return { ok: true, recorded: 0, total: 0 };
  try {
    return withFileLock(negativeFilePath(), () => {
      const state = read();
      const at = new Date(nowMs).toISOString();
      let recorded = 0;
      for (const row of rows) {
        const hit = state.entries.find((e) => e.actor === actor && e.fp === row.fp);
        if (hit) { hit.at = at; if (!hit.text) hit.text = row.text; continue; }
        state.entries.push({ actor, fp: row.fp, text: row.text, at });
        recorded++;
      }
      const mine = state.entries.filter((e) => e.actor === actor);
      if (mine.length > MAX_NEGATIVES_PER_OWNER) {
        const keep = new Set(mine.slice(mine.length - MAX_NEGATIVES_PER_OWNER));
        state.entries = state.entries.filter((e) => e.actor !== actor || keep.has(e));
      }
      const persisted = persistStateAtomic(negativeFilePath(), state);
      if (!persisted.ok) return { ok: false, code: 'extract.storage_error', message: '负反馈写入失败' };
      return { ok: true, recorded, total: state.entries.filter((e) => e.actor === actor).length };
    }, { waitMs: 2000 });
  } catch (error) {
    return { ok: false, code: 'extract.storage_error', message: error.code === 'EEXIST' ? '负反馈存储正忙，请重试' : '负反馈存储不可用' };
  }
}
