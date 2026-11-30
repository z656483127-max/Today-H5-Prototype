// 期一埋点便捷函数：4 个深档入口 → 打标签 → recordEvent
// 依据：定稿 §七期一。标签 9 维（4 新写 + 4 复用）；depth 由定稿深档判据决定。
import { recordEvent } from './record.js';
import { personsOf, intentOf, lifecycleOf, sensitivityOf } from './tagger.js';
import { localDayKey } from './identity.js';
import { normalizeTopicText } from '../feedbackShadow.js';
import { dueOf } from '../dueTime.js';
import path from 'node:path';

function dayKeyOfWhen(when) {
  if (!when) return '';
  const d = dueOf(when).dueAt;
  return d ? localDayKey(d) : '';
}

// 通用标签构造（同步纯函数，不依赖模型）
function buildTags({ text, when, domain, trust = 'spoken', channel }) {
  const t = String(text || '');
  const intent = intentOf(t);
  const lifecycle = lifecycleOf({ intent, hasDueAt: !!when, expiresAt: null, decay: null, text: t });
  return {
    T1: { value: normalizeTopicText(t), why: '主题归一（复用 feedbackShadow）', source: 'rule' },
    T2: { value: personsOf(t), why: '人物规则抽取', source: 'rule' },
    T3: { value: when ? dueOf(when).dueAt : null, dayKey: dayKeyOfWhen(when), why: '时间锚（dueOf）', source: 'rule' },
    T4: { trust, channel, why: '来源可信度（写入口自明）', source: 'system' },
    T5: { value: intent, why: '行为意图规则', source: 'rule' },
    T7: { value: lifecycle, why: '生命周期规则', source: 'rule' },
    T9: { value: sensitivityOf(t, domain), why: '敏感度规则', source: 'rule' },
  };
}

// ① plan/confirm：任务建成功 → 深档事件
export function recordPlanConfirmed({ actor, run, task }) {
  const draft = run && run.draft ? run.draft : {};
  const items = Array.isArray(draft.items) ? draft.items : [];
  const text = items.map((i) => (i && i.what) || '').filter(Boolean).join('；') || (task && task.name) || '';
  const firstWhen = items.length ? (items[0].when || null) : null;
  const tags = buildTags({ text, when: firstWhen, domain: null, trust: 'spoken', channel: 'plan' });
  tags.T6 = { value: 'mid', why: '任务级重要度（待 valueOrder）', source: 'rule' };
  return recordEvent({
    actor, channel: 'plan', occurredAt: (firstWhen ? dueOf(firstWhen).dueAt : null) || new Date().toISOString(),
    text, tags, depth: 'deep',
    project: task && task.id ? [{ target: 'task', targetId: task.id }] : [],
  });
}

// ② memory POST：记忆写成功 → 深档事件
export function recordMemorySaved({ actor, fact }) {
  const text = (fact && fact.text) || '';
  const domain = (fact && fact.domain) || null;
  const tags = buildTags({ text, when: null, domain, trust: 'spoken', channel: 'memory' });
  tags.T4 = { trust: (fact && fact.certainty === 'inferred') ? 'inferred' : 'spoken', channel: 'memory', why: '来源可信度（抽取坐标）', source: 'system' };
  return recordEvent({
    actor, channel: 'memory', occurredAt: new Date().toISOString(),
    text, tags, depth: 'deep',
    project: fact && fact.factId ? [{ target: 'memory', targetId: fact.factId }] : [],
  });
}

// ③ taboos POST：fact 改 taboo → 深档事件，supersedes 指向原 memory 事件（定稿：状态转移不是新信息）
export function recordTabooMoved({ actor, fact }) {
  const text = (fact && fact.text) || '';
  const tags = buildTags({ text, when: null, domain: (fact && fact.domain) || null, trust: 'spoken', channel: 'taboo' });
  // supersedes：指向原 memory 事件（同 actor + 同文本的 memory channel 事件）
  const db = getDbForSupersede();
  let supersedes = null;
  try {
    const row = db.prepare("SELECT event_id FROM tomorrow_events WHERE actor=? AND channel='memory' AND text=? ORDER BY recorded_at DESC LIMIT 1").get(actor, text);
    if (row) supersedes = row.event_id;
  } catch (_) {}
  return recordEvent({
    actor, channel: 'taboo', occurredAt: new Date().toISOString(),
    text, tags, depth: 'deep', supersedes,
    project: fact && fact.factId ? [{ target: 'taboo', targetId: fact.factId }] : [],
  });
}

// ④ calendar POST：日历写成功 → 深档事件
export function recordCalendarSaved({ actor, entry }) {
  const text = (entry && (entry.title || entry.text)) || '';
  const when = (entry && (entry.when || entry.startAt || entry.start)) || null;
  const tags = buildTags({ text, when, domain: 'calendar', trust: 'calendar', channel: 'calendar' });
  return recordEvent({
    actor, channel: 'calendar', occurredAt: when ? dueOf(when).dueAt : new Date().toISOString(),
    text, tags, depth: 'deep',
    project: entry && entry.id ? [{ target: 'calendar', targetId: String(entry.id) }] : [],
  });
}

function getDbForSupersede() {
  if (globalThis.__todaySqlite) return globalThis.__todaySqlite;
  const DatabaseSync = process.getBuiltinModule('node:sqlite').DatabaseSync;
  const db = new DatabaseSync(path.join(process.env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'app.sqlite'));
  globalThis.__todaySqlite = db;
  return db;
}
