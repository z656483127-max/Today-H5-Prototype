// 双向记忆·它自己答应过的事（cc 2026-12-07，按 Today 原版）【应用服务 L4】。
// Today 依据：记忆是双向的——不只记"关于你"，也记"关于我自己"（system 动态段【关于我自己】，inject.js ③）：
//   你说"以后回答简短点"、它答"好，以后我先给结论"——这句承诺下一次会话就该还在，而不是换个对话就忘。
// 我方原状：【关于我自己】这一节的注入早就有，但从来没有写入口（subject:'agent' 的事实只能手工造）→ 永远是空的。
// 口径（宁缺毋滥，纯规则、零模型）：
//   ① 用户这一轮在提"以后/下次怎么做"的要求（行为要求），否则助手顺口说的"以后我…"不算；
//   ② 助手回复里有一句以"以后（我）/下次（我）/今后…"开头的承诺句（真模型常省主语：「好。以后先给结论，短说。」）；
//   ③ 不收做不到的承诺：到点提醒、定时、主动发消息（聊天里没有这些能力，见 lib/prompts.js 完成态禁令）；
//   ④ 不收问句与反问（"以后我直接给结论可以吗？"不是承诺）；
//   ⑤ 写成 subject:'agent'、来源「对话 · 我答应的」，回执「记忆已更新」与显式记忆同一事件（via:'agent_commitment'）。
// 写入失败不阻断对话；同一句已在记忆里不重复写（store 去重）。
import { createMemoryStore } from '../memory.js';

export const COMMITMENT_SOURCE = '对话 · 我答应的';
const USER_ASK_RE = /以后|下次|今后|往后|从现在起|每次|别再|不要再|别老|少点|多点|简短|啰嗦|直接点|说重点|别用|不要用|改成|换个|叫我/u;
const PROMISE_RE = /(?:^|[，,。！!；;\s])((?:好的?|行|没问题|收到|明白了?|嗯)?[，,\s]*(?:以后|下次|今后|往后|从现在起|之后)(?:我|咱)?(?:都|就|会|尽量|一定|先|直接|只)?[^。！!？?\n]{2,48})[。！!]?/u;
const CANNOT_RE = /提醒你|叫你(?:起|醒)|叫醒|到点|定时|闹钟|准时|主动(?:发|找|联系|告诉)|推送|发消息给你|打电话/u;
const QUESTION_RE = /[吗呢？?]|可以不|行不行|好不好|要不要/u;

/** 从一轮（用户话 + 助手回复）里抽出它的承诺；没有返回 null。 */
export function commitmentFrom(userText, replyText) {
  const u = String(userText || '');
  const r = String(replyText || '').replace(/\s+/g, ' ');
  if (!USER_ASK_RE.test(u) || !r) return null;
  const m = r.match(PROMISE_RE);
  if (!m) return null;
  let s = m[1].replace(/^(?:好的?|行|没问题|收到|明白了?|嗯)?[，,\s]*/u, '').trim();
  const tail = r.slice(m.index + m[0].length - 1, m.index + m[0].length);
  if (QUESTION_RE.test(s) || tail === '？' || tail === '?') return null;
  if (CANNOT_RE.test(s) || /再(?:说|聊|看|议)|有空|有机会/u.test(s)) return null; // 推托不是承诺
  s = s.replace(/[。！!，,；;]+$/u, '');
  if (s.length < 5 || s.length > 50) return null;
  return s;
}

// M-1（DSH 审核）：真模型每次措辞略不同（「以后先给结论」「以后我先给结论，再展开」），逐字去重拦不住 → 堆积。
// 口径：与已有承诺的字二元组 Dice ≥ 0.55 视为同一承诺，不再写（保留最早那条，回执按 duplicate）。
const grams = (t) => { const s = String(t).replace(/^我答应过：/, '').replace(/[\s，,。！!；;、我咱]/g, ''); const g = new Set(); for (let i = 0; i < s.length - 1; i++) g.add(s.slice(i, i + 2)); return g; };
export function sameCommitment(a, b) {
  const x = grams(a); const y = grams(b);
  if (!x.size || !y.size) return false;
  let n = 0; for (const g of x) if (y.has(g)) n++;
  return (2 * n) / (x.size + y.size) >= 0.55;
}

export function rememberCommitment(actor, userText, replyText, { store = null } = {}) {
  const body = commitmentFrom(userText, replyText);
  if (!body) return null;
  try {
    const mem = store || createMemoryStore();
    const listed = mem.list({ actor, scope: 'global' });
    const prior = (listed && listed.ok ? listed.items : []).find((f) => f && f.subject === 'agent' && sameCommitment(f.text, body));
    if (prior) return { factId: prior.factId, text: prior.text, op: 'duplicate' };
    const saved = mem.saveAs('chat', actor, { text: '我答应过：' + body, subject: 'agent', scope: 'global', certainty: 'stated', source: COMMITMENT_SOURCE });
    if (!saved || !saved.ok || !saved.fact) return null;
    return { factId: saved.fact.factId, text: saved.fact.text, op: saved.duplicate ? 'duplicate' : 'create' };
  } catch { return null; }
}
