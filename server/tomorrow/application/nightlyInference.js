// 夜间"我猜的"推断：用户点「对 / 不对」（cc 2026-12-07，按 Today 原版）【应用服务 L4】。
// Today 依据：推断只是"我猜的"，必须由用户确认才升级（inferred → confirmed 是唯一升级路径），否认即撤下、
// 永不注入。我方原状：夜间推断写进记忆后，前端没有任何入口能确认或否认——Today 这一环是断的。
// 做法：
//   · 对：另存一条本人确认的事实（去掉「（我猜）」与「待核对」字样，source「夜间整理 · 你确认的」），再撤下推断；
//     推断本身是派生记录、存储层禁止原地改写（derivedConflict），所以走"另存 + 撤下"；
//   · 不对：撤下推断（同一观察日不会再生成同一条，见 nightlyEvidence 的 factId/inferenceId 去重）。
// 只接受本人的、provenance=nightly_inference 的记录；其他一律拒绝。
// Y2（2026-12-07）：记录已过期/已撤下时，读路径 mem.get 统一报 not_found——再点「对/不对」也永不会成功。
// 这里改成显式 expired，让 HTTP 层回 404 nightly.expired 且前端能把它和"暂时失败（可以再点一次）"分开。
import { createMemoryStore } from '../memory.js';

export const CONFIRMED_SOURCE = '夜间整理 · 你确认的';

export function confirmedTextOf(text) {
  return String(text || '').replace(/^（我猜）/u, '').replace(/[，,]?中间过程待核对。?$/u, '').replace(/。$/u, '').trim();
}

export function resolveInference(actor, factId, verdict, { store = null } = {}) {
  if (!['confirm', 'deny'].includes(verdict)) return { ok: false, code: 'invalid_input' };
  const mem = store || createMemoryStore();
  const got = mem.get(actor, String(factId || ''));
  if (!got || !got.ok || !got.fact) {
    const code = got && got.code;
    // 过期、已被别处处理、依据改变后不可见、或用户删掉了，都走 expired（永久不可再确认）；
    // 存储/输入这类可重试错误保持原 code，前端才不会把"暂时失败"误报成"已过期"。
    if (code === 'forbidden' || code === 'invalid_input' || code === 'storage_error') return { ok: false, code };
    return { ok: false, code: 'expired' };
  }
  const f = got.fact;
  if (f.provenance !== 'nightly_inference' || f.certainty !== 'inferred') return { ok: false, code: 'not_inference' };
  let saved = null;
  if (verdict === 'confirm') {
    const text = confirmedTextOf(f.text);
    if (text.length < 2) return { ok: false, code: 'invalid_input' };
    saved = mem.save(actor, { text, scope: 'global', certainty: 'confirmed', source: CONFIRMED_SOURCE, ...(f.domain ? { domain: f.domain } : {}) });
    if (!saved || !saved.ok) return { ok: false, code: (saved && saved.code) || 'storage_error' };
  }
  // 推断转正/被否定都是系统撤下自己的推断，不是用户要忘掉原话（S4：不留删除指纹）
  const removed = mem.remove(actor, f.factId, f.version, undefined, { reason: 'system_withdraw' });
  if (!removed || !removed.ok) return { ok: false, code: (removed && removed.code) || 'storage_error', ...(saved ? { confirmedFactId: saved.fact.factId } : {}) };
  return { ok: true, verdict, ...(saved ? { fact: { factId: saved.fact.factId, text: saved.fact.text } } : {}) };
}
