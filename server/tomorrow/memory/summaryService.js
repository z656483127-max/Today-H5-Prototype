// M3 画像「我对你的了解」服务（L3；应用层门面 application/memorySummary.js）（cc 2026-12-08）：读、判新旧、按需后台重写。纯函数见 memory/summary.js。
// 存取复用事实库的 profiles（saveProfile：版本 CAS + 四哈希；kind=memorySummary），不另起存储。
// 新旧口径：
//   stale —— 依据的任何一条事实被改、删、过期或被新说法取代 → 整份不展示（删掉的事不能还挂在画像里），后台重写；
//   behind —— 依据都还在，但之后又多了新事实 → 照常展示，距上次重写超过 10 分钟就后台补写（防每轮都调模型）。
import { createMemoryStore, nightlySourceFingerprint } from '../memory.js';
import { roleComplete, roleConfig } from '../judge/roleModel.js';
import { SUMMARY_PROFILE_ID, PROFILE_SENSITIVE_RE, summarySources as baseSources, summaryPrompt, parseSummary, summaryText } from './summary.js';
import { sensitivityOf } from '../judge/eventDimensions.js';
// 调度内核（AGENT-ROLES §6.3）：画像重写是 memory.profile 作业——与本人的记忆维护/对账同一条记忆车道串行（优先级最低），
// 统一开关（TOMORROW_MEMORY_SUMMARY）/预算/超时（开始执行时起算）/审计。本模块自己的 inflight 只管「记忆页显示正在重写」与退避。
import { runJob } from '../kernel/scheduler.js';

// 用户决定（2026-12-08，v3 §8.1）：高敏（健康、财务/证件、他人隐私）不写进画像——画像每轮常驻发给聊天模型，
// 写画像本身也要外发；这类事实只在他当轮问到时由检索带出。判定沿用 T9 敏感度（judge/eventDimensions.sensitivityOf）。
// P1（用户决定 2026-12-08：按 Today 机制由模型判）：记忆管家标过的以模型标签为准（标签对应的正文没变才算数）；
// 还没标到的新条目先按规则兜底（T9 + 补充词，宁严勿松），等下一次后台维护标上。
export function isSensitiveMemory(f) {
  if (!f) return false;
  if (typeof f.sensitivity === 'string' && f.sensitivityText === f.text) return f.sensitivity !== 'normal';
  return sensitivityOf(f.text, f.domain, f.subject) !== 'normal' || PROFILE_SENSITIVE_RE.test(String(f.text || ''));
}
export function summarySources(facts, now) {
  return baseSources(facts, now).filter((f) => !isSensitiveMemory(f));
}

const REWRITE_GAP_MS = 10 * 60e3;
const inflight = new Map();
const backoff = new Map(); // 上次重写失败/模型没开：10 分钟内不再试，也不再标 updating（免得页面一直显示「正在重写」）

export function summaryEnabled(env = process.env) { return env.TOMORROW_MEMORY_SUMMARY !== '0'; }

export function readSummary(actor, { store = createMemoryStore(), now = Date.now() } = {}) {
  const snap = store.profileSnapshot(actor);
  if (!snap.ok) return snap;
  const { state } = snap;
  const sources = summarySources(state.facts, now);
  const p = (state.profiles || []).find((x) => x.profileId === SUMMARY_PROFILE_ID && x.kind === 'memorySummary');
  if (!p) return { ok: true, state: sources.length ? 'none' : 'empty', sources: sources.length };
  const byId = new Map(sources.map((f) => [f.factId, f]));
  const ids = p.generatedFrom?.sourceIds || [];
  const valid = ids.every((id, i) => { const f = byId.get(id); return f && nightlySourceFingerprint(state, f) === p.generatedFrom.fingerprints[i]; });
  if (!valid) return { ok: true, state: 'stale', updatedAt: p.updatedAt, version: p.version };
  const behind = sources.filter((f) => !ids.includes(f.factId)).length;
  return { ok: true, state: 'fresh', text: p.text, sections: Array.isArray(p.sections) ? p.sections : [], updatedAt: p.updatedAt, version: p.version, behind };
}

export async function refreshSummary(actor, { store = createMemoryStore(), transport = roleComplete('memory_steward', process.env, { task: 'profile' }), now = Date.now(), signal, env = process.env } = {}) {
  if (!summaryEnabled(env)) return { ok: true, skipped: 'disabled' };
  const snap = store.profileSnapshot(actor);
  if (!snap.ok) return snap;
  const sources = summarySources(snap.state.facts, now);
  if (!sources.length) return { ok: true, skipped: 'no_facts' };
  const old = (snap.state.profiles || []).find((x) => x.profileId === SUMMARY_PROFILE_ID);
  const reply = await transport({ messages: summaryPrompt(sources), json: true, temperature: 0, signal });
  if (reply && reply.mocked) return { ok: true, skipped: 'model_not_enabled' };
  if (!reply || reply.ok === false) return { ok: false, code: reply?.code || 'model_unavailable' };
  let value; try { value = JSON.parse(reply.content || '{}'); } catch { return { ok: false, code: 'bad_json' }; }
  const sections = parseSummary(value, sources);
  if (!sections.length) return { ok: false, code: 'empty_summary' };
  // 指纹按写之前读到的事实算：模型写的这段时间里事实变了 → 读的时候自然判 stale，不会把旧内容当新的
  const updatedAt = new Date(now).toISOString();
  return store.saveProfile(actor, {
    actor, profileId: SUMMARY_PROFILE_ID, kind: 'memorySummary', schemaVersion: 'store-profile/1', version: old?.version ?? 0,
    updatedAt, generatedAt: updatedAt, expiresAt: null, state: 'model', text: summaryText(sections), sections,
    generatedFrom: { sourceIds: sources.map((f) => f.factId), fingerprints: sources.map((f) => nightlySourceFingerprint(snap.state, f)) },
  });
}

// 记忆页读画像：需要时在后台重写（同一个人同时只跑一次），这次先返回现状 + updating 标记
export function ensureSummary(actor, { store = createMemoryStore(), now = Date.now(), env = process.env, transport = roleComplete('memory_steward', process.env, { task: 'profile' }), trigger = 'page' } = {}) {
  const r = readSummary(actor, { store, now });
  if (!r.ok || !summaryEnabled(env)) return r;
  const due = r.state === 'none' || r.state === 'stale' || (r.state === 'fresh' && r.behind > 0 && now - Date.parse(r.updatedAt) > REWRITE_GAP_MS);
  if (!due) return r;
  if (!inflight.has(actor) && now - (backoff.get(actor) || -Infinity) < REWRITE_GAP_MS) return r;
  if (!inflight.has(actor)) {
    const job = runJob('memory.profile', { actor, key: 'ensure', trigger, env, timeoutMs: roleConfig('memory_steward', env, { task: 'profile' }).timeoutMs },
      (signal) => refreshSummary(actor, { store, transport, now, env, signal }))
      .then((x) => {
        if (x && x.ok === false) console.warn('[memory] summary rewrite unavailable:', x.code);
        if (!x || x.ok === false || x.skipped) backoff.set(actor, Date.now()); else backoff.delete(actor);
        return x;
      })
      .catch(() => { backoff.set(actor, Date.now()); return null; }).finally(() => { if (inflight.get(actor) === job) inflight.delete(actor); });
    inflight.set(actor, job);
  }
  return { ...r, updating: true };
}

// B4（对齐 Today：画像可改）：他在记忆页纠正了画像 → 等 before（对账）跑完立刻重写，不受 10 分钟间隔和失败退避限制；
// 正在跑的那次排在前面（它读的是纠正前的事实，跑完后这次会覆盖）。
export function rewriteSummaryNow(actor, { before = null, store = createMemoryStore(), env = process.env, transport = roleComplete('memory_steward', process.env, { task: 'profile' }) } = {}) {
  if (!summaryEnabled(env)) return null;
  const prev = inflight.get(actor) || null;
  const job = Promise.all([prev && prev.catch(() => null), before && Promise.resolve(before).catch(() => null)])
    .then(() => runJob('memory.profile', { actor, trigger: 'correct', env, timeoutMs: roleConfig('memory_steward', env, { task: 'profile' }).timeoutMs },
      (signal) => refreshSummary(actor, { store, transport, now: Date.now(), env, signal })))
    .then((x) => {
      if (x && x.ok === false) console.warn('[memory] summary rewrite unavailable:', x.code);
      if (!x || x.ok === false || x.skipped) backoff.set(actor, Date.now()); else backoff.delete(actor);
      return x;
    })
    .catch(() => { backoff.set(actor, Date.now()); return null; })
    .finally(() => { if (inflight.get(actor) === job) inflight.delete(actor); });
  inflight.set(actor, job);
  return job;
}

// 测试用：等某人的后台重写跑完
export function summaryJob(actor) { return inflight.get(actor) || null; }
