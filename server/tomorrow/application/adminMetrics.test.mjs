// 内测看数（最小管理平台 B 线）：chenmo / beta1 两个账号一天的数与手工计数一致；非管理员被拒；缓存头。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loginAccount, provisionAccount } from '../authn/index.js';
import { updateAccountRole, withAuthDatabase } from '../authn/store.js';
import { createCapUsage } from '../runtime/capUsage.js';
import { createRunLedger } from '../runtime/runLedger.js';
import { createTckBundleStore, defaultTckDir } from '../../tck/store/index.mjs';
import { adminMetrics } from './adminMetrics.js';
import { adminRuns } from './runTrace.js';
import { GET as getMetrics } from '../../../app/api/admin/metrics/route.js';

const base = 'https://tomorrow.test';
const password = 'metrics-fixture-password';
const H64 = (ch) => ch.repeat(64);
// 业务日固定 2026-12-10（Asia/Shanghai 12:00），昨天 12-09。
const NOW = Date.parse('2026-12-10T04:00:00Z');
const DAY = '2026-12-10';
const YESTERDAY = '2026-12-09';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-metrics-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { TOMORROW_AUTHN_ENABLED: '1', STORE_DATA_DIR: dir, TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite') };
  return { dir, env };
}

async function seedAccounts(t, env) {
  const chenmo = await provisionAccount({ username: 'chenmo', password }, { env });
  assert.ok(chenmo.ok, JSON.stringify(chenmo));
  const beta1 = await provisionAccount({ username: 'beta1', password }, { env });
  assert.ok(beta1.ok, JSON.stringify(beta1));
  const admin = await provisionAccount({ username: 'opsadmin', password }, { env });
  assert.ok(admin.ok, JSON.stringify(admin));
  withAuthDatabase(env, (db) => updateAccountRole(db, admin.ownerId, 'admin'));
  return { chenmo: chenmo.ownerId, beta1: beta1.ownerId, admin: admin.ownerId };
}

const writeJson = (dir, name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));

// F2 有效互动：任务/文件从 app.sqlite 的 tasks 只读统计（与线上同表）；测试里建最小同构表。
function seedTasks(dir, items) {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'app.sqlite'));
  try {
    db.exec('CREATE TABLE tasks (id TEXT PRIMARY KEY, owner_id TEXT, created_at TEXT, completed_at TEXT, source_kind TEXT, output_files_json TEXT)');
    const ins = db.prepare('INSERT INTO tasks (id, owner_id, created_at, completed_at, source_kind, output_files_json) VALUES (?,?,?,?,?,?)');
    for (const item of items) {
      ins.run(item.id, item.ownerId, item.createdAt, item.completedAt || null, item.sourceKind || null, JSON.stringify(item.outputFiles || []));
    }
  } finally {
    db.close();
  }
}

// 种子数据：每条数字都对应下面的期望值（手工核对基准）。
async function seedData(t, { dir, env }, owners) {
  // 对话轮数：chenmo 12-10 三条用户消息（一条 assistant 不算）、12-09 一条；beta1 12-10 一条。
  writeJson(dir, 'messages.json', {
    version: 1,
    conversations: [
      { actor: owners.chenmo, conversationId: 'main', items: [
        { id: 'm1', role: 'user', text: '早上好', ts: '2026-12-10T01:00:00Z' },
        { id: 'm2', role: 'assistant', text: '早', ts: '2026-12-10T01:00:10Z' },
        { id: 'm3', role: 'user', text: '今天要交方案', ts: '2026-12-10T02:00:00Z' },
        { id: 'm4', role: 'user', text: '下午三点提醒我', ts: '2026-12-10T03:00:00Z' },
        { id: 'm5', role: 'user', text: '昨天那句', ts: '2026-12-09T02:00:00Z' },
      ] },
      { actor: owners.beta1, conversationId: 'main', items: [
        { id: 'b1', role: 'user', text: '在吗', ts: '2026-12-10T01:30:00Z' },
      ] },
    ],
  });

  // 花费：chenmo 12-10 = 0.012 + 0.005 + 0.002 = 0.019；12-09 = 0.001；beta1 12-10 = 0.003。
  writeJson(dir, 'usage.json', {
    version: 1,
    actors: {
      [owners.chenmo]: { events: [
        { kind: 'chat', model: 'flash', inputTokens: 1000, outputTokens: 500, cost: 0.012, at: Date.parse('2026-12-10T01:30:00Z') },
        { kind: 'fetch', requests: 1, cost: 0.005, at: Date.parse('2026-12-10T02:00:00Z') },
        { kind: 'asr', seconds: 0.5, cost: 0.002, at: Date.parse('2026-12-10T02:10:00Z') },
        { kind: 'chat', model: 'flash', inputTokens: 100, outputTokens: 50, cost: 0.001, at: Date.parse('2026-12-09T02:00:00Z') },
      ] },
      [owners.beta1]: { events: [
        { kind: 'chat', model: 'flash', inputTokens: 200, outputTokens: 100, cost: 0.003, at: Date.parse('2026-12-10T01:40:00Z') },
      ] },
    },
  });

  // 记忆直写：chenmo 12-10 两条（source=对话 · 你说的）、12-09 一条；另有一条抽取来源不算直写。
  const fact = (id, actor, source, at, text) => ({ factId: id, actor, text, scope: 'global', theme: null, taskId: null, source,
    provenance: 'user_statement', subject: 'self', certainty: 'stated', type: 'fact', domain: null, expiresAt: null,
    version: 1, createdAt: at, updatedAt: at });
  writeJson(dir, 'memory.json', {
    version: 1,
    facts: [
      fact('f1', owners.chenmo, '对话 · 你说的', '2026-12-10T01:00:02Z', '我养了一只猫'),
      fact('f2', owners.chenmo, '对话 · 你说的', '2026-12-10T02:00:02Z', '我在做产品方案'),
      fact('f3', owners.chenmo, '对话抽取（待确认）', '2026-12-10T02:10:02Z', '他喜欢早起'),
      fact('f4', owners.chenmo, '对话 · 你说的', '2026-12-09T02:00:02Z', '我住杭州'),
    ],
  });

  // 待确认：chenmo 12-10 两条（其中一条命中敏感词「确诊」）、12-09 一条；beta1 12-10 一条。
  writeJson(dir, 'extract-pending.json', {
    version: 1,
    pending: [
      { id: 'p1', actor: owners.chenmo, text: '最近在准备述职', at: '2026-12-10T01:10:00Z' },
      { id: 'p2', actor: owners.chenmo, text: '我最近确诊糖尿病', at: '2026-12-10T02:10:00Z' },
      { id: 'p3', actor: owners.chenmo, text: '昨天去了公园', at: '2026-12-09T02:10:00Z' },
      { id: 'p4', actor: owners.beta1, text: '我喜欢喝美式', at: '2026-12-10T01:50:00Z' },
    ],
  });

  // 卡片反馈 + 运行留痕：chenmo 12-10 两批（model 1 / 3 张，命中 factcheck 打回）；12-09 一批 2 张全 model。
  const tck = createTckBundleStore({ dir: defaultTckDir(env), now: () => NOW });
  const saved = tck.save({ hash: H64('a'), zip: Buffer.from('zip'), ownerId: owners.chenmo, title: '今天的卡', meta: { slot: 'morning' } });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const fb = tck.feedback({ hash: H64('a'), ownerId: owners.chenmo, action: 'useful' });
  assert.equal(fb.ok, true, JSON.stringify(fb));
  const run = (ownerId, at, cards, extra = {}) => tck.logRun({ ownerId, run: { at, slot: 'morning', trigger: 'manual', cards, ...extra } });
  assert.equal(run(owners.chenmo, '2026-12-10T01:00:00Z', [
    { ok: true, basis: 'model' },
    { ok: false, basis: 'rule', errors: ['这些数字在素材里找不到，不许编造：42'] },
  ]).ok, true);
  assert.equal(run(owners.chenmo, '2026-12-10T03:00:00Z', [{ ok: true, basis: 'starter' }]).ok, true);
  assert.equal(run(owners.chenmo, '2026-12-09T01:00:00Z', [{ ok: true, basis: 'model' }, { ok: true, basis: 'model' }]).ok, true);
  assert.equal(run(owners.beta1, '2026-12-10T01:30:00Z', [{ ok: true, basis: 'model' }]).ok, true);

  // 有效互动·卡片：chenmo 12-10 一张「有用」（上面的 useful）+ 一张「点开」；一张「不想看」不算；
  // beta1 12-10 一张「点开」；chenmo 12-09 一张「有用」（直接写 index 造昨天的动作）。
  assert.equal(tck.save({ hash: H64('b'), zip: Buffer.from('zip-b'), ownerId: owners.chenmo, title: '点开卡' }).ok, true);
  assert.equal(tck.feedback({ hash: H64('b'), ownerId: owners.chenmo, action: 'opened' }).ok, true);
  assert.equal(tck.save({ hash: H64('c'), zip: Buffer.from('zip-c'), ownerId: owners.chenmo, title: '不想看卡' }).ok, true);
  assert.equal(tck.feedback({ hash: H64('c'), ownerId: owners.chenmo, action: 'dismiss' }).ok, true);
  assert.equal(tck.save({ hash: H64('e'), zip: Buffer.from('zip-e'), ownerId: owners.beta1, title: 'beta 点开卡' }).ok, true);
  assert.equal(tck.feedback({ hash: H64('e'), ownerId: owners.beta1, action: 'opened' }).ok, true);
  const indexFile = path.join(defaultTckDir(env), 'index.json');
  const tckIndex = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  tckIndex.records.push({
    hash: H64('f'), ownerId: owners.chenmo, cardId: null, title: '昨天的卡',
    createdAt: '2026-12-09T02:00:00Z', dayKey: '2026-12-09',
    feedback: { action: 'useful', at: '2026-12-09T02:05:00Z' },
  });
  fs.writeFileSync(indexFile, JSON.stringify(tckIndex));

  // 有效互动·任务/文件：chenmo 12-10 新建 t1（1 个交付文件）＋ 完成 12-09 建的 t2；
  // 例程自动建的 r1 不算；beta1 12-10 新建 b1（2 个交付文件，去重后 2）。
  seedTasks(dir, [
    { id: 't1', ownerId: owners.chenmo, createdAt: '2026-12-10T01:20:00Z', sourceKind: 'chat',
      outputFiles: [{ url: '/api/generate/v1/artifacts/' + H64('a'), filename: '方案.docx' }] },
    { id: 't2', ownerId: owners.chenmo, createdAt: '2026-12-09T02:00:00Z', completedAt: '2026-12-10T02:50:00Z', sourceKind: 'manual',
      outputFiles: [{ url: '/files/plan.pdf', filename: 'plan.pdf' }] },
    { id: 'r1', ownerId: owners.chenmo, createdAt: '2026-12-10T02:40:00Z', sourceKind: 'routine', outputFiles: [] },
    { id: 'b1', ownerId: owners.beta1, createdAt: '2026-12-10T01:35:00Z', sourceKind: 'chat',
      outputFiles: [{ url: '/files/b1-a.pdf' }, { filename: 'b1-b.txt' }, { url: '/files/b1-a.pdf' }] },
  ]);

  // 底座能力账（第一期）：chenmo 12-10 seek 两次一败、建日历一次；beta1 12-10 seek 一次。
  const capUsage = createCapUsage({ env });
  const rec = (actor, name, day, ok, costYuan) => capUsage.record({ actor, name, day, ok, units: 1, costYuan });
  rec(owners.chenmo, 'seek', DAY, true, 0.01);
  rec(owners.chenmo, 'seek', DAY, false, 0.01);
  rec(owners.chenmo, 'calendar_create', DAY, true, 0);
  rec(owners.beta1, 'seek', DAY, true, 0.002);

  // 底座运行账（第二期）：chenmo 12-10 一次运行 3 步（2 成 1 败）；12-09 一次；beta1 12-10 一次。
  const step = (name, ok, code = null) => ({ name, ok, code, ms: 10, units: 1, costYuan: ok ? 0.01 : 0 });
  const ledger = createRunLedger({ env, now: () => NOW });
  ledger.append({ actor: owners.chenmo, runId: 'turn-1', surface: 'chat', step: step('seek', true) });
  ledger.append({ actor: owners.chenmo, runId: 'turn-1', surface: 'chat', step: step('seek', false, 'capability.failed') });
  ledger.append({ actor: owners.chenmo, runId: 'turn-1', surface: 'chat', step: step('calendar_create', true) });
  ledger.append({ actor: owners.beta1, runId: 'turn-b1', surface: 'chat', step: step('seek', true) });
  // 12-09 的 run 用当天的时间写（运行账按 startedAt/updatedAt 归日）。
  const yesterdayLedger = createRunLedger({ env, now: () => Date.parse('2026-12-09T02:00:00Z') });
  yesterdayLedger.append({ actor: owners.chenmo, runId: 'turn-0', surface: 'chat', step: step('seek', true) });

  // 反馈：chenmo 12-10 一条差评带原话 + 一条好评 + 一条时机「太晚」；12-09 一条时机「合适」。
  writeJson(dir, 'tomorrow-state.authn.json', {
    version: 1,
    feedbacks: [
      { feedbackId: 'fb-1', taskId: null, theme: null, kind: 'rating', actor: owners.chenmo, createdAt: '2026-12-10T02:20:00Z',
        msgId: 'm2', rating: 'down', reasons: ['irrelevant'], comment: '这个提醒太晚了' },
      { feedbackId: 'fb-2', taskId: null, theme: null, kind: 'rating', actor: owners.chenmo, createdAt: '2026-12-10T02:30:00Z',
        msgId: 'm4', rating: 'up', reasons: [] },
    ],
  });
  writeJson(dir, 'timing-feedback.json', {
    version: 1,
    items: [
      { actor: owners.chenmo, targetKind: 'push', targetId: 'push-1', verdict: 'poor', reason: 'too_late',
        deliveredAt: '2026-12-10T02:25:00Z', at: '2026-12-10T02:30:00Z' },
      { actor: owners.chenmo, targetKind: 'push', targetId: 'push-2', verdict: 'well', reason: null,
        deliveredAt: '2026-12-09T02:25:00Z', at: '2026-12-09T02:30:00Z' },
    ],
  });

  // 12-09 的 run（运行账）已在上面用当天时间写入。
  return { tck };
}

function request(pathname, { cookie } = {}) {
  return new Request(base + pathname, { headers: cookie ? { Cookie: cookie } : {} });
}
async function loginCookie(env, username) {
  const result = await loginAccount({ username, password }, { env });
  assert.ok(result.ok, JSON.stringify(result));
  return 'tomorrow_session=' + result.token;
}
const rowOf = (out, username, day) => out.rows.find((r) => r.username === username && r.day === day);

// 独立的「手工数」：直接从原始文件重算（不复用 adminMetrics 的聚合逻辑）。
function handwritten(dir, actors) {
  const messages = JSON.parse(fs.readFileSync(path.join(dir, 'messages.json'), 'utf8'));
  const usage = JSON.parse(fs.readFileSync(path.join(dir, 'usage.json'), 'utf8'));
  const memory = JSON.parse(fs.readFileSync(path.join(dir, 'memory.json'), 'utf8'));
  const tckIndex = JSON.parse(fs.readFileSync(path.join(defaultTckDir({ STORE_DATA_DIR: dir }), 'index.json'), 'utf8'));
  const dayKey = (iso) => {
    const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
    return f.format(new Date(Date.parse(iso)));
  };
  const blank = () => ({ turns: 0, cost: 0, cards: 0, model: 0, cardsUsed: 0, tasks: 0, files: 0, memory: 0 });
  const counter = new Map();
  const curOf = (owner) => {
    const key = owner + '|' + DAY;
    const cur = counter.get(key) || blank();
    counter.set(key, cur);
    return cur;
  };
  const bump = (owner, field) => { curOf(owner)[field] += 1; };
  for (const conv of messages.conversations) for (const item of conv.items) {
    if (item.role === 'user' && dayKey(item.ts) === DAY) bump(conv.actor, 'turns');
  }
  for (const [actor, part] of Object.entries(usage.actors)) for (const ev of part.events) {
    if (dayKey(new Date(ev.at).toISOString()) !== DAY) continue;
    const cur = curOf(actor);
    cur.cost = Math.round((cur.cost + ev.cost) * 1e6) / 1e6;
  }
  for (const runRow of tckIndex.runs || []) {
    if (runRow.ownerId !== actors.chenmo || dayKey(runRow.at) !== DAY) continue;
    const cur = curOf(runRow.ownerId);
    for (const card of runRow.cards || []) { cur.cards += 1; if (card.basis === 'model') cur.model += 1; }
  }
  // 卡片用到：点开 / 有用 / 已处理，按 hash 当日去重；不想看不计。
  const cardSeen = new Set();
  for (const record of tckIndex.records || []) {
    if (record.ownerId !== actors.chenmo) continue;
    const hits = [];
    if (record.opened && record.opened.at) hits.push(record.opened.at);
    if (record.feedback && ['useful', 'done'].includes(record.feedback.action) && record.feedback.at) hits.push(record.feedback.at);
    for (const at of hits) {
      if (dayKey(at) !== DAY) continue;
      const key = record.hash + '|' + DAY;
      if (cardSeen.has(key)) continue;
      cardSeen.add(key);
      bump(record.ownerId, 'cardsUsed');
    }
  }
  // 记忆更新：当天新增/改写、不是待确认候选/夜间推断的事实，按 factId 去重。
  const memSeen = new Set();
  for (const fact of memory.facts || []) {
    if (fact.actor !== actors.chenmo) continue;
    const source = typeof fact.source === 'string' ? fact.source : '';
    if (source.startsWith('nightly:') || fact.provenance === 'nightly_inference' || /待确认/.test(source)) continue;
    if (dayKey(fact.updatedAt || fact.createdAt) !== DAY) continue;
    const key = String(fact.factId || fact.text || '');
    if (memSeen.has(key)) continue;
    memSeen.add(key);
    bump(fact.actor, 'memory');
  }
  // 任务/文件：当天新建（非例程）或标完成，任务按 id 当日去重；文件只算当天新建任务上挂的（按 url/文件名去重）。
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'app.sqlite'), { readOnly: true });
  let tasks = [];
  try {
    tasks = db.prepare('SELECT id, created_at, completed_at, source_kind, output_files_json FROM tasks WHERE owner_id = ?').all(actors.chenmo);
  } finally {
    db.close();
  }
  const taskSeen = new Set();
  const fileSeen = new Set();
  for (const task of tasks) {
    if (dayKey(task.created_at) === DAY && task.source_kind !== 'routine') {
      taskSeen.add(task.id + '|' + DAY);
      for (const file of JSON.parse(task.output_files_json || '[]')) {
        const key = typeof file === 'string' ? file : (file && (file.url || file.href || file.filename || file.name)) || null;
        if (key) fileSeen.add(String(key));
      }
    }
    if (task.completed_at && dayKey(task.completed_at) === DAY) taskSeen.add(task.id + '|' + DAY);
  }
  const cur = curOf(actors.chenmo);
  cur.tasks = taskSeen.size;
  cur.files = fileSeen.size;
  return counter;
}

test('adminMetrics：chenmo / beta1 一天（12-10）的数与手工核对一致', async (t) => {
  const { dir, env } = fixture(t);
  const owners = await seedAccounts(t, env);
  await seedData(t, { dir, env }, owners);
  const out = adminMetrics({
    from: YESTERDAY, to: DAY, env, now: NOW,
    owners: [{ ownerId: owners.chenmo, username: 'chenmo' }, { ownerId: owners.beta1, username: 'beta1' }],
  });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(out.days, [YESTERDAY, DAY]);
  assert.equal(out.rows.length, 4);

  // —— chenmo 12-10（手工基准：3 条用户消息 / 0.019 元 / 2 批 3 张 model 1 张 / 1 条 factcheck 打回）——
  const a = rowOf(out, 'chenmo', DAY);
  assert.equal(a.turns, 3);
  assert.equal(a.cost.yuan, 0.019);
  assert.equal(a.cost.byKind.chat.n, 1);
  assert.equal(a.cost.byKind.fetch.n, 1);
  assert.equal(a.cost.byKind.asr.n, 1);
  assert.deepEqual(a.cards, {
    batches: 2, cards: 3, model: 1, modelRate: 33.3, modelRateLow: true,
    errorsTop: [{ reason: 'factcheck', count: 1 }],
  });
  assert.deepEqual(a.memory, { direct: 2, pending: 2, sensitivePending: 1 });
  assert.deepEqual(a.feedback.card, { useful: 1, dismiss: 1 });
  assert.deepEqual(a.feedback.rating, { up: 1, down: 1 });
  assert.deepEqual(a.feedback.timing, { well: 0, poor: 1 });
  assert.equal(a.feedback.total, 5);
  assert.equal(a.quotes.length, 2);
  assert.ok(a.quotes.some((q) => q.kind === 'rating_comment' && q.text === '这个提醒太晚了'));
  assert.ok(a.quotes.some((q) => q.kind === 'timing_poor' && q.text === '时机不合适：太晚'));
  assert.deepEqual(a.capabilities, [
    { name: 'seek', n: 2, fail: 1, units: 2, costYuan: 0.02 },
    { name: 'calendar_create', n: 1, fail: 0, units: 1, costYuan: 0 },
  ]);
  assert.equal(a.runs.length, 1);
  assert.equal(a.runs[0].runId, 'turn-1');
  assert.equal(a.runs[0].stepCount, 3);
  assert.equal(a.runs[0].ok, 2);
  assert.equal(a.runs[0].fail, 1);
  // 「说做了没做」/ 工具调用事件未落盘：显式 null + notes（不编数）。
  assert.equal(a.claims, null);
  assert.equal(a.tools, null);
  assert.match(out.notes.claims, /chat\.claim/);
  assert.match(out.notes.tools, /tool\.result/);
  // 有效互动：3 轮对话 + 2 张真用到的卡（有用/点开；不想看不计）+ 2 个任务（新建 t1、完成 t2；例程 r1 不计）
  // + 1 个交付文件 + 2 条记忆 = 10 次；¥0.019 ÷ 10 = ¥0.0019/次。
  assert.deepEqual(a.effective, {
    total: 10,
    byKind: { turns: 3, cards: 2, tasks: 2, files: 1, memory: 2 },
    costPer: 0.0019,
  });
  assert.match(out.notes.effective, /有效互动/);
  assert.match(out.notes.effectiveMissing, /app\.sqlite/);

  // —— chenmo 12-09（昨天：1 轮 / 0.001 元 / 1 批 2 张全 model / 直写 1 条 / 待确认 1 条 / 时机合适 1 次）——
  const a0 = rowOf(out, 'chenmo', YESTERDAY);
  assert.equal(a0.turns, 1);
  assert.equal(a0.cost.yuan, 0.001);
  assert.equal(a0.cards.batches, 1);
  assert.equal(a0.cards.modelRate, 100);
  assert.equal(a0.cards.modelRateLow, false);
  assert.deepEqual(a0.memory, { direct: 1, pending: 1, sensitivePending: 0 });
  assert.deepEqual(a0.feedback.timing, { well: 1, poor: 0 });
  assert.equal(a0.runs.length, 1);
  assert.equal(a0.runs[0].runId, 'turn-0');
  // 12-09：1 轮 + 1 张有用卡 + 1 个新建任务（含 1 个文件）+ 1 条记忆 = 5 次；¥0.001 ÷ 5 = ¥0.0002/次。
  assert.deepEqual(a0.effective, {
    total: 5,
    byKind: { turns: 1, cards: 1, tasks: 1, files: 1, memory: 1 },
    costPer: 0.0002,
  });

  // —— beta1 12-10（1 轮 / 0.003 元 / 1 张 model / 待确认 1 条 / seek 1 次）——
  const b = rowOf(out, 'beta1', DAY);
  assert.equal(b.turns, 1);
  assert.equal(b.cost.yuan, 0.003);
  assert.deepEqual(b.cards, { batches: 1, cards: 1, model: 1, modelRate: 100, modelRateLow: false, errorsTop: [] });
  assert.deepEqual(b.memory, { direct: 0, pending: 1, sensitivePending: 0 });
  assert.deepEqual(b.capabilities, [{ name: 'seek', n: 1, fail: 0, units: 1, costYuan: 0.002 }]);
  assert.equal(b.runs[0].runId, 'turn-b1');
  assert.deepEqual(b.feedback, { card: {}, rating: { up: 0, down: 0 }, timing: { well: 0, poor: 0 }, other: 0, total: 0 });
  // beta1 12-10：1 轮 + 1 张点开卡 + 1 个新建任务（2 个不同交付文件）+ 0 条记忆 = 5 次；¥0.003 ÷ 5 = ¥0.0006/次。
  assert.deepEqual(b.effective, {
    total: 5,
    byKind: { turns: 1, cards: 1, tasks: 1, files: 2, memory: 0 },
    costPer: 0.0006,
  });
  // 当天没有任何互动的账号：N=0 时 ¥/次 为 null（0 不做分母），不编价。
  const none = rowOf(out, 'beta1', YESTERDAY);
  assert.deepEqual(none.effective, {
    total: 0,
    byKind: { turns: 0, cards: 0, tasks: 0, files: 0, memory: 0 },
    costPer: null,
  });

  // —— 独立手工数 vs 接口（runs / usage / messages）——
  const manual = handwritten(dir, owners);
  const manualA = manual.get(owners.chenmo + '|' + DAY);
  assert.equal(a.turns, manualA.turns);
  assert.equal(a.cost.yuan, manualA.cost);
  assert.equal(a.cards.cards, manualA.cards);
  assert.equal(a.cards.model, manualA.model);
  // 有效互动逐项与独立手工重算一致（卡/任务/文件/记忆），总数也对得上。
  assert.equal(a.effective.byKind.cards, manualA.cardsUsed);
  assert.equal(a.effective.byKind.tasks, manualA.tasks);
  assert.equal(a.effective.byKind.files, manualA.files);
  assert.equal(a.effective.byKind.memory, manualA.memory);
  assert.equal(a.effective.total, manualA.turns + manualA.cardsUsed + manualA.tasks + manualA.files + manualA.memory);

  // —— 「点开看逐步」：按 runId 读运行账明细，与列表口径一致 ——
  const detail = adminRuns({ ownerId: owners.chenmo, runId: 'turn-1', env });
  assert.equal(detail.ok, true);
  assert.equal(detail.run.steps.length, 3);
  assert.deepEqual(detail.run.steps.map((s) => s.name), ['seek', 'seek', 'calendar_create']);
  assert.equal(detail.run.steps[1].ok, false);
  assert.equal(adminRuns({ ownerId: owners.chenmo, runId: 'turn-nope', env }).status, 404);
});

test('adminMetrics：日期参数与范围校验（400），默认近 7 天', async (t) => {
  const { env } = fixture(t);
  const owners = await seedAccounts(t, env);
  const ownersArg = [{ ownerId: owners.chenmo, username: 'chenmo' }];
  assert.equal(adminMetrics({ from: '2026-13-01', to: DAY, env, now: NOW, owners: ownersArg }).status, 400);
  assert.equal(adminMetrics({ from: DAY, to: YESTERDAY, env, now: NOW, owners: ownersArg }).status, 400);
  assert.equal(adminMetrics({ from: '2026-11-01', to: DAY, env, now: NOW, owners: ownersArg }).status, 400);
  assert.equal(adminMetrics({ from: YESTERDAY, to: DAY + 'x', env, now: NOW, owners: ownersArg }).code, 'adminMetrics.invalid_input');
  const def = adminMetrics({ env, now: NOW, owners: ownersArg });
  assert.equal(def.ok, true);
  assert.equal(def.to, DAY);
  assert.equal(def.from, '2026-12-04');
  assert.equal(def.days.length, 7);
  // 对话/记忆域整个读不到时：有效互动总数与 ¥/次 都是 null（不用残缺分母算钱）。
  assert.equal(def.rows[0].effective.total, null);
  assert.equal(def.rows[0].effective.costPer, null);
});

test('GET /api/admin/metrics：未登录 401、非管理员 403、管理员 200（private, no-store）', async (t) => {
  const { dir, env } = fixture(t);
  const owners = await seedAccounts(t, env);
  await seedData(t, { dir, env }, owners);
  const saved = { ...process.env };
  t.after(() => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); });
  Object.assign(process.env, env);
  process.env.TOMORROW_AUTHN_ENABLED = '1';

  const anon = await getMetrics(request('/api/admin/metrics?from=' + YESTERDAY + '&to=' + DAY));
  assert.equal(anon.status, 401);
  assert.equal(anon.headers.get('cache-control'), 'private, no-store');

  const memberCookie = await loginCookie(env, 'chenmo');
  const member = await getMetrics(request('/api/admin/metrics?from=' + YESTERDAY + '&to=' + DAY, { cookie: memberCookie }));
  assert.equal(member.status, 403);
  assert.equal((await member.json()).code, 'admin.forbidden');

  const adminCookie = await loginCookie(env, 'opsadmin');
  const ok = await getMetrics(request('/api/admin/metrics?from=' + YESTERDAY + '&to=' + DAY, { cookie: adminCookie }));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'private, no-store');
  assert.equal(ok.headers.get('vary'), 'Cookie');
  const body = await ok.json();
  assert.equal(body.ok, true);
  assert.equal(body.rows.length, 6); // 3 个账号（chenmo / beta1 / opsadmin）× 2 天
  assert.ok(body.rows.every((r) => ['chenmo', 'beta1', 'opsadmin'].includes(r.username)));
  assert.equal(rowOf(body, 'chenmo', DAY).turns, 3);
  // 走完整 admin 路由（账号从 authn 库来）也拿到同一组有效互动数，不只是内部函数。
  assert.equal(rowOf(body, 'chenmo', DAY).effective.total, 10);
  assert.equal(rowOf(body, 'chenmo', DAY).effective.costPer, 0.0019);
  assert.equal(rowOf(body, 'beta1', DAY).effective.total, 5);

  const filtered = await getMetrics(request('/api/admin/metrics?from=' + YESTERDAY + '&to=' + DAY + '&owner=' + encodeURIComponent(owners.beta1), { cookie: adminCookie }));
  const one = await filtered.json();
  assert.equal(one.rows.length, 2); // 过滤到一个账号 × 2 天
  assert.ok(one.rows.every((r) => r.username === 'beta1'));

  const bad = await getMetrics(request('/api/admin/metrics?from=2026-13-01&to=' + DAY, { cookie: adminCookie }));
  assert.equal(bad.status, 400);
});
