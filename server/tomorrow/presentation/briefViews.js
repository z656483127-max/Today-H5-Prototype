import { ladderOf } from '../briefLadder.js';
import { layoutOf } from '../dynamicLayout.js';

export function renderLadder({ rows, capacity, cap }) {
  const items = rows.map(({ task: t, row }) => {
    if (!row.form) {
      return { id: t.id, title: row.title, deliveryState: row.deliveryState, tier: null, note: '不投（' + row.deliveryState + '）', ladder: null };
    }
    const l = ladderOf({ form: row.form, capacity, text: row.brief });
    return {
      id: t.id,
      title: row.title,
      deliveryState: row.deliveryState,
      form: row.form,
      tier: l.ok ? l.tier : null,
      label: l.ok ? l.label : null,
      ladder: l.ok ? l.ladder : null,
      capacity: l.ok ? l.capacity : null,
      note: l.ok ? row.formReason + ((l.capacity && l.capacity.reasonSuffix) || '') : 'ladder 计算失败',
    };
  });
  // B3 批3 契约映射：Muse 模块 3 简报档位 → {grade,label,text,grades:{s,m,l}}（由真实阶梯条目派生，规则版）。
  const titles = items.filter((x) => x.title).map((x) => x.title);
  const withNotes = items.filter((x) => x.note).map((x) => x.title + '——' + x.note);
  const gradeByCapacity = (cap.capacity === 'enough') ? 'm' : 's'; // 容量 够→中档；紧/满→短档
  const muse = {
    grade: gradeByCapacity,
    label: gradeByCapacity === 's' ? '一句话' : (gradeByCapacity === 'l' ? '展开' : '三句'),
    text: titles.length ? titles.slice(0, 3).join('；') : '',
    grades: {
      s: titles[0] || '',
      m: titles.slice(0, 3).join('；'),
      l: withNotes.slice(0, 5).join('；') || titles.slice(0, 5).join('；'),
    },
  };
  return {
    object: 'brief-ladder',
    mode: 'rule',
    capacity: cap.ok ? { capacity: cap.capacity, label: cap.label, reason: cap.reason } : { capacity: 'enough', label: '够', reason: '容量推断失败，按够处理' },
    items,
    muse,
    note: '长度阶梯（规则版）',
  };
}

export function layoutRows({ rows, capacity }) {
  const feedItems = rows.map(({ task: t, row }) => {
    const l = row.form ? ladderOf({ form: row.form, capacity, text: row.brief }) : null;
    return { id: t.id, title: row.title, decision: row.decision, deliveryState: row.deliveryState, tier: l && l.ok ? l.tier : null };
  });
  return feedItems;
}

export function renderLayout({ feedItems, insightItems, scene, capacity, modelSuggestions, modelMode }) {
  const layout = layoutOf({ feedItems, insightItems, scene, capacity });
  // B1C 契约映射（仅返回形状映射层，不动 layoutOf 纯函数）：
  // Muse 批1 形状 {form:'card'|'brief'|'line'|'list'|'trace', len:'s'|'m'|'l'}。
  // 规则版无个性化布局设置 → 恒定缺省 {form:'card', len:'m'}（真实个性化未接入，不静默 mock）。
  return { ...layout, form: 'card', len: 'm', modelSuggestions, modelMode };
}
