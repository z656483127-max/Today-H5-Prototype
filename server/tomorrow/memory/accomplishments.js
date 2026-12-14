// U9 它替你办成的事（2026-12-11）：任务完成 / 文件生成 / 提醒送达 → 记一条 subject='agent' 的事实，
// 让记忆页【关于我自己】里能看到"它替你办成过什么"（对话注入的【关于我自己】段与记忆页读同一批事实）。
//
// R7.1 B2（2026-12-15）口径修订：**不再把 system_outcome / 「我替你办成了…」写进 raw facts**。
// 旧实现把「它办成的事」以 subject='agent' 的事实塞进记忆库，V1/V2 在记忆页【记着的事】/画像/照见里
// 反复看到「我替你办成了：生成文件」（B2 阻断）。现约定：
//   · recordAccomplishment：保留纯文案/去重键 helper 与 best-effort 返回形状，但**不落 raw facts**；
//     返回 { ok:true, skipped:'raw_facts_disabled', activity:{actor,kind,title,text} }（活动/产物/任务层已有记录）。
//   · listAccomplishments：只读 raw facts 的旧实现不再展示 system_outcome（旧 raw 成就由 curate 归档）；
//     读口保留（/api/tomorrow/memory/about-me 返回 items:[]），不硬造「懂你」条目。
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
    // R7.1 B2：raw facts 里的「我替你办成了」一律不进读口（旧数据由 curate 归档；即使残留也隐藏）。
    return (listed.items || [])
      .filter(isAccomplishmentFact)
      .filter((f) => !/^我替你办成了/.test(String(f.text || '')))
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
  // R7.1 B2：不写 raw facts（也不读 store：避免任何副作用）；活动/产物/任务本身已是可核实记录。
  // 返回值保持 best-effort/幂等调用方可安全 `try { recordAccomplishment(...) } catch {}` 且不误判失败。
  return { ok: true, duplicate: false, skipped: 'raw_facts_disabled', activity: { actor, kind, title, text, at: typeof now === 'function' ? now() : Date.now() } };
}
