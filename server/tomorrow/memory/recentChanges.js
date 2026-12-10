// 记忆变化（基座补全 #3，2026-12-11）【shared-contract，纯函数】：
// 现状：新说法让旧事实不再成立时，维护/对账会把旧条目失效（supersededBy='statement'，带他当时那句话 supersededNote）——
//   但失效后旧条目只是从注入里消失，模型不知道「变了」：既接不上新情况（「改去杭州了，订好了吗」），
//   他提到旧安排时也只会说「没听你说过」。这里把最近 14 天内「因为他的新说法而过时」的条目整理成一段【最近变了】，
//   最多 3 条，只给模型当背景：旧的别当现状用；跟这轮话题相关时自然接上新情况，不相关别主动提。
export const CHANGE_WINDOW_MS = 14 * 86400000;
export const CHANGE_MAX = 3;

const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

/** facts：本人全部条目（含已失效）。返回 { items:[{factId, old, said, at}], text } */
export function recentChanges(facts, { now = Date.now(), windowMs = CHANGE_WINDOW_MS, max = CHANGE_MAX } = {}) {
  const items = (Array.isArray(facts) ? facts : [])
    .filter((f) => f && (f.supersededBy === 'statement' || f.supersededBy === 'task') && f.supersededNote && Number.isFinite(Number(f.supersededNote.at))
      && now - Number(f.supersededNote.at) <= windowMs && Number(f.supersededNote.at) <= now
      && (f.expiresAt != null && f.expiresAt <= now) && f.certainty !== 'denied' && (!f.sensitivity || f.sensitivity === 'normal'))
    .sort((a, b) => Number(b.supersededNote.at) - Number(a.supersededNote.at))
    .slice(0, max)
    .map((f) => ({ factId: f.factId, old: clip(f.text, 60), said: clip(f.supersededNote.text, 60), at: Number(f.supersededNote.at), byTask: f.supersededBy === 'task' }));
  if (!items.length) return { items, text: '' };
  const day = (ms) => { const d = Math.max(0, Math.floor((now - ms) / 86400000)); return d === 0 ? '今天' : d === 1 ? '昨天' : d + ' 天前'; };
  const text = '【最近变了】下面这些是他以前的情况，后来他自己的话说明已经变了——旧的不要再当现状用；这轮话题相关时按新情况接（可以自然问一句新情况的进展），不相关就别主动提：\n' +
    items.map((x) => '- 以前：' + x.old + (x.said ? '；' + day(x.at) + (x.byTask ? x.said : '他说「' + x.said + '」') : '')).join('\n');
  return { items, text };
}
