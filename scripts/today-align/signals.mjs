#!/usr/bin/env node
// Today-Align v1 · 共享「此刻」信号（只读）。
// 契约（ownership §2 / 总控 §3.1）：
//   await buildTodaySignals(owner='beta05', now=Date.now(), env={dataDir,base,root,authnPath,cookie,fixture})
//   -> { owner, businessDate, now, version, openTasks, dueTasks, todayEvents, weekEvents,
//        eligibleUserFacts, pendingExtract, pendingHold, artifacts, projects, recentTopics,
//        sourceHealth, recentActivity, ... }
// 说明：为同时支持文件快照与只读 HTTP 读口，函数为 async（消费方请 await）。
// 只读：不写 store、不调用写接口、不触发模型。owner 隔离：全部集合由 owner 过滤。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_ROOT, nowMs, toIso, businessDateOf, dayRangeOf, weekRangeOf,
  classifyFact, clip, isLowQualityText, isSystemOrTestText, loadAllowlist,
} from './lib/common.mjs';
import { loadStore, loginBase } from './lib/store.mjs';
import { analyzeTasks, taskView } from './lib/tasks.mjs';
import { annotateSources } from './lib/collect.mjs';

export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next == null || next.startsWith('--')) out[k] = true;
      else { out[k] = next; i += 1; }
    } else out._.push(a);
  }
  return out;
}

function pickOwner(owner, env) {
  return owner || env.TODAY_ALIGN_OWNER || env.owner || 'beta05';
}

// 兼容 A2：若 root 下已有 memory/factKind.js 的 eligibleUserFacts，优先使用；否则用内置分型。
async function eligibleFacts(root, facts) {
  const raw = facts.map((f) => f.raw || f);
  try {
    const p = path.join(root, 'server/tomorrow/memory/factKind.js');
    if (fs.existsSync(p)) {
      const mod = await import(pathToFileURL(p).href);
      if (mod && typeof mod.eligibleUserFacts === 'function') {
        const out = mod.eligibleUserFacts(raw, {});
        const arr = Array.isArray(out) ? out : (out && Array.isArray(out.items) ? out.items : null);
        if (arr) return { list: arr.map((x) => ({ ...x, factKind: x.factKind || x.kind || classifyFact(x) })), source: 'factKind.eligibleUserFacts' };
      }
    }
  } catch { /* fallback to built-in */ }
  return {
    list: raw.filter((f) => classifyFact(f) === 'user_fact' && f.supersededBy !== 'merge'),
    source: 'builtin-classifier',
  };
}

function isQuestionLikeTopic(t) {
  return isLowQualityText(t) || isSystemOrTestText(t);
}

export async function buildTodaySignals(ownerInput = 'beta05', nowInput = Date.now(), env = {}) {
  const root = path.resolve(env.root || DEFAULT_ROOT);
  const now = nowMs(nowInput);
  let cookie = env.cookie || '';
  let baseLogin = null;
  if (env.base && !cookie) {
    baseLogin = await loginBase(String(env.base).replace(/\/+$/, ''), env);
    cookie = baseLogin.cookie || '';
  }
  const store = await loadStore({
    root, owner: pickOwner(ownerInput, env), now, dataDir: env.dataDir || env.STORE_DATA_DIR || null,
    base: env.base || null, authnPath: env.authnPath || null, cookie, fixture: env.fixture || null,
  });
  const day = dayRangeOf(now);
  const week = weekRangeOf(now);
  const analysis = analyzeTasks(store.tasks, now);

  const openTasks = analysis.open.map((t) => taskView(t, analysis));
  const dueTasks = analysis.dueSorted.filter((t) => Number(t.dueAt) < day.end).map((t) => taskView(t, analysis));

  const events = store.events.filter((e) => e.startAt != null);
  const todayEvents = events.filter((e) => e.startAt >= day.start && e.startAt < day.end).sort((a, b) => a.startAt - b.startAt);
  const weekEvents = events.filter((e) => e.startAt >= week.start && e.startAt < week.end).sort((a, b) => a.startAt - b.startAt);

  const eligible = await eligibleFacts(root, store.facts);
  const eligibleUserFacts = eligible.list
    .filter((f) => f.actor === store.owner || !f.actor)
    .filter((f) => classifyFact(f) === 'user_fact' && !isQuestionLikeTopic(f.text))
    .map((f) => ({
      factId: String(f.factId || f.id || ''), text: String(f.text || ''), factKind: f.factKind || 'user_fact',
      topic: f.topic || null, key: f.key || null, type: f.type || 'fact', createdAt: f.createdAt || null,
      updatedAt: f.updatedAt || null, source: f.source || null, provenance: f.provenance || null,
    }));

  const artifacts = [...store.artifacts]
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, 10)
    .map((a) => ({
      hash: a.hash, kind: a.kind, template: a.template, title: a.title, createdAt: a.createdAt,
      taskId: a.taskId, projectId: a.projectId, origin: a.origin,
      gaps: a.gaps, gapsCount: (a.gaps || []).length, sourcesCount: a.sourcesCount,
      sourceManifestCount: (a.sources || []).length,
      sections: (a.sections || []).map((s) => ({ id: s.id, title: s.title, kind: s.kind, sourceRefs: s.sourceRefs })),
    }));

  const projects = store.projects.map((p) => ({
    id: p.id, name: p.name, status: p.status,
    taskCount: analysis.open.filter((t) => t.projectId === p.id).length,
    openTaskCount: analysis.open.filter((t) => t.projectId === p.id).length,
    createdAt: p.createdAt,
  }));

  // 最近话题：来自 eligible 事实的 topic/key（过滤 question/greeting/meta/test/system）；无则空。
  const topicMap = new Map();
  for (const f of store.facts) {
    if (f.supersededBy === 'merge') continue;
    if (classifyFact(f) !== 'user_fact') continue;
    const t = String(f.topic || f.key || '').trim();
    if (!t || isQuestionLikeTopic(t)) continue;
    const cur = topicMap.get(t) || { topic: t, count: 0, lastAt: null, source: 'memory' };
    cur.count += 1;
    const at = f.updatedAt || f.createdAt || null;
    if (at && (!cur.lastAt || String(at) > String(cur.lastAt))) cur.lastAt = at;
    topicMap.set(t, cur);
  }
  const recentTopics = [...topicMap.values()].sort((a, b) => b.count - a.count || String(b.lastAt || '').localeCompare(String(a.lastAt || ''))).slice(0, 10);

  const sourceAnn = annotateSources(store.sources || [], store.collectStatus, now);
  const sourceHealth = {
    dayKey: sourceAnn.dayKey, total: sourceAnn.total, activeSources: sourceAnn.activeSources,
    reservedSources: sourceAnn.reservedSources, todayTotal: sourceAnn.todayTotal,
    distribution: sourceAnn.distribution, mismatches: sourceAnn.mismatches,
    sources: sourceAnn.items.map((s) => ({ id: s.id, name: s.name, kind: s.kind, status: s.status, itemCount: s.itemCount, lastCollectedAt: s.lastCollectedAt, evidence: s.evidence })),
    mode: store.coverage.sources?.mode || (store.sources ? 'loaded' : 'none'),
  };

  // 最近活动：真实任务/日程/产物（过滤 test/seed 任务与测试日程；不把 system/test 当个性化信号）。
  const acts = [];
  for (const t of analysis.nonTestOpen) {
    const title = t.title;
    if (t.createdAt) acts.push({ type: 'task', id: t.id, title, at: t.createdAt, detail: 'created', dueAt: t.dueAt });
    if (t.completedAt) acts.push({ type: 'task', id: t.id, title, at: t.completedAt, detail: 'completed' });
  }
  for (const e of events) {
    if (isQuestionLikeTopic(e.title) || /验收|测试|GA26|回归/.test(e.title)) continue;
    acts.push({ type: 'event', id: e.id, title: e.title, at: new Date(e.startAt).toISOString(), detail: 'scheduled', startAt: e.startAt });
  }
  for (const a of store.artifacts) {
    if (a.createdAt) acts.push({ type: 'artifact', id: a.hash, title: a.title, at: a.createdAt, detail: a.kind || 'artifact' });
  }
  const recentActivity = acts
    .filter((x) => x.at)
    .sort((a, b) => Date.parse(String(b.at)) - Date.parse(String(a.at)))
    .slice(0, 15);

  const signals = {
    schemaVersion: 'today-signals-v1',
    owner: store.owner,
    ownerAlias: store.ownerAlias || null,
    businessDate: day.businessDate,
    timeZone: 'Asia/Shanghai',
    now: toIso(now),
    nowMs: now,
    version: store.version,
    versionFull: store.versionFull,
    dataMode: {
      dataDir: store.dataDir, base: store.base, fixture: store.fixtureMode,
      baseErrors: store.baseErrors, loadWarnings: store.loadWarnings,
      eligibleFactsSource: eligible.source,
    },
    openTasks,
    dueTasks,
    todayEvents: todayEvents.map((e) => ({ id: e.id, title: e.title, startAt: new Date(e.startAt).toISOString(), endAt: e.endAt != null ? new Date(e.endAt).toISOString() : null, allDay: e.allDay, location: e.location })),
    weekEvents: weekEvents.map((e) => ({ id: e.id, title: e.title, startAt: new Date(e.startAt).toISOString(), endAt: e.endAt != null ? new Date(e.endAt).toISOString() : null, allDay: e.allDay, location: e.location })),
    eligibleUserFacts,
    pendingExtract: store.pending.map((p) => ({ id: p.id, text: p.text, type: p.type || null, holdReason: p.holdReason || '', at: p.at || p.createdAt || null })),
    pendingHold: store.held.map((p) => ({ id: p.id, text: p.text, type: p.type || null, holdReason: p.holdReason || 'held', at: p.at || p.createdAt || null })),
    artifacts,
    projects,
    recentTopics,
    sourceHealth,
    recentActivity,
    taskHygiene: {
      open: analysis.openCount,
      testOrSeed: analysis.testTasks.length,
      duplicateGroups: analysis.duplicateGroups.map((g) => ({ key: g.key, title: g.title, taskIds: g.taskIds, conflict: g.conflict })),
      conflictGroups: analysis.conflictGroups.map((g) => ({ key: g.key, title: g.title, taskIds: g.taskIds, dueAts: g.dueAts })),
      overdueCount: analysis.overdueCount,
    },
    factsHygiene: {
      total: store.facts.length,
      eligible: eligibleUserFacts.length,
      excludedSystemOutcome: store.facts.filter((f) => classifyFact(f) === 'system_outcome').length,
      excludedMetaTest: store.facts.filter((f) => classifyFact(f) === 'meta_test').length,
    },
  };
  return signals;
}

// ---- CLI ----
async function main() {
  const args = parseArgs();
  const env = {
    root: args.root, dataDir: args.data || process.env.TODAY_ALIGN_DATA || process.env.STORE_DATA_DIR || null,
    base: args.base || process.env.TODAY_ALIGN_BASE || null, authnPath: args.authn || null,
  };
  if (!env.dataDir && !env.base) {
    // 默认只读 a1 before 快照（若存在）；否则报错提示 --data/--base。
    const guess = ['D:/r3tmp/run7/a1-before-data', 'D:/r3tmp/run7/after-data'];
    const found = guess.find((p) => fs.existsSync(path.join(p, 'app.sqlite')));
    if (found) env.dataDir = found; else { console.error('signals: 需要 --data <STORE_DATA_DIR> 或 --base <url>'); process.exit(2); }
  }
  if (args.now) env.now = args.now;
  const owner = args.owner || 'beta05';
  const out = await buildTodaySignals(owner, args.now || Date.now(), env);
  if (args.out) {
    fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
    fs.writeFileSync(args.out, JSON.stringify(out, null, 2) + '\n');
    console.error(`signals: wrote ${args.out} (owner=${out.owner}, version=${out.version})`);
  } else {
    console.log(JSON.stringify(out, null, 2));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => { console.error('signals failed:', e && e.stack || e); process.exit(1); });
}
