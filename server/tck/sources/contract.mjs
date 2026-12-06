// TCK 信息源契约（预留，cc 2026-12-06）【L4 采集刀】——新信息源（日历/邮件/网盘/通讯录/提醒事项/Notion/Slack…）
// 后期接入时只写"取数"，形状、开关、校验、失败留痕都在这里定死，选题/写卡/存储零改动。
//
// 对齐 Today 标准（docs/research/today-spec-module/11_L5b_API契约与数据模型.md）：
//   - 连接器清单 = Today 的 connectorId（§7.2 / §10.3），绑定状态 = active | reauthorization_required | disconnected；
//   - 素材（fact）对齐 Today 事件对象（§5.1）的核心字段：occurredAt（发生时间）/ freshUntil（新鲜度截止，过期不进）/
//     fact 原文（这里叫 text）/ evidences[{statement, source}]（证据）/ identityKey（去重键，同一件事多次同步只算一条）；
//   - 采集运行留痕 sourceRuns（每源 ok/count/error/ms，另加 dropped = 校验不过被丢弃的条数）。
//
// 一个信息源 = { name, enabled(env), collect({actor, now, limit, env, stores}) → fact[] }（与既有 3 源同形）。
// 连接器源用 connectorSource() 生成：默认关（TCK_SOURCE_<ID>=1 且注入了 fetcher 才开），未连接/需重新授权时不读、记 skipped。
import { createHash } from 'node:crypto';

// Today 连接器 ID（照抄枚举，不自造）。
export const CONNECTOR_IDS = Object.freeze([
  'gmail', 'google_calendar', 'google_drive', 'google_contacts',
  'apple_calendar', 'android_calendar', 'apple_reminders', 'apple_health',
  'notion', 'slack', 'file_system_macos',
]);
export const CONNECTOR_STATUS = Object.freeze(['active', 'reauthorization_required', 'disconnected']);
// 素材 kind：既有 4 种 + 连接器常见 6 种（选题 prompt 按 kind 区分来源性质）。
export const FACT_KINDS = Object.freeze([
  'qa', 'qa_answer', 'memory', 'task',
  'event', 'email', 'document', 'contact', 'reminder', 'message',
]);
// 素材上给模型看的来源前缀（连接器素材进选题时按此标注，与"用户：/助手："同一机制）。
export const KIND_LABEL = Object.freeze({ event: '日程', email: '邮件', document: '文档', contact: '联系人', reminder: '提醒事项', message: '消息' });

// 素材标签（分类刀）：四轴照抄 server/tomorrow/judge/classify/index.js 的 AXES（采集刀 L4 不跨级依赖判断层 L2，
// 故抄一份；contract.test 断言两边逐字一致）。每轴允许 'unknown'；by = rule（规则打）| model（labelProducer 打）。
export const LABEL_AXES = Object.freeze({
  domain: Object.freeze(['work', 'life', 'health', 'projects', 'people']),
  kind: Object.freeze(['weather', 'brief', 'news', 'market', 'health', 'task', 'memory', 'insight']),
  intent: Object.freeze(['inform', 'act', 'decide', 'record']),
  urgency: Object.freeze(['now', 'today', 'week', 'later']),
});
export const LABEL_BY = Object.freeze(['rule', 'model']);

/** 规整标签：非法/缺失 → 'unknown'；by 缺省 rule。全 unknown 返回 null（不挂空标签）。 */
export function normalizeLabels(labels, by = 'rule') {
  if (!labels || typeof labels !== 'object') return null;
  const out = {};
  for (const [axis, values] of Object.entries(LABEL_AXES)) out[axis] = values.includes(labels[axis]) ? labels[axis] : 'unknown';
  if (Object.values(out).every((v) => v === 'unknown')) return null;
  out.by = LABEL_BY.includes(labels.by) ? labels.by : by;
  return out;
}

/**
 * 规则标签（零模型调用，只打有确定依据的轴，其余 unknown 留给 labelProducer）：
 *   task → kind task / intent act；memory → kind memory / intent record；qa_answer → intent inform；
 *   meta.domain 合法则用；meta.dueAt 有 → 按 now 算 urgency（2 小时内/刚过期一天内 now，当天 today，7 天内 week，更远 later）。
 *   过期超过一天不再一律算 now（cc 2026-12-06：三周前的面试至今被标「现在就要办」）——还急不急要看是什么事，
 *   规则这里说不准就留 unknown，由任务显著度（server/tomorrow/taskSalience.js）或模型标签给。
 * 不按文字猜（"明天""报价"这类留给模型），宁可 unknown。
 */
export function ruleLabels(fact, { now = Date.now(), dayEnd = null } = {}) {
  if (!fact || typeof fact !== 'object') return null;
  const l = {};
  if (fact.kind === 'task') { l.kind = 'task'; l.intent = 'act'; }
  else if (fact.kind === 'memory') { l.kind = 'memory'; l.intent = 'record'; }
  else if (fact.kind === 'qa_answer') l.intent = 'inform';
  if (LABEL_AXES.domain.includes(fact.meta?.domain)) l.domain = fact.meta.domain;
  const due = Date.parse(fact.meta?.dueAt ?? '');
  if (Number.isFinite(due)) {
    const left = due - Number(now);
    if (left >= -24 * 3600e3) l.urgency = left <= 2 * 3600e3 ? 'now' : (dayEnd != null ? due <= dayEnd : left <= 24 * 3600e3) ? 'today' : left <= 7 * 86400e3 ? 'week' : 'later';
  }
  return normalizeLabels(l, 'rule');
}

export const FACT_LIMITS = Object.freeze({ id: 512, text: 2000, evidence: 8, statement: 1000, identityKey: 512 });

const isoOk = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));

/**
 * 校验并规整一条素材。返回 { ok:true, fact } | { ok:false, reason }。
 * 必填：id（≤512，全局唯一，建议 "<source>:<外部 id>"）、source、kind（FACT_KINDS）、text（非空）、occurredAt（ISO）。
 * 可选：freshUntil（ISO，早于 now 则判过期）、evidences、identityKey（缺省按 source+text 哈希）、ref、meta。
 */
export function validateFact(fact, { now = Date.now() } = {}) {
  if (!fact || typeof fact !== 'object') return { ok: false, reason: 'not_object' };
  const { id, source, kind, text, occurredAt } = fact;
  if (typeof id !== 'string' || !id.trim() || id.length > FACT_LIMITS.id) return { ok: false, reason: 'bad_id' };
  if (typeof source !== 'string' || !source.trim()) return { ok: false, reason: 'bad_source' };
  if (!FACT_KINDS.includes(kind)) return { ok: false, reason: 'bad_kind' };
  if (typeof text !== 'string' || !text.trim()) return { ok: false, reason: 'empty_text' };
  if (!isoOk(occurredAt)) return { ok: false, reason: 'bad_occurred_at' };
  if (fact.freshUntil != null) {
    if (!isoOk(fact.freshUntil)) return { ok: false, reason: 'bad_fresh_until' };
    if (Date.parse(fact.freshUntil) < Number(now)) return { ok: false, reason: 'stale' };
  }
  const evidences = Array.isArray(fact.evidences)
    ? fact.evidences.filter((e) => e && typeof e.statement === 'string' && e.statement.trim()).slice(0, FACT_LIMITS.evidence)
      .map((e) => ({ statement: e.statement.slice(0, FACT_LIMITS.statement), source: String(e.source ?? source).slice(0, 128) }))
    : [];
  const identityKey = typeof fact.identityKey === 'string' && fact.identityKey.trim()
    ? fact.identityKey.slice(0, FACT_LIMITS.identityKey)
    : source + ':' + createHash('sha256').update(text.trim()).digest('hex').slice(0, 24);
  return {
    ok: true,
    fact: {
      id, source, kind, text: text.slice(0, FACT_LIMITS.text), occurredAt,
      ...(fact.freshUntil != null ? { freshUntil: fact.freshUntil } : {}),
      ...(evidences.length ? { evidences } : {}),
      identityKey,
      ...(fact.ref && typeof fact.ref === 'object' ? { ref: fact.ref } : {}),
      ...(fact.meta && typeof fact.meta === 'object' ? { meta: fact.meta } : {}),
      ...(normalizeLabels(fact.labels) ? { labels: normalizeLabels(fact.labels) } : {}),
    },
  };
}

/** 一批素材：校验 + 按 identityKey 去重（保留发生时间最新的一条）。返回 { facts, dropped:{reason:count} }。 */
export function normalizeFacts(list, { now = Date.now() } = {}) {
  const dropped = {};
  const byKey = new Map();
  for (const raw of Array.isArray(list) ? list : []) {
    const r = validateFact(raw, { now });
    if (!r.ok) { dropped[r.reason] = (dropped[r.reason] || 0) + 1; continue; }
    const prev = byKey.get(r.fact.identityKey);
    if (prev) dropped.duplicate = (dropped.duplicate || 0) + 1;
    if (!prev || Date.parse(r.fact.occurredAt) > Date.parse(prev.occurredAt)) byKey.set(r.fact.identityKey, r.fact);
  }
  return { facts: [...byKey.values()], dropped };
}

export const connectorFlag = (connectorId) => 'TCK_SOURCE_' + String(connectorId).toUpperCase();

// 通用开关族前缀（连接器与本地新源共用，⑦ 今天卡片补信息源 2026-12-06）：
// TCK_SOURCE_<NAME>=1 才进采集；env-registry patterns 已按前缀登记（默认关）。
export const sourceFlag = (name) => 'TCK_SOURCE_' + String(name).toUpperCase();

/**
 * 连接器源工厂（预留）。deps：
 *   - fetch({actor, now, limit, env}) → raw fact[]（后期接入时实现：调连接器 API、映射成素材形状）；
 *   - status({actor, env}) → 'active' | 'reauthorization_required' | 'disconnected'（缺省 disconnected）。
 * 开关：env[TCK_SOURCE_<ID>] === '1' 且注入了 fetch 才 enabled；未连接/需重新授权 → 返回 [] 并在 collect 上标 skippedReason。
 * 产出统一过 normalizeFacts（校验/过期/去重），source 强制为 connectorId，id 强制带 "<connectorId>:" 前缀。
 */
export function connectorSource(connectorId, deps = {}) {
  if (!CONNECTOR_IDS.includes(connectorId)) throw new TypeError('connectorSource: 未知连接器 ' + connectorId);
  const flag = connectorFlag(connectorId);
  return {
    name: connectorId,
    connector: true,
    enabled: (env = process.env) => env[flag] === '1' && typeof deps.fetch === 'function',
    async collect({ actor, now = new Date(), limit = 50, env = process.env } = {}) {
      const status = typeof deps.status === 'function' ? await deps.status({ actor, env }) : 'disconnected';
      if (status !== 'active') return Object.assign([], { skippedReason: CONNECTOR_STATUS.includes(status) ? status : 'disconnected' });
      const raw = await deps.fetch({ actor, now, limit, env });
      const prefixed = (Array.isArray(raw) ? raw : []).map((f) => (f && typeof f === 'object'
        ? { ...f, source: connectorId, id: String(f.id ?? '').startsWith(connectorId + ':') ? f.id : connectorId + ':' + (f.id ?? '') }
        : f));
      const { facts, dropped } = normalizeFacts(prefixed, { now: now instanceof Date ? now.getTime() : Number(now) || Date.now() });
      return Object.assign(facts.slice(0, limit), { dropped });
    },
  };
}
