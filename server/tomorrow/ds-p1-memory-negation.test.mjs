// ds-p1-memory-negation.test.mjs —— P1 记忆否定（DSH 冻结反例 · TDD 红灯）
// 基线：c278c1c（全量 1795 绿；23 组冻结反例 210/210 绿）。
// 用途：TDD 红灯——Codex 全局复盘（全局复盘-ed57a2a/全局复盘-结论与修复顺序.md 第 9 行）确认的 P1 缺陷
//       「一条事实已被否定，可采信列表为 0，显式选中旧事实或否定条目仍能生成计划并引用该文本；
//        单独在两条同主题事实中否定一条，事实回溯仍把它列作来源」在当前代码可复现 →
//       本文件 1/2/5 组应红；Codex 按本文件头契约修复后，同一命令应全绿。
//       本文件只冻结验收口径：只写测试，不改产品代码、不改 package.json、不写仓库 data/。
//
// 【缺陷定位（只读确认 @c278c1c，实测复现）】
//   否定在存储里有两种形态：
//     · 同 factId 更正为 certainty='denied'（version+1）——旧引用已因版本变化被
//       resolveMemoryRefs 的 CAS 检查（memoryContext.js:18）拒绝，非本文件主攻面；
//     · 同文独立 denied 条目（新 factId，certainty='denied'）——正向事实 version 不变、
//       currentAffirmedFacts 判可采信为 0，但 resolveMemoryRefs（memoryContext.js:13）不校验 certainty：
//       引用正向事实或直接引用否定条目都 ok:true，被否定文本随 withMemoryDraft 进入 memoryContext，
//       经 server/tomorrow/runService.js:42/191 acceptRun/confirmRun 与 store/planDrafts.js:65 resolveRunDraft
//       带入计划并确认（已受理 Run 的 readbackRun 也在否定后复活该文本）——本文件主攻面。
//   · app/api/tomorrow/insights/route.js:17-41 loadMemoryFactsOnce 只过滤 actor/scope/active，
//     不过滤 certainty —— 被否定事实仍进入 buildFactRetrospective 并作为「来源」输出。
//
// 【目标行为（契约）——记忆否定后（certainty=0 / negated 标记）】
//   a) 计划生成（plan）不得引用其文本：resolveMemoryRefs / resolveRunDraft 对「已否定文本」的引用
//      （直接引用 denied 条目、或引用被同文 denied 压制的旧事实）显式失败（ok:false + status 409），
//      memoryContext 中绝不出现被否定原文；acceptRun（预览）不得创建 Run，
//      已受理 Run 的 confirmRun/readbackRun（确认/读回）不得复活被否定文本、不得落任务。
//   b) 事实回溯（insights）不得把它列出来源：GET /api/tomorrow/insights 的 items[].sources
//      不含被否定记忆的 factId 与原文；其余有效来源保留。
//   c) 已确认任务的旧引用不复活（否定后不新增引用）。
//   d) 否定后 list 可采信数为 0：currentAffirmedFacts(list(...).items) 不含被否定文本；
//      未否定记忆不受影响（对照组）。
//
// 【冻结反例断言（6 组：1/2/5 应红、3/4/6 应绿，基线 c278c1c）】
//   1) 否定后旧引用不进计划（红）：正向事实被同文 denied 压制后，引用正向事实与直接引用否定条目
//      都必须显式 409；acceptRun 不创建 Run；被否定文本不进 memoryContext。
//   2) 否定后事实回溯不列来源（红）：同主题 已确认+已否定 两条记忆经 insights 路由，
//      输出 sources 不含被否定 factId/原文，同主题有效来源保留。
//   3) 否定后 list 可采信数为 0（现在应绿）：currentAffirmedFacts 不含被否定文本；对照组记忆仍可采信。
//   4) 未否定记忆不受影响（绿）：对照组记忆仍可被引用进入计划，memoryContext 含其文本。
//   5) 已受理任务旧引用不复活（红）：acceptRun 成功后新增同文 denied 条目，readbackRun/confirmRun
//      显式失败、不落任务、输出不携带被否定文本。
//   6) 回归护栏（现在应绿）：currentAffirmedFacts 既有导出与语义不变（denied 同文压制不受本契约破坏）。
//
// 现状预测（@c278c1c 实测）：1/2/5 红（resolveMemoryRefs 不校验 certainty、insights 不过滤 denied、
//                       readback/confirm 复活旧引用），3/4/6 绿 → 3 红 3 绿。
// 运行（仓库根）：node --test server/tomorrow/ds-p1-memory-negation.test.mjs
// 接绿要求（Codex）：修复后把本文件挂进 package.json 的测试列表（本文件不改 package.json）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-p1-neg-'));

// ---------------- 隔离环境：必须在动态 import 产品模块之前设置（本文件不写仓库 data/） ----------------
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK = '1';
process.env.SCHEDULER_ENABLED = '0';
process.env.P5_SESSION_SECRET = 'ds-p1-negation-secret';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });
// store/sqlite.js 的迁移目录按 process.cwd() 解析：要求从仓库根执行 node --test（同 routes-insight 夹具）
if (process.cwd() !== ROOT) process.chdir(ROOT);

// ---------------- next/server 与 @/ 别名解析（同 routes-insight.test.mjs 夹具） ----------------
if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

// ---------------- 产品模块（env 就绪后再 import） ----------------
const { store } = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'index.js')).href);
const { ensureSqlite } = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'sqlite.js')).href);
const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const { createMemoryStore, currentAffirmedFacts } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'memory.js')).href);
const { normalizeMemoryRefs, resolveMemoryRefs, withMemoryDraft } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'memoryContext.js')).href);
const { resolveRunDraft } = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'planDrafts.js')).href);
const { acceptRun, confirmRun, readbackRun } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'runService.js')).href);
const insightsRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'insights', 'route.js')).href);

ensureSqlite(); // 触发迁移（run/task 表）

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch (_) { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

// ---------------- 通用助手 ----------------
const preview = (value, max = 400) => {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > max ? text.slice(0, max) + '…' : text;
  } catch (_) {
    return String(value);
  }
};

const ACTOR = 'ds-p1-neg-actor';

let seq = 0;
// 计划路径夹具：正向事实（confirmed）+ 可选同文独立 denied 条目（否定形态二：新 factId、version 不变）
function planSetup({ factText = 'P1-NEG-对照组记忆·不受否定影响', deny = false } = {}) {
  seq += 1;
  const memoryStore = createMemoryStore({ filePath: path.join(dir, 'plan-m-' + seq + '.json') });
  const positive = memoryStore.save(ACTOR, { text: factText, scope: 'global', certainty: 'confirmed' }).fact;
  const denial = deny
    ? memoryStore.save(ACTOR, { text: factText, scope: 'global', certainty: 'denied' }).fact
    : null;
  return {
    memoryStore,
    positive,
    denial,
    positiveRefs: [{ factId: positive.factId, version: positive.version }],
    deniedRefs: denial ? [{ factId: denial.factId, version: denial.version }] : [],
    operationId: 'op-p1-neg-' + seq + '-' + Math.random().toString(36).slice(2, 8),
    text: '明天上午整理方案',
  };
}

// 伪任务存储：只暴露 acceptRun/readbackRun/confirmRun 触及的 runs 面（记忆层用真实 JSON store）
function fakeTaskStore() {
  const rows = new Map();
  return {
    runs: {
      create(input) {
        if (rows.has(input.id)) return { ok: true, id: input.id, created: false };
        const run = { ...input, memoryRefs: input.memoryRefs || [] };
        rows.set(input.id, run);
        return { ok: true, id: input.id, created: true };
      },
      get(id) { return rows.get(id) || null; },
      getByOperation(operationId) { return [...rows.values()].find((r) => r.operationId === operationId) || null; },
    },
  };
}

// insights 路由夹具：为 demo-operator 造一条已保存成果的 plan 任务（含 result）
const TOKEN = auth.issueSession('demo-operator');
const mkRequest = (url, token = TOKEN) => new Request('http://local' + url, {
  method: 'GET',
  headers: token ? { 'x-p5-session': token } : {},
});
const callRoute = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
function seedPlanTask(topic) {
  const id = 'plan-p1neg-' + Math.random().toString(36).slice(2, 10);
  store.tasks.create({ id, name: topic, description: topic, status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'] });
  const claimed = store.tasks.claimQueued({ taskId: id, now: Date.now(), leaseMs: 60000, workerId: 'p1-neg-w' });
  assert.ok(claimed, '夹具：claimQueued 应认领任务');
  const result = { title: topic, items: [{ what: topic }], uncertainties: [], evidence: { sourceText: topic, quotes: [topic], refs: ['item:0'] }, runId: 'run-p1neg', sourceText: topic };
  const finished = store.tasks.finishRun({ taskId: id, leaseToken: claimed.lease_token, status: 'succeeded', result, now: Date.now() });
  assert.equal(finished.ok, true, '夹具：finishRun 应成功');
  return store.tasks.get(id);
}

// ==================================================================================
// 1) 否定后旧引用不进计划（现在应红：resolveMemoryRefs 不校验 certainty）
// ==================================================================================
test('P1-NEG-1 否定后旧引用不进计划：正向事实被同文 denied 压制后，正/反引用都显式 409，不创建 Run', () => {
  const x = planSetup({ factText: 'P1-NEG-被否定文本·不应进入计划', deny: true });

  // a) 直接引用否定条目：应显式失败，不得把 denied 事实带出
  const deniedEntry = resolveMemoryRefs(ACTOR, x.deniedRefs, x.memoryStore);
  assert.equal(deniedEntry.ok, false,
    '❌ 缺陷：resolveMemoryRefs 仍解析否定条目（ok:true）。契约：直接引用否定条目必须显式失败（ok:false），实际=' + preview(deniedEntry));
  assert.equal(deniedEntry.status, 409,
    '❌ 缺陷：否定条目引用未按 409 拒绝（与已删除/已更正同口径），实际=' + preview(deniedEntry.status));

  // b) 显式选中旧事实（正向 factId，version 未变）：同文已被 denied 压制 → 也应显式失败
  const oldFact = resolveMemoryRefs(ACTOR, x.positiveRefs, x.memoryStore);
  assert.equal(oldFact.ok, false,
    '❌ 缺陷：显式选中旧事实仍解析成功并引用被否定文本。契约：可采信为 0 的旧事实不得进入计划，实际=' + preview(oldFact));
  assert.equal(oldFact.status, 409, '❌ 被同文 denied 压制的旧事实引用应 409，实际=' + preview(oldFact.status));

  // 计划上下文里绝不出现被否定原文（若实现选择「剔除后放行」，memoryContext 也绝不能携带原文）
  const draftBase = { title: '草稿', items: [{ what: '事项', when: null, sourceQuote: '事项', confirmNeeded: false, note: null }], uncertainties: [], evidence: { sourceText: '事项', quotes: ['事项'], refs: ['item:0'] }, mode: 'rule', schemaVersion: 'run-draft-v1' };
  const normalizedDenied = normalizeMemoryRefs(x.deniedRefs);
  const contextDenied = resolveRunDraft(ACTOR, normalizedDenied, x.memoryStore);
  assert.equal(contextDenied.ok, false,
    '❌ 缺陷：resolveRunDraft 仍把否定条目带进草案上下文。契约：否定后不复活，实际=' + preview(contextDenied));
  const normalizedOld = normalizeMemoryRefs(x.positiveRefs);
  const contextOld = resolveRunDraft(ACTOR, normalizedOld, x.memoryStore);
  assert.equal(contextOld.ok, false,
    '❌ 缺陷：resolveRunDraft 仍把被压制的旧事实带进草案上下文，实际=' + preview(contextOld));
  const withDenied = withMemoryDraft(draftBase, [{ factId: x.denial.factId, version: x.denial.version, text: x.denial.text, source: null, certainty: 'denied' }]);
  assert.equal(JSON.stringify(withDenied).includes(x.denial.text), false,
    '❌ 缺陷：被否定文本进入 memoryContext（withMemoryDraft 未过滤 denied），实际=' + preview(withDenied.memoryContext));

  // c) 受理层：引用否定条目或旧事实 → 均不创建 Run
  for (const refs of [x.deniedRefs, x.positiveRefs]) {
    const taskStore = fakeTaskStore();
    const accepted = acceptRun(taskStore, { text: x.text, operationId: x.operationId, actor: ACTOR, memoryRefs: refs, memoryStore: x.memoryStore });
    assert.equal(accepted.ok, false,
      '❌ 缺陷：acceptRun 引用被否定记忆仍受理（ok:true）。契约：否定后旧引用不得生成计划，实际=' + preview({ status: accepted.status, error: accepted.error }));
    assert.equal(accepted.status, 409, '❌ acceptRun 对被否定引用应 409，实际=' + preview(accepted.status));
    assert.equal(taskStore.runs.getByOperation(x.operationId), null, '❌ 被否定引用的受理不得创建 Run');
  }
});

// ==================================================================================
// 2) 否定后事实回溯不列来源（现在应红：insights 路由不过滤 denied）
// ==================================================================================
test('P1-NEG-2 否定后事实回溯不列被否定来源；同主题有效来源保留', async () => {
  // Codex 复现口径：两条同主题事实中否定一条（同文独立 denied 条目，factId 不同）
  const topic = 'P1-NEG-同主题事实回溯';
  seedPlanTask(topic);
  const memStore = createMemoryStore({ filePath: process.env.TOMORROW_MEMORY_PATH });
  const confirmed = memStore.save('demo-operator', { text: topic, scope: 'global', certainty: 'confirmed', source: '对照有效来源' });
  assert.equal(confirmed.ok, true, '夹具：已确认记忆应保存成功，实际=' + preview(confirmed));
  const denied = memStore.save('demo-operator', { text: topic, scope: 'global', certainty: 'denied', source: '被否定来源' });
  assert.equal(denied.ok, true, '夹具：否定记忆应保存成功，实际=' + preview(denied));

  const r = await callRoute(await insightsRoute.GET(mkRequest('/api/tomorrow/insights')));
  assert.equal(r.status, 200, '夹具：insights 应 200，实际=' + preview(r.status) + ' ' + preview(r.body));
  assert.equal(r.body.object, 'list');
  const items = Array.isArray(r.body.items) ? r.body.items : [];
  const sources = items.flatMap((item) => (Array.isArray(item.sources) ? item.sources : []));

  // 被否定记忆不得作为来源列出（factId 不出现；该 factId 即被否定的那条同主题事实）
  const deniedIds = sources.filter((s) => s.type === 'memory' && s.id === denied.fact.factId);
  assert.equal(deniedIds.length, 0,
    '❌ 缺陷：事实回溯仍把被否定记忆列为来源（factId=' + denied.fact.factId + '）。契约：否定后回溯不得列出该来源，实际来源=' + preview(sources));

  // 同主题有效来源保留：任务来源 + 已确认记忆来源仍可溯；被否定来源不得在该主题内
  const topicItem = items.find((item) => String(item.topic).includes(topic));
  assert.ok(topicItem, '夹具：同主题任务+已确认记忆应产出回溯条目，实际=' + preview(r.body));
  assert.equal(topicItem.sources.some((s) => s.type === 'task'), true, '同主题任务来源应保留（其余有效来源不因否定被误删），实际=' + preview(topicItem.sources));
  assert.equal(topicItem.sources.some((s) => s.type === 'memory' && s.id === confirmed.fact.factId), true, '同主题已确认记忆来源应保留，实际=' + preview(topicItem.sources));
  assert.equal(topicItem.sources.some((s) => s.type === 'memory' && s.id === denied.fact.factId), false,
    '❌ 缺陷：被否定记忆仍在该主题的来源列表里，实际=' + preview(topicItem.sources));
});

// ==================================================================================
// 3) 否定后 list 可采信数为 0（现在应绿：currentAffirmedFacts 既有语义）
// ==================================================================================
test('P1-NEG-3 否定后 list 可采信数为 0；对照组记忆仍可采信', () => {
  const memoryStore = createMemoryStore({ filePath: path.join(dir, 'cred-m-' + (++seq) + '.json') });
  const positive = memoryStore.save(ACTOR, { text: 'P1-NEG-被否定文本·可采信为零', scope: 'global', certainty: 'confirmed' });
  assert.equal(positive.ok, true, '夹具：正向记忆应保存成功，实际=' + preview(positive));
  const denial = memoryStore.save(ACTOR, { text: 'P1-NEG-被否定文本·可采信为零', scope: 'global', certainty: 'denied' });
  assert.equal(denial.ok, true, '夹具：否定记忆应保存成功，实际=' + preview(denial));
  const control = memoryStore.save(ACTOR, { text: 'P1-NEG-对照记忆·不受否定影响', scope: 'global', certainty: 'confirmed' });
  assert.equal(control.ok, true, '夹具：对照记忆应保存成功，实际=' + preview(control));

  const affirmed = currentAffirmedFacts(memoryStore.list({ actor: ACTOR, scope: 'global' }).items);
  assert.equal(affirmed.some((f) => f.text === 'P1-NEG-被否定文本·可采信为零'), false, '被否定文本不得出现在可采信列表，实际=' + preview(affirmed));
  assert.equal(affirmed.length, 1, '否定后 list 可采信数应为 1（仅对照组），实际=' + preview(affirmed));
  assert.equal(affirmed[0].factId, control.fact.factId, '对照组记忆应保持可采信，实际=' + preview(affirmed[0]));
});

// ==================================================================================
// 4) 未否定记忆不受影响（对照组，现在应绿）
// ==================================================================================
test('P1-NEG-4 未否定记忆不受影响：对照组仍可被引用并进入计划', () => {
  const x = planSetup({ factText: 'P1-NEG-对照组记忆·不受否定影响' });
  const resolved = resolveMemoryRefs(ACTOR, x.positiveRefs, x.memoryStore);
  assert.equal(resolved.ok, true, '对照组引用应成功，实际=' + preview(resolved));
  assert.equal(resolved.facts[0].text, 'P1-NEG-对照组记忆·不受否定影响');
  const taskStore = fakeTaskStore();
  const accepted = acceptRun(taskStore, { text: x.text, operationId: x.operationId, actor: ACTOR, memoryRefs: x.positiveRefs, memoryStore: x.memoryStore });
  assert.equal(accepted.ok, true, '对照组 acceptRun 应成功，实际=' + preview({ status: accepted.status, error: accepted.error }));
  assert.ok(Array.isArray(accepted.draft.memoryContext) && accepted.draft.memoryContext.length === 1,
    '对照组草案应带 1 条 memoryContext，实际=' + preview(accepted.draft.memoryContext));
  assert.equal(accepted.draft.memoryContext[0].text, 'P1-NEG-对照组记忆·不受否定影响', '对照组原文应进入计划上下文');
});

// ==================================================================================
// 5) 已受理任务旧引用不复活（现在应红：读回/确认路径经 resolveRunDraft 且不校验 certainty）
// ==================================================================================
test('P1-NEG-5 已受理任务旧引用不复活：新增同文 denied 后读回/确认不携带被否定文本、任务不落盘', async () => {
  const x = planSetup({ factText: 'P1-NEG-被否定文本·旧引用不得复活' });
  const taskStore = fakeTaskStore();
  const pre = acceptRun(taskStore, { text: x.text, operationId: x.operationId, actor: ACTOR, memoryRefs: x.positiveRefs, memoryStore: x.memoryStore });
  assert.equal(pre.ok, true, '夹具：否定前受理应成功，实际=' + preview(pre));
  // 否定发生在受理之后（确认前）：同文独立 denied 条目（正向事实 version 不变）
  const denial = x.memoryStore.save(ACTOR, { text: 'P1-NEG-被否定文本·旧引用不得复活', scope: 'global', certainty: 'denied' });
  assert.equal(denial.ok, true, '夹具：否定应成功，实际=' + preview(denial));

  const rb = readbackRun(taskStore, { runId: pre.run.id, actor: ACTOR, memoryStore: x.memoryStore });
  assert.equal(rb.ok, false,
    '❌ 缺陷：否定后 readbackRun 仍复活旧引用（ok:true）。契约：否定后不新增引用，实际=' + preview({ status: rb.status, error: rb.error, memoryContext: rb.draft && rb.draft.memoryContext }));
  if (rb.ok) assert.equal(JSON.stringify(rb).includes('P1-NEG-被否定文本·旧引用不得复活'), false, '❌ 读回内容携带被否定原文');

  const cf = await confirmRun(taskStore, { draftVersion: pre.run.draftVersion, runId: pre.run.id, actor: ACTOR, memoryStore: x.memoryStore });
  assert.equal(cf.ok, false,
    '❌ 缺陷：否定后 confirmRun 仍确认并复活被否定文本。契约：确认不得复活，实际=' + preview({ status: cf.status, error: cf.error }));
  assert.notEqual(cf.status, 200, '❌ 否定后确认不得成功');
});

// ==================================================================================
// 6) 回归护栏（现在应绿）：currentAffirmedFacts 既有导出与 denied 同文压制语义不变
// ==================================================================================
test('P1-NEG-6 回归护栏：currentAffirmedFacts 导出与 denied 同文压制语义不变', () => {
  assert.equal(typeof currentAffirmedFacts, 'function', 'currentAffirmedFacts 导出不得丢失');
  const facts = [
    { actor: 'g', scope: 'global', theme: null, taskId: null, subject: 'self', text: '同文', type: 'fact', certainty: 'confirmed', factId: 'f-pos' },
    { actor: 'g', scope: 'global', theme: null, taskId: null, subject: 'self', text: '同文', type: 'fact', certainty: 'denied', factId: 'f-neg' },
    { actor: 'g', scope: 'global', theme: null, taskId: null, subject: 'self', text: '他文', type: 'fact', certainty: 'confirmed', factId: 'f-other' },
  ];
  const affirmed = currentAffirmedFacts(facts);
  assert.deepEqual(affirmed.map((f) => f.factId), ['f-other'], 'denied 同文压制与其余保留语义不变，实际=' + preview(affirmed.map((f) => f.factId)));
});
