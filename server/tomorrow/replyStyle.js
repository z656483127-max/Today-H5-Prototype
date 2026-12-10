// 回复风格的口味（cc 2026-12-10，反馈学习层第三步）【纯函数，零 IO】
// 两路信号：① 他给回复点的「有帮助 / 不对」和不对的原因（太啰嗦 / 太打扰 / 内容有误 / 判断不对 / 时机不对）；
// ② 他在对话里直接说的（「太长了」「说重点」「详细点」）。只在信号够时出提示（≥2 次同类），提示只调说话方式，不改事实与能力。
export const STYLE_WINDOW_DAYS = 60;
const SHORT_SAID = /太长了|太啰嗦|啰嗦|说重点|简短点|简单点说|长话短说|别说那么多|少说点|一句话说|直接说结论/;
const LONG_SAID = /详细点|展开说说|具体点|说具体|多讲讲|说详细|再展开/;

/**
 * @param {Array} feedbacks  feedback 记录（kind=rating，rating=up/down，reasons[]，createdAt）
 * @param {Array} userTexts  他最近说的话 [{ text, ts }]
 * @returns {{ n:number, hints:string[], signals:object }}
 */
export function replyStyleOf(feedbacks = [], userTexts = [], { now = Date.now(), windowDays = STYLE_WINDOW_DAYS } = {}) {
  const since = now - windowDays * 86400e3;
  const recent = (t) => { const ms = Date.parse(t); return Number.isFinite(ms) && ms >= since && ms <= now + 60e3; };
  const s = { up: 0, down: 0, verbose: 0, intrusive: 0, factError: 0, wrongJudgment: 0, saidShort: 0, saidLong: 0 };
  for (const f of Array.isArray(feedbacks) ? feedbacks : []) {
    if (!f || f.kind !== 'rating' || !recent(f.createdAt)) continue;
    if (f.rating === 'up') s.up += 1;
    if (f.rating !== 'down') continue;
    s.down += 1;
    const r = Array.isArray(f.reasons) ? f.reasons : [];
    if (r.includes('too_verbose')) s.verbose += 1;
    if (r.includes('too_intrusive')) s.intrusive += 1;
    if (r.includes('fact_error')) s.factError += 1;
    if (r.includes('wrong_judgment')) s.wrongJudgment += 1;
  }
  for (const u of Array.isArray(userTexts) ? userTexts : []) {
    if (!u || !recent(u.ts)) continue;
    const t = String(u.text || '');
    if (t.length > 30) continue; // 只认短句里的直接说法，长文里偶然出现的词不算
    if (SHORT_SAID.test(t)) s.saidShort += 1;
    else if (LONG_SAID.test(t)) s.saidLong += 1;
  }
  const hints = [];
  const wantShort = s.verbose + s.saidShort, wantLong = s.saidLong;
  if (wantShort >= 2 && wantShort > wantLong) hints.push('他嫌回复长：先给结论，一般 3 句以内说完；列点最多 3 条；他要细节再展开。');
  else if (wantLong >= 2 && wantLong > wantShort) hints.push('他喜欢说透：给结论后把理由和步骤讲清楚，可以分点。');
  if (s.intrusive >= 2) hints.push('他嫌打扰：别追问他没问的、别主动给一串建议，回答完就停；真要提醒只提一句。');
  if (s.factError >= 2) hints.push('他挑出过事实错误：不确定的别说死，说出依据（他哪天说的 / 记在哪），没依据就说不确定。');
  if (s.wrongJudgment >= 2) hints.push('他觉得判断常不对：下结论前先用一句话确认你理解的情况，再给建议。');
  return { n: s.up + s.down + s.saidShort + s.saidLong, hints, signals: s };
}

/** 注进系统提示的一段（没有提示 = 空串，注入逐字不变） */
export function replyStyleText(style) {
  return style && Array.isArray(style.hints) && style.hints.length ? '【他的说话口味（从他的反馈学到的，只调说法）】' + style.hints.join('') : '';
}
