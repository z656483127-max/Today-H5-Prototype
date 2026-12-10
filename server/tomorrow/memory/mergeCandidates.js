// 记忆整理第二层（cc 2026-12-10）：意思一样、说法不同（「带老人」/「带父母」）规则认不出——挑出「有点像」的几对交给模型判断。
// 【纯函数，零依赖】只挑候选、拼提示词片段、解析结果；写回由 memory.mergeChosen 做（失效不删除、可撤回）。
// 已判过「不是同一件事」的对（notSameAs）不再问，免得每轮重复花钱。
export const MERGE_PAIRS_PER_CALL = 4;
const norm = (t) => String(t || '').replace(/^用户(的)?|^我(的)?/, '').replace(/[，。、；：！？,.;:!?\s（）()「」"'“”]/g, '').replace(/[了的呢吧啊]/g, '');
export function bigrams(t) { const s = norm(t); const g = new Set(); for (let i = 0; i < s.length - 1; i++) g.add(s.slice(i, i + 2)); return g; }
export function overlap(a, b) { if (!a.size || !b.size) return 0; let n = 0; for (const x of a) if (b.has(x)) n++; return n / Math.min(a.size, b.size); }

/** facts：本人·全局·仍生效·普通事实；返回 [{ id:'p1', a, b }]（相似度在 [lo, hi) 之间、没判过的） */
export function mergeCandidates(facts, { lo = 0.3, hi = 0.6, max = MERGE_PAIRS_PER_CALL } = {}) {
  const pool = (Array.isArray(facts) ? facts : []).filter((f) => f && f.factId && f.text);
  const g = new Map(pool.map((f) => [f.factId, bigrams(f.text)]));
  const out = [];
  for (let i = 0; i < pool.length && out.length < max; i++) {
    for (let j = i + 1; j < pool.length && out.length < max; j++) {
      const a = pool[i], b = pool[j];
      if ((a.notSameAs || []).includes(b.factId) || (b.notSameAs || []).includes(a.factId)) continue;
      const s = overlap(g.get(a.factId), g.get(b.factId));
      if (s >= lo && s < hi) out.push({ id: 'p' + (out.length + 1), a, b, sim: Math.round(s * 100) / 100 });
    }
  }
  return out;
}

export const MERGE_TASK = '「合并」：下面每一对记忆条目，判断是不是在说同一件事（同一个计划/同一个人的同一个信息，只是说法不同）。' +
  '是同一件事：same=true，keep 选信息更全、更具体的那条（a 或 b）；只是相关但不是同一件事（比如两个不同的计划、一个是计划一个是已发生）：same=false。拿不准就 false。';
export function mergeSection(pairs) {
  return '待判断的记忆对：\n' + pairs.map((p) => p.id + '：a「' + String(p.a.text).replace(/\s+/g, ' ').slice(0, 120) + '」 / b「' + String(p.b.text).replace(/\s+/g, ' ').slice(0, 120) + '」').join('\n');
}
/** 解析模型输出 → [{ keep, drop, same }]（只认给出的对、keep 只能 a/b） */
export function parseMerge(value, pairs) {
  const arr = value && Array.isArray(value.merge) ? value.merge : [];
  const byId = new Map(pairs.map((p) => [p.id, p]));
  const out = [];
  for (const r of arr) {
    const p = r && byId.get(String(r.id)); if (!p) continue;
    if (r.same === true && (r.keep === 'a' || r.keep === 'b')) out.push({ same: true, keep: (r.keep === 'a' ? p.a : p.b).factId, drop: (r.keep === 'a' ? p.b : p.a).factId });
    else if (r.same === false) out.push({ same: false, a: p.a.factId, b: p.b.factId });
    byId.delete(String(r.id));
  }
  return out;
}
