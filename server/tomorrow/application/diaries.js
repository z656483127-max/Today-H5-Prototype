// 日记应用层门面（cc 2026-12-09，对齐 Today「今天的每日记录 / %s的日记」）：HTTP 适配器经这里读写日记；实现见 memory/diaryService.js（L3）。
// 读列表时顺带在后台补写缺的 / 作废的日子（同一个人同时只跑一批），这次先返回现状 + updating。
import { listDiaries, ensureDiaries, deleteDiary } from '../memory/diaryService.js';

export function diariesForOwner(actor, { limit = 14 } = {}) {
  const ensured = ensureDiaries(actor);
  const list = listDiaries(actor, { limit });
  if (!list.ok) return list;
  return { ok: true, object: 'list', items: list.items, updating: !!(ensured && ensured.updating) };
}

export function diaryForOwner(actor, day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))) return { ok: false, code: 'invalid_input', message: '日期格式应为 YYYY-MM-DD' };
  const item = listDiaries(actor, { limit: 60 }).items.find((d) => d.day === day);
  return item ? { ok: true, object: 'diary', ...item } : { ok: false, code: 'not_found', message: '这一天没有日记' };
}

export { deleteDiary, ensureDiaries };
