// U9 它替你办成的事（2026-12-11）：任务完成 / 文件生成 / 提醒送达 → 记一条 subject='agent' 的事实，
// 让记忆页【关于我自己】里能看到"它替你办成过什么"（对话注入的【关于我自己】段与记忆页读同一批事实）。
//
// Today 依据：记忆是双向的——【关于我自己】不只放"它答应的"（agentCommitments.js），也要放"它办成的"。
// 原来这一节只有承诺句，办成的事散在任务/推送/产物各处，记忆页看不见。
//
// 口径（纯规则、零模型、best-effort，写入失败绝不影响主流程）：
//   · 只记"办成了"的：任务 succeeded、产物真落盘、推送真送达（失败/不确定不记，不替自己吹）；
//   · 一条只记一件事，标题截断 40 字；同一件事（kind + 标题）只记一条（每天反复的提醒不会刷屏，
//     store.save 的正文去重是第二道闸）；
//   · 上限 MAX_KEPT 条：满了就不再记（不删旧记录，记忆页可自己删）；
//   · 写入方固定 steward（U8 权限表：只有管家能写 provenance=agent_accomplishment）。
import { createMemoryStore } from '../memory.js';

export const ACCOMPLISHMENT_KINDS = Object.freeze({
  task_done: '任务完成',
  file_created: '文件生成',
  reminder_delivered: '提醒送达',
});

export const ACCOMPLISHMENT_SOURCE = '我替你办的事';
export const ACCOMPLISHMENT_DOMAIN = '我办成的事';
export const ACCOMPLISHMENT_PROVENANCE = 'agent_accomplishment';
export const ACCOMPLISHMENT_WRITER = 'steward';
export const MAX_KEPT = 20;
const TITLE_MAX = 40;

const SOURCE_SEP = ' · ';

export function isAccomplishmentKind(kind) {
  return Object.prototype.hasOwnProperty.call(ACCOMPLISHMENT_KINDS, kind);
}

/** 标题归一：去空白/换行/引号，截断 40；空则返回 ''（调用方据此不记）。 */
export function cleanAccomplishmentTitle(value) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').replace(/^[《「"'“]+|[》」"'”。！!，,]+$/g, '').trim();
  return text.length > TITLE_MAX ? text.slice(0, TITLE_MAX) : text;
}

/** 记忆页/注入段看到的一行：它替你办成了什么。 */
export function accomplishmentText(kind, title) {
  const t = cleanAccomplishmentTitle(title);
  if (!isAccomplishmentKind(kind) || !t) return '';
  if (kind === 'task_done') return '我替你办成了：任务《' + t + '》已经完成';
  if (kind === 'file_created') return '我替你办成了：生成了文件《' + t + '》';
  return '我替你办成了：提醒《' + t + '》已经送达';
}

/** 来源字段同时充当去重键：'我替你办的事 · task_done · 整理周报'。 */
export function accomplishmentSource(kind, title) {
  return [ACCOMPLISHMENT_SOURCE, kind, cleanAccomplishmentTitle(title)].join(SOURCE_SEP);
}

function factTitleOf(fact) {
  const text = String((fact && fact.text) || '');
  const m = text.match(/《([^》]+)》/u);
  return m ? m[1] : '';
}

function factKindOf(fact) {
  const parts = String((fact && fact.source) || '').split(SOURCE_SEP);
  const kind = parts.length >= 3 ? parts[1] : '';
  return isAccomplishmentKind(kind) ? kind : '';
}

export function isAccomplishmentFact(fact) {
  return !!fact && typeof fact === 'object'
    && (fact.subject || 'self') === 'agent'
    && fact.provenance === ACCOMPLISHMENT_PROVENANCE
    && !!factKindOf(fact);
}

function atOf(fact) {
  const ms = Date.parse(fact && (fact.updatedAt || fact.createdAt));
  return Number.isFinite(ms) ? ms : 0;
}

/** 只读：这个账号"它替他办成的事"，最近的在前（记忆页【关于我自己】用）。 */
export function listAccomplishments(actor, { store = null, limit = 20 } = {}) {
  try {
    const mem = store || createMemoryStore();
    const listed = mem.list({ actor, scope: 'global' });
    if (!listed || !listed.ok) return [];
    return (listed.items || [])
      .filter(isAccomplishmentFact)
      .sort((a, b) => atOf(b) - atOf(a))
      .slice(0, Math.max(1, limit))
      .map((f) => ({
        factId: f.factId, text: f.text, kind: factKindOf(f), title: factTitleOf(f), at: f.updatedAt || f.createdAt || null,
      }));
  } catch { return []; }
}

/**
 * 记一条"它替你办成的事"。best-effort：任何异常/越权/上限都返回结果对象，不抛。
 * @returns {{ok:true,factId?:string,text?:string,duplicate?:boolean,skipped?:string}|{ok:false,code:string}}
 */
export function recordAccomplishment(actor, kind, detail = {}, { store = null, now = Date.now } = {}) {
  if (!actor || typeof actor !== 'string' || !actor.trim()) return { ok: false, code: 'invalid_input' };
  if (!isAccomplishmentKind(kind)) return { ok: false, code: 'invalid_input' };
  const title = cleanAccomplishmentTitle(detail && (detail.title || detail.name || detail.text));
  if (!title) return { ok: false, code: 'invalid_input' };
  const text = accomplishmentText(kind, title);
  const source = accomplishmentSource(kind, title);
  try {
    const mem = store || createMemoryStore();
    const listed = mem.list({ actor, scope: 'global' });
    if (!listed || !listed.ok) return { ok: false, code: 'storage_error' };
    const mine = (listed.items || []).filter(isAccomplishmentFact);
    const key = kind + SOURCE_SEP + title;
    const dup = mine.find((f) => (factKindOf(f) + SOURCE_SEP + factTitleOf(f)) === key);
    if (dup) return { ok: true, duplicate: true, factId: dup.factId, text: dup.text };
    if (mine.length >= MAX_KEPT) return { ok: true, skipped: 'cap' };
    const saved = mem.saveAs(ACCOMPLISHMENT_WRITER, actor, {
      text, scope: 'global', subject: 'agent', certainty: 'confirmed', type: 'fact',
      domain: ACCOMPLISHMENT_DOMAIN, source, provenance: ACCOMPLISHMENT_PROVENANCE,
    });
    if (!saved || !saved.ok) return { ok: false, code: (saved && saved.code) || 'storage_error' };
    return { ok: true, duplicate: !!saved.duplicate, factId: saved.fact.factId, text: saved.fact.text };
  } catch (error) {
    return { ok: false, code: 'storage_error' };
  }
}
