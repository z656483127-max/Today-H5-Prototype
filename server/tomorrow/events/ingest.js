// 期一埋点便捷函数：4 个深档入口 → 打标签 → recordEvent
// 依据：定稿 §七期一。标签 9 维（4 新写 + 4 复用）；depth 由定稿深档判据决定。
import { recordEvent, recordFeedbackEvent } from './record.js';
import { depthOf } from './depth.js';
import { personsOf, intentOf, lifecycleOf, sensitivityOf } from './tagger.js';
import { localDayKey } from './identity.js';
import { normalizeTopicText } from '../feedbackShadow.js';
import { dueOf } from '../dueTime.js';
import { tagBehavior } from '../judge/behaviorTag.js';
import { authnEnabled } from '../authn/index.js';
import path from 'node:path';
import { createHash } from 'node:crypto';

function dayKeyOfWhen(when) {
  if (!when) return '';
  const d = dueOf(when).dueAt;
  return d ? localDayKey(d) : '';
}

// 通用标签构造（同步纯函数，不依赖模型）
function buildTags({ text, when, domain, trust = 'spoken', channel, subject = 'self', type = 'fact' }) {
  const t = String(text || '');
  const intent = intentOf(t);
  const lifecycle = lifecycleOf({ intent, hasDueAt: !!when, expiresAt: null, decay: null, text: t, type });
  return {
    T1: { value: normalizeTopicText(t), why: '主题归一（复用 feedbackShadow）', source: 'rule' },
    T2: { value: personsOf(t), why: '人物规则抽取（含 resolved 标记）', source: 'rule' },
    T3: { value: when ? dueOf(when).dueAt : null, dayKey: dayKeyOfWhen(when), why: '时间锚（dueOf）', source: 'rule' },
    T4: { trust, channel, why: '来源可信度（写入口自明）', source: 'system' },
    T5: { value: intent, why: '行为意图规则', source: 'rule' },
    T7: { value: lifecycle, why: '生命周期规则', source: 'rule' },
    T9: { value: sensitivityOf(t, domain, subject), why: '敏感度规则', source: 'rule' },
  };
}

// ① plan/confirm：任务建成功 → 深档事件（施工任务书期一：trust=confirmed；投影=任务+日历(minute精度)+关系(提到人)+全局状态负载）
export function recordPlanConfirmed({ actor, run, task }) {
  const draft = run && run.draft ? run.draft : {};
  const items = Array.isArray(draft.items) ? draft.items : [];
  const text = items.map((i) => (i && i.what) || '').filter(Boolean).join('；') || (task && task.name) || '';
  const firstWhen = items.length ? (items[0].when || null) : null;
  const tags = buildTags({ text, when: firstWhen, domain: null, trust: 'confirmed', channel: 'plan' });
  // 用确认草案的原文打标，保留事件正文和身份标签。
  const source = [draft.evidence?.sourceText, run?.text, text]
    .find((value) => typeof value === 'string' && value.trim());
  const behavior = tagBehavior({ text: source });
  if (behavior.behavior) {
    tags.behavior = {
      value: behavior.behavior,
      label: behavior.label,
      confidence: behavior.confidence,
      basis: behavior.basis,
      source: 'rule',
    };
  }
  tags.T6 = { value: 'mid', why: '任务级重要度（待 valueOrder）', source: 'rule' };
  const project = [];
  if (task && task.id) project.push({ target: 'task', targetId: task.id });
  // 日历投影（minute 精度时）+ 关系投影（提到人）+ 全局状态负载
  if (firstWhen) {
    const d = dueOf(firstWhen);
    if (d.precision === 'minute') project.push({ target: 'calendar', targetId: task.id });
  }
  const persons = tags.T2 && Array.isArray(tags.T2.value) ? tags.T2.value : [];
  for (const p of persons) {
    if (p && p.name) project.push({ target: 'relation', targetId: p.name });
  }
  project.push({ target: 'state', targetId: 'load' });
  const evidence = draft.evidence || task?.result?.evidence;
  // A frozen, traceable plan input is one source even when several items quote it.
  const planEvidence = evidence?.sourceText && run?.id && !evidence.sourceFingerprint
    ? { ...evidence, sourceFingerprint: 'run:' + run.id } : evidence;
  const res = recordEvent({
    evidence: planEvidence, freshUntil: task?.result?.freshUntil || evidence?.freshUntil,
    actor, channel: 'plan', occurredAt: (firstWhen ? dueOf(firstWhen).dueAt : null) || new Date().toISOString(),
    text, tags, depth: depthOf({ hasProjection: project.length > 0, tags, channel: 'plan' }), project,
  });
  // 032 投影回填：tasks.event_id ← 事件 id（任务在 sqlite，加列回填；旧任务 NULL=无事件源）
  if (res.ok && res.eventId && task && task.id) {
    try { getDbForSupersede().prepare('UPDATE tasks SET event_id=? WHERE id=? AND owner_id IS ?').run(res.eventId, task.id, authnEnabled() ? actor : null); } catch(_) {}
  }
  return res;
}

// ② memory POST：记忆写成功 → 深档事件（投影=记忆+关系(subject=other)+画像）
export function recordMemorySaved({ actor, fact }) {
  const text = (fact && fact.text) || '';
  const domain = (fact && fact.domain) || null;
  const subject = (fact && fact.subject) || 'self';
  const tags = buildTags({ text, when: null, domain, trust: (fact && fact.certainty === 'inferred') ? 'inferred' : 'spoken', channel: 'memory', subject });
  tags.T4 = { ...tags.T4, subject, certainty: fact?.certainty || 'stated', trust: fact?.certainty === 'denied' ? 'denied' : tags.T4.trust };
  const project = [];
  if (fact && fact.factId) project.push({ target: 'memory', targetId: fact.factId });
  if (subject === 'other') {
    const persons = tags.T2 && Array.isArray(tags.T2.value) ? tags.T2.value : [];
    for (const p of persons) { if (p && p.name) project.push({ target: 'relation', targetId: p.name }); }
  }
  project.push({ target: 'insight', targetId: 'portrait' });
  return recordEvent({
    actor, channel: 'memory', occurredAt: new Date().toISOString(),
    text, tags, depth: depthOf({ hasProjection: project.length > 0, tags, channel: 'memory' }), project,
    // Keep distinct memory sources independently removable even when their tags coincide.
    memoryId: fact?.factId,
  });
}

// ③ taboos POST：fact 改 taboo → 深档事件，supersedes 指向原 memory 事件（定稿：状态转移不是新信息）
export function recordTabooMoved({ actor, fact }) {
  const text = (fact && fact.text) || '';
  const tags = buildTags({ text, when: null, domain: (fact && fact.domain) || null, trust: 'spoken', channel: 'taboo' });
  // supersedes：指向原 memory 事件（自查修正：主题词是原句的一部分，用 LIKE 模糊匹配「文本包含主题词」）
  const db = getDbForSupersede();
  let supersedes = null;
  try {
    const row = db.prepare("SELECT event_id FROM tomorrow_events WHERE actor=? AND channel='memory' AND (text=? OR text LIKE ?) ORDER BY recorded_at DESC LIMIT 1")
      .get(actor, text, '%' + text + '%');
    if (row) supersedes = row.event_id;
  } catch (_) {}
  // 审核修正（③）：taboo 是状态转移恒深档——factId 缺失（suppression 路径）时投影用文本键，不让深度掉档
  const project = fact && fact.factId ? [{ target: 'taboo', targetId: fact.factId }] : (text ? [{ target: 'taboo', targetId: 'suppression:' + text.slice(0, 60) }] : []);
  return recordEvent({
    actor, channel: 'taboo', occurredAt: new Date().toISOString(),
    text, tags, depth: depthOf({ hasProjection: project.length > 0, tags, channel: 'taboo' }), supersedes,
    project,
  });
}

// ④ calendar POST：日历写成功 → 深档事件
export function recordCalendarSaved({ actor, entry }) {
  const text = (entry && (entry.title || entry.text)) || '';
  const when = (entry && (entry.when || entry.startAt || entry.start)) || null;
  const tags = buildTags({ text, when, domain: 'calendar', trust: 'calendar', channel: 'calendar' });
  const project = entry && entry.id ? [{ target: 'calendar', targetId: String(entry.id) }] : [];
  return recordEvent({
    actor, channel: 'calendar', occurredAt: when ? dueOf(when).dueAt : new Date().toISOString(),
    text, tags, depth: depthOf({ hasProjection: project.length > 0, tags, channel: 'calendar' }),
    project,
  });
}

function getDbForSupersede() {
  if (globalThis.__todaySqlite) return globalThis.__todaySqlite;
  const DatabaseSync = process.getBuiltinModule('node:sqlite').DatabaseSync;
  const db = new DatabaseSync(path.join(process.env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'app.sqlite'));
  globalThis.__todaySqlite = db;
  return db;
}

// G5 记忆版本链（施工任务书 §三）：改记忆时旧版本原文写事件，supersedes 指上一条；
// memory.json 照常覆盖（不改现有逻辑，零回归）。forceNew 保证每次修改一条新事件。
export function recordMemoryVersion({ actor, oldFact, newFact }) {
  const text = (oldFact && oldFact.text) || '';
  const tags = buildTags({ text, when: null, domain: (oldFact && oldFact.domain) || null, trust: 'spoken', channel: 'memory', subject: (oldFact && oldFact.subject) || 'self' });
  let supersedes = null;
  try {
    const db = getDbForSupersede();
    const row = db.prepare("SELECT event_id FROM tomorrow_events WHERE actor=? AND channel='memory' AND text=? ORDER BY recorded_at DESC LIMIT 1").get(actor, text);
    if (row) supersedes = row.event_id;
  } catch (_) {}
  return recordEvent({
    actor, channel: 'memory', occurredAt: new Date().toISOString(),
    text, tags, depth: depthOf({ hasProjection: true, tags, channel: 'memory' }), supersedes, forceNew: true,
    project: newFact && newFact.factId ? [{ target: 'memory', targetId: newFact.factId }] : [],
  });
}

// ⑤ relations POST：关系写成功 → 深档事件
export function recordRelationSaved({ actor, edge }) {
  const names = [];
  if (edge && edge.from) names.push(edge.from);
  if (edge && edge.to) names.push(edge.to);
  const text = names.filter((n) => n !== '我' && n !== actor).join('与') || ((edge && edge.note) || '');
  const tags = buildTags({ text, when: null, domain: 'relation', trust: 'spoken', channel: 'relation' });
  // 审核修正（⑤）：edge 无 id 兜底（relations route 传 {from,to}）——投影用 from|to 键，不让深度掉档
  const project = edge && edge.id ? [{ target: 'relation', targetId: edge.id }] : (names.length ? [{ target: 'relation', targetId: names.join('|') }] : []);
  return recordEvent({
    actor, channel: 'relation', occurredAt: new Date().toISOString(),
    text, tags, depth: depthOf({ hasProjection: project.length > 0, tags, channel: 'relation' }),
    project,
  });
}

// ⑥ feedback POST：反馈写成功 → 中档事件（唯一中档入口，施工任务书）
export function recordFeedbackSaved({ actor, fb, allowReplay = true }) {
  if (!fb?.feedbackId) return { ok: false, code: 'invalid_input' };
  const text = (fb && fb.kind === 'rating') ? ('反馈：' + (fb.rating || '') + (Array.isArray(fb.reasons) && fb.reasons.length ? '（' + fb.reasons.join('、') + '）' : '')) : ((fb && fb.emoji) ? ('反应：' + fb.emoji) : '反馈');
  // A rating label describes a control, not a subject the user mentioned.
  const tags = buildTags({ text: '', when: null, domain: null, trust: 'spoken', channel: 'feedback' });
  // The persisted feedback contains normalized scalar fields and arrays. Key order is immaterial.
  const payload = Object.keys(fb).sort().map((key) => [key, fb[key]]);
  const feedbackDigest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const recordedAt = fb.createdAt || undefined;
  return recordFeedbackEvent({
    actor, feedbackId: fb.feedbackId, allowReplay, occurredAt: recordedAt, recordedAt,
    tags: { ...tags, T4: { ...tags.T4, feedbackDigest } },
    text: (fb && fb.comment) || text,
    // 审核修正（⑥）：judgment 投影不参与深度判定（depth.js 明写「任意反馈→mid」；
    // feedbackId 恒生成会让 hasProjection 恒真而误升 deep——唯一中档入口的语义必须保住）
    depth: depthOf({ hasProjection: false, tags, channel: 'feedback' }),
  });
}

// G4 被检索回写（施工任务书 §三）：检索命中写 channel=system、depth=shallow 的「被检索」事件；
// 不回写 memory.json（chat 热路径不抢锁、GET 零写入）。forceNew 保证每次检索一条（索引「最近被用到」查这个）。
export function recordRetrievalEvents({ actor, items }) {
  const ids = (items || []).map((i) => i && i.factId).filter(Boolean);
  if (!ids.length) return { ok: false, skipped: true };
  const text = '检索命中：' + ids.join(',');
  const tags = buildTags({ text: '被检索的记忆', when: null, domain: null, trust: 'system', channel: 'system' });
  return recordEvent({ actor, channel: 'system', occurredAt: new Date().toISOString(), text, tags, depth: depthOf({ hasProjection: false, tags, channel: 'system' }), forceNew: true });
}
