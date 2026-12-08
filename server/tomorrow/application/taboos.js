import { tabooCandidates } from '../readModels/taboos.js';

const scopes = { task: '单任务', theme: '同主题', global: '全局' };

// 保留首条记录的 id、时间及位置；匹配到同一任务或主题的来源合在一条。
export function mergedTabooEntries(actor) {
  const items = [];
  const byKey = new Map();
  for (const candidate of tabooCandidates(actor)) {
    const { id, text, at, keys } = candidate;
    const source = candidate.origin === 'muted' ? '你在任务上点了不再提醒'
      : '屏蔽链 · ' + (scopes[candidate.scope] || candidate.scope) + (candidate.reason ? ' · ' + String(candidate.reason) : '');
    const match = keys.find(key => byKey.has(key));
    let item;
    if (match !== undefined) {
      item = byKey.get(match);
      if (source && !item.source.includes(source)) item.source += ' · ' + source;
    } else {
      item = { id, text, source, at };
      items.push(item);
    }
    for (const key of keys) if (!byKey.has(key)) byKey.set(key, item);
  }
  return items;
}
