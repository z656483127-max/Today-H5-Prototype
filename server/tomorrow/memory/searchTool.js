// B3 记忆查询工具的执行器（cc 2026-12-08，对齐 Today L3-09「条目多了靠检索去找」）。只读、只查本人。
// 查三处：全局事实（FTS）、主题事实（词面）、别的对话里的原话（情景检索：关键词 + 事件线 + 检索注）。
// 删除尊重：已删记忆的原话不返回（删除指纹）；墓碑原话本来就不在 userEpisodes 里。
// 高敏：模型是因为他这轮问到才查的，按用户决定（v3 §8.1「当轮问到时随会话发出」）照常返回。
import { createMemoryStore, tokenizeCjkBigrams } from '../memory.js';
import { createMessageStore } from '../messageStore.js';
import { selectEpisodes, episodeStamp } from './episodes.js';
import { currentAffirmedFacts } from '../memory.js';

const MAX_FACTS = 8;
const MAX_EPISODES = 10;
const MAX_CHARS = 2400;
const one = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);

export function searchOwnerMemory(actor, { query } = {}, { store = createMemoryStore(), messages = createMessageStore(), now = Date.now(), excludeConversationId = null } = {}) {
  const q = one(query, 200);
  if (!q) return { ok: false, code: 'invalid_input' };
  const terms = new Set(tokenizeCjkBigrams(q).filter((w) => w.length >= 2));
  const lines = [];
  // ① 事实：全局 FTS + 主题词面（只要真有词面重合的）
  const facts = [];
  try {
    const found = store.search({ actor, scope: 'global', q, limit: 12 });
    if (found.ok) facts.push(...found.items);
    const snap = store.profileSnapshot(actor);
    if (snap.ok) facts.push(...snap.state.facts.filter((f) => f.scope === 'theme' && (f.expiresAt == null || f.expiresAt > now)));
  } catch (_) { /* 事实读失败只少一类结果 */ }
  const seen = new Set();
  for (const f of currentAffirmedFacts(facts)) {
    if (seen.has(f.factId) || f.type === 'taboo' || (f.expiresAt != null && f.expiresAt <= now)) continue;
    if (!tokenizeCjkBigrams(f.text).some((w) => terms.has(w))) continue;
    seen.add(f.factId);
    lines.push('- [记忆' + (f.theme ? '·' + one(f.theme, 12) : '') + '] ' + one(f.text, 200));
    if (seen.size >= MAX_FACTS) break;
  }
  // ② 原话：强制走检索档（allCap 0），按时间先后
  let eps = [];
  try {
    const all = messages.userEpisodes({ actor, ...(excludeConversationId ? { excludeConversationId } : {}) }); // 本对话已在上下文里，不重复
    const erasures = store.erasures(actor);
    eps = selectEpisodes({ episodes: all, query: q, now, erasures, allCap: 0, limit: MAX_EPISODES });
  } catch (_) { eps = []; }
  for (const e of eps.slice(-MAX_EPISODES)) lines.push('- [' + episodeStamp(e.at) + ' 他说] ' + one(e.text, 200));
  let text = '';
  for (const l of lines) { if (text.length + l.length + 1 > MAX_CHARS) break; text += (text ? '\n' : '') + l; }
  return { ok: true, count: lines.length, text: text ? '查到这些（带日期的是他的原话，同一件事以较新的为准）：\n' + text : '' };
}
