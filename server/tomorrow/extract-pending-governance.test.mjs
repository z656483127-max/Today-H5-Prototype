// 第六轮 P1-1 R2（2026-12-15）：pending hold 候选保留期治理（TTL / 每 actor 上限 / 只清非陈述 hold）回归。
// 覆盖：GET 惰性 TTL 过期、每 actor 上限丢最旧、普通候选不动、陈述/明说记住/禁忌不丢、不落 facts、
//       旧 pending（无 createdAt/at/ts）兼容、env 可调与非法值回落、owner 隔离、sweep 计数与行为、
//       坏文件 fail-safe（字节保全 + 503 / storage_error）、auto-apply 关闭时 sweep 不清理。
// 隔离：临时目录（STORE_DATA_DIR/TOMORROW_EXTRACT_PATH）+ 直调 route handler（registerHooks 映射 @ 与 next/server）；
//       不启服务、不联网；不写 C:\todaycap / 生产。
// 边界（设计如此，不在本闸内）：POST /api/tomorrow/memory 直写、文件导入、确定性候选（P0-R1/durable corrections）、
//       显式「记住/记一下」直写不经过 pending hold 治理；它们不会调用 autoApplyHoldReason / pruneHeldCandidates。
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extract-hold-governance-'));
const storeDir = path.join(dir, 'store');
fs.mkdirSync(storeDir, { recursive: true });
const file = path.join(dir, 'pending.json');

Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: storeDir,
  LEGACY_STORE_DIR: dir,
  TOMORROW_EXTRACT_PATH: file,
  P5_SESSION_SECRET: 'isolated-test-secret',
  TOMORROW_DEMO_ACTOR: 'governance-owner',
  TOMORROW_AUTHN_ENABLED: '0',
  TOMORROW_EXTRACT_MODEL: '0',
});
delete process.env.TOMORROW_EXTRACT_HOLD_TTL_DAYS;
delete process.env.TOMORROW_EXTRACT_HOLD_MAX;
delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;

const root = fileURLToPath(new URL('../../', import.meta.url));
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'next/server') return next('next/server.js', context);
  if (specifier.startsWith('@/')) {
    const base = path.join(root, specifier.slice(2));
    for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
    return { url: pathToFileURL(base).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
after(() => { hooks.deregister(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* sqlite 句柄未释放时留待系统清理 */ } });

const { listPending, listAllPending } = await import('./extractStore.js');
const route = await import('../../app/api/tomorrow/extract/route.js');
const { issueSession } = await import('../p5/auth.js');
const { ownerMemory } = await import('./application/memory.js');
const {
  autoApplyHoldReason, holdGovernanceConfig, pruneHeldCandidates, sweepPendingExtractions,
} = await import('./application/extractAutoApply.js');

const DAY = 86400000;
const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();

const writePending = (rows) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, pending: rows }));
};
const rawPending = () => JSON.parse(fs.readFileSync(file, 'utf8')).pending;
const candidate = (actor, id, text, at, extra = {}) => ({
  id, actor, text, type: 'fact', scope: 'global', subject: 'self', source: '对话抽取（待确认）',
  originText: '', ...(at !== undefined ? { at } : {}), ...extra,
});
const held = (actor, id, text, ms, extra = {}) => candidate(actor, id, text, iso(ms), extra);
const headersFor = (name) => ({ 'x-p5-session': issueSession(name), 'content-type': 'application/json' });
const callGet = async (name, url = 'http://local/api/tomorrow/extract') => {
  // demo 单 owner 边界（TOMORROW_AUTHN_ENABLED=0）：guardOwner 要求会话 actor === TOMORROW_DEMO_ACTOR；
  // 本测试里按调用账号临时切换（route 在首个 await 前同步完成 owner 校验，finally 还原）。
  const prevDemo = process.env.TOMORROW_DEMO_ACTOR;
  process.env.TOMORROW_DEMO_ACTOR = name;
  try {
    const res = await route.GET(new Request(url, { headers: { 'x-p5-session': issueSession(name) } }));
    return { status: res.status, json: await res.json() };
  } finally {
    if (prevDemo === undefined) delete process.env.TOMORROW_DEMO_ACTOR; else process.env.TOMORROW_DEMO_ACTOR = prevDemo;
  }
};
const factsOf = (name) => ownerMemory(name).list({ scope: 'global' }).items.map((f) => f.text);

// 临时改 process.env（GET 内 prune/annotate 读 process.env），用完整 try/finally 还原。
async function withEnv(vars, fn) {
  const prev = {};
  for (const key of Object.keys(vars)) { prev[key] = process.env[key]; if (vars[key] === undefined) delete process.env[key]; else process.env[key] = vars[key]; }
  try { return await fn(); } finally {
    for (const key of Object.keys(vars)) { if (prev[key] === undefined) delete process.env[key]; else process.env[key] = prev[key]; }
  }
}

test('R2 GET 惰性 TTL：仅清过期 hold；普通/陈述/明说记住/禁忌/他账号不动；不落 facts；重复 GET 幂等', async () => {
  const actor = 'gov-ttl';
  const other = 'gov-ttl-other';
  const rows = [
    held(actor, 'ttl-held-question', '我平时喜欢什么来着', NOW - 8 * DAY),                 // 过期 hold（候选文本问句）
    candidate(actor, 'ttl-held-origin', '用户住在西安', iso(NOW - 8 * DAY), { originText: '我是不是说过我住西安' }), // 过期 hold（原话问句）
    held(actor, 'ttl-held-fresh', '你好', NOW - 1 * DAY, { originText: '你好' }),            // 未过期 hold → 保留
    candidate(actor, 'ttl-statement-old', '我对花生过敏', iso(NOW - 30 * DAY), { originText: '我对花生过敏' }), // 陈述远老于 TTL → 不动
    candidate(actor, 'ttl-remember-old', '用户喜欢喝乌龙茶', iso(NOW - 30 * DAY), { originText: '记住：我喜欢喝乌龙茶' }), // 明说记住 → 不动
    candidate(actor, 'ttl-taboo-old', '年会的事了', iso(NOW - 30 * DAY), { type: 'taboo' }), // 禁忌 → 不动
    candidate(actor, 'ttl-taboo-question-old', '我睡得好不好', iso(NOW - 30 * DAY), { type: 'taboo' }), // 禁忌（文本像问句）也是独立安全闸 → 不算 hold、不清
    held(other, 'ttl-other-held-old', '我睡得好不好', NOW - 30 * DAY),                        // 别的账号 → 不动
  ];
  writePending(rows);
  assert.equal(factsOf(actor).length, 0, '前置：本测试账号无 facts');

  const first = await callGet(actor);
  assert.equal(first.status, 200);
  assert.equal(first.json.object, 'extract');
  assert.deepEqual(first.json.pendingGovernance, {
    ttlDays: 7, maxHeld: 50, heldCount: 1, expiredNonStatement: 2, droppedNonStatement: 0,
  });
  const byId = Object.fromEntries(first.json.items.map((it) => [it.id, it]));
  assert.deepEqual(Object.keys(byId).sort(),
    ['ttl-held-fresh', 'ttl-remember-old', 'ttl-statement-old', 'ttl-taboo-old', 'ttl-taboo-question-old']);
  assert.equal(byId['ttl-held-fresh'].nonStatement, true);
  assert.equal(byId['ttl-held-fresh'].holdReason, 'non_statement_pending');
  assert.equal(byId['ttl-held-fresh'].expiresAt, iso(Date.parse(rows[2].at) + 7 * DAY), 'held expiresAt = at + 7d');
  assert.equal(byId['ttl-statement-old'].nonStatement, false);
  assert.equal('expiresAt' in byId['ttl-statement-old'], false, '普通陈述不加 expiresAt');
  assert.equal('expiresAt' in byId['ttl-remember-old'], false, '明说记住是普通候选，不加 expiresAt');
  assert.equal('expiresAt' in byId['ttl-taboo-old'], false, '禁忌不是 hold，不加 expiresAt');
  assert.equal(byId['ttl-taboo-question-old'].nonStatement, false, '文本像问句的禁忌也不算非陈述 hold');
  assert.equal('expiresAt' in byId['ttl-taboo-question-old'], false);

  // 磁盘：只删了两条过期 hold；普通/陈述/记住/禁忌/他账号原对象字段保持不变（不持久化 holdReason/expiresAt）。
  const raw = rawPending();
  assert.deepEqual(raw.map((r) => r.id).sort(),
    ['ttl-held-fresh', 'ttl-other-held-old', 'ttl-remember-old', 'ttl-statement-old', 'ttl-taboo-old', 'ttl-taboo-question-old']);
  for (const row of raw) {
    const seeded = rows.find((r) => r.actor === row.actor && r.id === row.id);
    assert.deepEqual(row, seeded, '保留候选原样落盘（不写 holdReason/expiresAt）');
  }
  assert.equal(raw.some((r) => r.actor === other && r.id === 'ttl-other-held-old'), true, 'owner 隔离：他账号过期 hold 不动');

  // 不落 facts：GET 不写记忆；hold 文本与普通陈述都不在 facts 里（普通陈述仍待用户确认）。
  assert.deepEqual(factsOf(actor), []);

  // 幂等：再次 GET 不重复计数、不再删。
  const second = await callGet(actor);
  assert.equal(second.status, 200);
  assert.deepEqual(second.json.pendingGovernance, {
    ttlDays: 7, maxHeld: 50, heldCount: 1, expiredNonStatement: 0, droppedNonStatement: 0,
  });
  assert.deepEqual(second.json.items.map((it) => it.id).sort(), Object.keys(byId).sort());
});

test('R2 GET 惰性上限：超 TOMORROW_EXTRACT_HOLD_MAX 只丢最旧 hold；新 hold 与远老普通候选都保留；保留的 hold 仍可被用户确认', async () => {
  const actor = 'gov-cap';
  writePending([
    held(actor, 'cap-h1', '你好', NOW - 5 * 60 * 60 * 1000),
    held(actor, 'cap-h2', '早上好', NOW - 4 * 60 * 60 * 1000),
    held(actor, 'cap-h3', '在吗', NOW - 3 * 60 * 60 * 1000),
    candidate(actor, 'cap-h4', '用户住在西安', iso(NOW - 2 * 60 * 60 * 1000), { originText: '我是不是说过我住西安' }), // 原话问句 → origin hold
    held(actor, 'cap-h5', '今天天气怎么样', NOW - 1 * 60 * 60 * 1000),
    candidate(actor, 'cap-ordinary-old', '我住在西安', iso(NOW - 60 * DAY), { originText: '我住在西安' }),
    candidate(actor, 'cap-ordinary-new', '我对花生过敏', iso(NOW - 10 * DAY), { originText: '我对花生过敏' }),
  ]);
  await withEnv({ TOMORROW_EXTRACT_HOLD_MAX: '3', TOMORROW_EXTRACT_HOLD_TTL_DAYS: undefined, TOMORROW_DEMO_ACTOR: actor }, async () => {
    const { status, json } = await callGet(actor);
    assert.equal(status, 200);
    assert.deepEqual(json.pendingGovernance, {
      ttlDays: 7, maxHeld: 3, heldCount: 3, expiredNonStatement: 0, droppedNonStatement: 2,
    });
    const ids = json.items.map((it) => it.id);
    // 丢最旧的两条 hold（h1/h2），保留最新 3 条 hold（h3/h4/h5）；两条普通候选（哪怕 60 天前）都在。
    assert.deepEqual(ids.filter((id) => id.startsWith('cap-h')).sort(), ['cap-h3', 'cap-h4', 'cap-h5']);
    assert.ok(ids.includes('cap-ordinary-old'), '远老普通陈述不因 hold TTL 被清');
    assert.ok(ids.includes('cap-ordinary-new'));
    assert.equal(rawPending().length, 5);
    assert.equal(factsOf(actor).length, 0, '只丢 hold，不落 facts');

    // 保留的 hold（TTL/上限内）仍有用户确认机会：既有批量 PATCH ack（用户主动确认）照常写入记忆并移出候选。
    // 注意：自动应用（sweep/GET）不会替用户确认；这里的 PATCH 是用户主动操作。
    const ackRes = await route.PATCH(new Request('http://local/api/tomorrow/extract', {
      method: 'PATCH', headers: headersFor(actor), body: JSON.stringify({ batch: [{ id: 'cap-h4', decision: 'ack' }] }),
    }));
    const ackJson = await ackRes.json();
    assert.equal(ackRes.status, 200);
    assert.equal(ackJson.results[0].ok, true);
    assert.equal(ackJson.results[0].saved, 'fact');
    assert.deepEqual(factsOf(actor), ['用户住在西安'], '仅用户主动确认的 hold 候选落 facts');
    assert.deepEqual(rawPending().map((r) => r.id).sort(), ['cap-h3', 'cap-h5', 'cap-ordinary-new', 'cap-ordinary-old']);
  });
});

test('R2 旧 pending 兼容：无 createdAt 回落 at/ts；无任何时间戳的旧 hold 不被 TTL 误删、超限时视为最旧', async () => {
  const actor = 'gov-legacy';
  writePending([
    { id: 'legacy-untimed', actor, text: '你好', type: 'fact' },                                   // hold，无时间戳 → 不按 TTL 删
    { id: 'legacy-at', actor, text: '早上好', type: 'fact', at: iso(NOW - 8 * DAY) },               // 旧 at 字段 → 过期
    { id: 'legacy-created', actor, text: '在吗', type: 'fact', createdAt: iso(NOW - 8 * DAY), at: iso(NOW - 1 * DAY) }, // createdAt 优先 → 过期
    { id: 'legacy-ts', actor, text: '今天天气怎么样', type: 'fact', ts: NOW - 8 * DAY },             // 数字 epoch ms → 过期
    { id: 'legacy-ok-ts', actor, text: '我睡得好不好', type: 'fact', ts: NOW - 2 * DAY },            // ts 未过期 → 保留
    { id: 'legacy-huge-ts', actor, text: '我平时喜欢什么来着', type: 'fact', ts: 9e15 },              // 超出 Date 范围 → 视为无时间戳（不抛、不按 TTL 删）
    { id: 'legacy-statement', actor, text: '我住在西安', type: 'fact' },                            // 普通候选（无时间戳）→ 不动
  ]);
  const { status, json } = await callGet(actor);
  assert.equal(status, 200);
  assert.deepEqual(json.pendingGovernance, {
    ttlDays: 7, maxHeld: 50, heldCount: 3, expiredNonStatement: 3, droppedNonStatement: 0,
  });
  const byId = Object.fromEntries(json.items.map((it) => [it.id, it]));
  assert.deepEqual(Object.keys(byId).sort(), ['legacy-huge-ts', 'legacy-ok-ts', 'legacy-statement', 'legacy-untimed']);
  assert.equal(byId['legacy-untimed'].nonStatement, true);
  assert.equal(byId['legacy-untimed'].expiresAt, null, '无时间戳旧 hold：expiresAt=null（不伪造到期时间）');
  assert.equal(byId['legacy-huge-ts'].expiresAt, null, '超出 Date 范围的坏时间戳：视为无时间戳，不抛 503');
  assert.equal(byId['legacy-ok-ts'].expiresAt, iso(NOW - 2 * DAY + 7 * DAY));
  assert.equal('expiresAt' in byId['legacy-statement'], false);
  for (const row of rawPending()) {
    assert.equal('holdReason' in row, false, '旧/新 pending 存储格式不变（hold 标记仅读出计算）');
    assert.equal('expiresAt' in row, false);
    assert.equal('nonStatement' in row, false);
  }

  // 上限时：无时间戳的旧 hold 视为最旧 → 先被丢；新 hold 保留。
  writePending([
    { id: 'cap-untimed', actor, text: '你好', type: 'fact' },
    held(actor, 'cap-t1', '早上好', NOW - 3 * 60 * 60 * 1000),
    held(actor, 'cap-t2', '在吗', NOW - 2 * 60 * 60 * 1000),
    held(actor, 'cap-t3', '我睡得好不好', NOW - 1 * 60 * 60 * 1000),
  ]);
  await withEnv({ TOMORROW_EXTRACT_HOLD_MAX: '3' }, async () => {
    const r = await callGet(actor);
    assert.deepEqual(r.json.pendingGovernance, {
      ttlDays: 7, maxHeld: 3, heldCount: 3, expiredNonStatement: 0, droppedNonStatement: 1,
    });
    assert.deepEqual(r.json.items.map((it) => it.id).sort(), ['cap-t1', 'cap-t2', 'cap-t3']);
    assert.deepEqual(rawPending().map((row) => row.id).sort(), ['cap-t1', 'cap-t2', 'cap-t3']);
  });
});

test('R2 env 可调 + 非法/0 回落默认：TTL 与上限对 GET 生效', async () => {
  const actor = 'gov-env';
  writePending([
    held(actor, 'env-old-1', '你好', NOW - 2 * DAY),
    held(actor, 'env-old-2', '早上好', NOW - 2 * DAY),
    held(actor, 'env-keep', '我睡得好不好', NOW - 12 * 60 * 60 * 1000),
  ]);
  // TTL=1 天 → 2 天前的两条过期；MAX=0 非法 → 回落默认 50。
  await withEnv({ TOMORROW_EXTRACT_HOLD_TTL_DAYS: '1', TOMORROW_EXTRACT_HOLD_MAX: '0' }, async () => {
    const { json } = await callGet(actor);
    assert.deepEqual(json.pendingGovernance, {
      ttlDays: 1, maxHeld: 50, heldCount: 1, expiredNonStatement: 2, droppedNonStatement: 0,
    });
    assert.equal(json.items[0].id, 'env-keep');
    assert.equal(json.items[0].expiresAt, iso(NOW - 12 * 60 * 60 * 1000 + 1 * DAY), 'expiresAt 随 env TTL 变化');
  });
  // 非法 TTL / 负上限 → 回落默认 7 天 / 50。
  writePending([held(actor, 'env-bad', '你好', NOW - 12 * 60 * 60 * 1000)]);
  await withEnv({ TOMORROW_EXTRACT_HOLD_TTL_DAYS: 'abc', TOMORROW_EXTRACT_HOLD_MAX: '-3' }, async () => {
    const { json } = await callGet(actor);
    assert.equal(json.pendingGovernance.ttlDays, 7);
    assert.equal(json.pendingGovernance.maxHeld, 50);
    assert.equal(json.pendingGovernance.expiredNonStatement, 0);
  });
  // 纯函数配置：默认值、正小数 TTL、上限向下取整、0.5 上限不足 1 → 回落默认。
  assert.deepEqual(holdGovernanceConfig({}), { ttlDays: 7, maxHeld: 50, ttlMs: 7 * DAY });
  assert.equal(holdGovernanceConfig({ TOMORROW_EXTRACT_HOLD_TTL_DAYS: '0.5' }).ttlMs, 0.5 * DAY);
  assert.equal(holdGovernanceConfig({ TOMORROW_EXTRACT_HOLD_MAX: '2.9' }).maxHeld, 2);
  assert.equal(holdGovernanceConfig({ TOMORROW_EXTRACT_HOLD_MAX: '0.5' }).maxHeld, 50);
  assert.equal(holdGovernanceConfig({ TOMORROW_EXTRACT_HOLD_TTL_DAYS: '0' }).ttlDays, 7);
  assert.equal(holdGovernanceConfig({ TOMORROW_EXTRACT_HOLD_TTL_DAYS: '  ' }).ttlDays, 7);
});

test('R2 owner 隔离：只清自己账号的 hold；同 id 的他账号 hold 不动', async () => {
  const a = 'gov-owner-a';
  const b = 'gov-owner-b';
  writePending([
    held(a, 'same-id', '你好', NOW - 9 * DAY),
    held(a, 'a-old2', '早上好', NOW - 9 * DAY),
    held(a, 'a-fresh', '在吗', NOW - 1 * DAY),
    held(b, 'same-id', '你好', NOW - 9 * DAY),
    held(b, 'b-fresh', '我睡得好不好', NOW - 1 * DAY),
  ]);
  const first = await callGet(a);
  assert.equal(first.status, 200);
  assert.deepEqual(first.json.pendingGovernance, {
    ttlDays: 7, maxHeld: 50, heldCount: 1, expiredNonStatement: 2, droppedNonStatement: 0,
  });
  assert.deepEqual(first.json.items.map((it) => it.id), ['a-fresh']);
  assert.equal(first.json.items.some((it) => it.id === 'same-id' && it.actor === b), false, 'GET 只返回本账号候选');
  const rowsAfterA = rawPending();
  assert.equal(rowsAfterA.filter((r) => r.actor === a).length, 1);
  assert.equal(rowsAfterA.filter((r) => r.actor === b).length, 2, 'B 的同 id 过期 hold 未被 A 的清理波及');
  assert.equal(rowsAfterA.find((r) => r.actor === b && r.id === 'same-id').at, iso(NOW - 9 * DAY));

  const second = await callGet(b);
  assert.deepEqual(second.json.pendingGovernance, {
    ttlDays: 7, maxHeld: 50, heldCount: 1, expiredNonStatement: 1, droppedNonStatement: 0,
  });
  assert.deepEqual(second.json.items.map((it) => it.id), ['b-fresh']);
  assert.deepEqual(rawPending().map((r) => r.actor + ':' + r.id).sort(), ['gov-owner-a:a-fresh', 'gov-owner-b:b-fresh']);
});

test('R2 陈述候选不静默丢：大量远老陈述/明说记住/禁忌不受 hold TTL/上限影响，原样保留', async () => {
  const actor = 'gov-statements';
  const rows = [];
  // 30 条远老普通陈述（无明说记住）+ 30 条远老明说记住候选 + 2 条远老禁忌 —— 全部不是 hold。
  for (let i = 0; i < 30; i += 1) {
    rows.push(candidate(actor, 'stmt-' + i, '我住在西安' + i + '号', iso(NOW - (90 + i) * DAY), { originText: '我住在西安' + i + '号' }));
    rows.push(candidate(actor, 'remember-' + i, '我喜欢喝乌龙茶' + i, iso(NOW - (90 + i) * DAY), { originText: '记住：我喜欢喝乌龙茶' + i }));
  }
  rows.push(candidate(actor, 'taboo-0', '年会的事了', iso(NOW - 300 * DAY), { type: 'taboo', originText: '别再提年会的事了' }));
  rows.push(candidate(actor, 'taboo-1', '别再提那件事', iso(NOW - 300 * DAY), { type: 'taboo' }));
  for (const row of rows) assert.equal(autoApplyHoldReason(row), '', '前置：种子必须是普通候选 ' + row.id);
  // 3 条过期 hold + 2 条未过期 hold；MAX=1 → 过期 3 条清掉，余 2 条丢最旧 1 条。
  rows.push(held(actor, 'stat-old-1', '你好', NOW - 10 * DAY));
  rows.push(held(actor, 'stat-old-2', '早上好', NOW - 10 * DAY));
  rows.push(held(actor, 'stat-old-3', '在吗', NOW - 10 * DAY));
  rows.push(held(actor, 'stat-fresh-old', '我睡得好不好', NOW - 3 * DAY));
  rows.push(held(actor, 'stat-fresh-new', '今天天气怎么样', NOW - 1 * DAY));
  writePending(rows);

  await withEnv({ TOMORROW_EXTRACT_HOLD_MAX: '1' }, async () => {
    const { status, json } = await callGet(actor, 'http://local/api/tomorrow/extract?limit=100');
    assert.equal(status, 200);
    assert.deepEqual(json.pendingGovernance, {
      ttlDays: 7, maxHeld: 1, heldCount: 1, expiredNonStatement: 3, droppedNonStatement: 1,
    });
    assert.equal(json.items.length, 63, '62 条普通候选 + 1 条保留 hold 全在（limit=100 读全量）');
    assert.equal(json.items.filter((it) => it.nonStatement === true).length, 1);
    assert.equal(json.items.find((it) => it.nonStatement === true).id, 'stat-fresh-new');
  });
  const raw = rawPending();
  assert.equal(raw.length, 63);
  assert.equal(raw.filter((row) => autoApplyHoldReason(row) === '').length, 62, '普通候选一条都没被 hold 清理删掉');
  assert.deepEqual(raw.filter((row) => autoApplyHoldReason(row) !== '').map((row) => row.id), ['stat-fresh-new']);
  for (const id of ['stmt-0', 'stmt-29', 'remember-0', 'remember-29', 'taboo-0', 'taboo-1']) {
    assert.ok(raw.some((row) => row.id === id), id + ' 仍在 pending');
  }
  assert.deepEqual(factsOf(actor), [], 'GET 只清理，不落 facts（陈述仍待确认）');
});

test('R2 sweep 集成：先清过期/超限 hold 再自动应用；陈述照常入 facts；hold 不落 facts；计数 additive', async () => {
  const actor = 'gov-sweep';
  const rows = [
    held(actor, 'sw-old-1', '你好', NOW - 9 * DAY),
    held(actor, 'sw-old-2', '我睡得好不好', NOW - 8 * DAY),
    held(actor, 'sw-keep-old', '我平时喜欢什么来着', NOW - 3 * DAY),   // 未过期但最旧 → 超限（MAX=2）被丢
    held(actor, 'sw-keep-2', '今天天气怎么样', NOW - 2 * DAY),
    held(actor, 'sw-keep-3', '能不能帮我看看这个文件', NOW - 1 * DAY),
    candidate(actor, 'sw-statement', '我住在西安', iso(NOW - 10 * DAY), { originText: '我住在西安' }),
    candidate(actor, 'sw-remember', '用户喜欢喝乌龙茶', iso(NOW - 10 * DAY), { originText: '记住：我喜欢喝乌龙茶' }),
    candidate(actor, 'sw-taboo', '年会的事了', iso(NOW - 10 * DAY), { type: 'taboo' }),
  ];
  writePending(rows);
  assert.deepEqual(factsOf(actor), [], '前置：本测试账号无 facts');

  const sweepEnv = {
    ...process.env,
    TOMORROW_EXTRACT_AUTO_APPLY: '1',
    TOMORROW_EXTRACT_HOLD_TTL_DAYS: '7',
    TOMORROW_EXTRACT_HOLD_MAX: '2',
  };
  const result = sweepPendingExtractions({ env: sweepEnv });
  assert.equal(result.ok, true);
  assert.equal(result.actors, 1);
  assert.equal(result.applied, 2, '陈述 + 明说记住照常自动入 facts');
  assert.equal(result.duplicates, 0);
  assert.equal(result.keptTaboo, 1);
  assert.equal(result.keptNonStatement, 2, '清理后仍保留的 hold 在 apply 循环里被守卫拦下');
  assert.equal(result.failed, 0);
  assert.deepEqual(result.details, []);
  assert.equal(result.expiredNonStatement, 2);
  assert.equal(result.droppedNonStatement, 1);
  assert.equal(result.heldCount, 2);

  // 不落 facts：hold 文本一个都没进 facts；只有两条陈述进了。
  const facts = factsOf(actor);
  assert.deepEqual([...facts].sort(), ['我住在西安', '用户喜欢喝乌龙茶'].sort());
  for (const text of ['你好', '我睡得好不好', '我平时喜欢什么来着', '今天天气怎么样', '能不能帮我看看这个文件']) {
    assert.equal(facts.includes(text), false, 'hold 候选不得自动成事实：' + text);
  }
  // 队列：只留 3 条 hold 中未被丢的 2 条 + 禁忌；陈述/记住已应用移出；过期/超限 hold 已删。
  const byId = Object.fromEntries(rawPending().map((row) => [row.id, row]));
  assert.deepEqual(Object.keys(byId).sort(), ['sw-keep-2', 'sw-keep-3', 'sw-taboo']);
  for (const row of rawPending()) {
    assert.equal('holdReason' in row, false);
    assert.equal('expiresAt' in row, false);
  }

  // 再跑一轮：无新增过期/丢弃，hold 仍不落 facts、陈述不被重复写入。
  const again = sweepPendingExtractions({ env: sweepEnv });
  assert.equal(again.ok, true);
  assert.equal(again.applied, 0);
  assert.equal(again.keptTaboo, 1);
  assert.equal(again.keptNonStatement, 2);
  assert.equal(again.expiredNonStatement, 0);
  assert.equal(again.droppedNonStatement, 0);
  assert.equal(again.heldCount, 2);
  assert.deepEqual([...factsOf(actor)].sort(), ['我住在西安', '用户喜欢喝乌龙茶'].sort());
  assert.deepEqual(rawPending().map((row) => row.id).sort(), ['sw-keep-2', 'sw-keep-3', 'sw-taboo']);
});

test('R2 坏文件 fail-safe：GET 503 字节不变、sweep 返回 storage_error；auto-apply 关时 sweep 不清理', async () => {
  const actor = 'gov-failsafe';
  writePending([held(actor, 'fs-held-old', '你好', NOW - 9 * DAY)]);

  // auto-apply 关（默认）：sweep 直接 skipped，不清理（过期 hold 留给 GET 惰性清理）。
  const off = sweepPendingExtractions({ env: { ...process.env, TOMORROW_EXTRACT_AUTO_APPLY: '0' } });
  assert.deepEqual(off, { ok: true, skipped: true });
  assert.equal(rawPending().length, 1);

  const onEnv = { ...process.env, TOMORROW_EXTRACT_AUTO_APPLY: '1' };
  for (const raw of ['{', '{"version":3,"pending":[]}', '{"version":1,"pending":[null]}']) {
    fs.writeFileSync(file, raw);
    const res = await callGet(actor);
    assert.equal(res.status, 503);
    assert.deepEqual({ ok: res.json.ok, code: res.json.code }, { ok: false, code: 'extract.storage_error' });
    assert.equal(fs.readFileSync(file, 'utf8'), raw, 'GET 不得改动坏文件字节');
    const sw = sweepPendingExtractions({ env: onEnv });
    assert.deepEqual(sw, { ok: false, code: 'extract.storage_error' });
    assert.equal(fs.readFileSync(file, 'utf8'), raw, 'sweep 不得改动坏文件字节');
  }
  // 修复后可继续使用；直接调用 prune 读坏文件也不抛，返回 ok:false。
  fs.writeFileSync(file, '{');
  assert.deepEqual(pruneHeldCandidates(actor), {
    ok: false, code: 'extract.storage_error', expiredNonStatement: 0, droppedNonStatement: 0, keptNonStatement: 0,
    heldCount: 0, removeFailed: 0, ttlDays: 7, maxHeld: 50,
  });
  writePending([held(actor, 'fs-held-old', '你好', NOW - 9 * DAY)]);
  const healed = await callGet(actor);
  assert.equal(healed.status, 200);
  assert.equal(healed.json.pendingGovernance.expiredNonStatement, 1);
  assert.deepEqual(rawPending(), []);
});

// 直接调用 pruneHeldCandidates（可注入 now/list/remove）覆盖：单条 remove 失败不误计数、仍在 heldCount；普通候选不触碰。
test('R2 pruneHeldCandidates 直调：remove 失败保留并计入 heldCount；只对 hold 调 remove；不调用 apply/不写 facts', async () => {
  const actor = 'gov-direct';
  const seed = [
    held(actor, 'd-old1', '你好', NOW - 9 * DAY),
    held(actor, 'd-old2', '早上好', NOW - 9 * DAY),
    held(actor, 'd-fresh', '在吗', NOW - 1 * DAY),
    candidate(actor, 'd-statement', '我对花生过敏', iso(NOW - 20 * DAY), { originText: '我对花生过敏' }),
  ];
  const removed = [];
  let listCalls = 0;
  const pruned = pruneHeldCandidates(actor, {
    now: NOW,
    env: { TOMORROW_EXTRACT_HOLD_TTL_DAYS: '7', TOMORROW_EXTRACT_HOLD_MAX: '50' },
    listAllPendingFn: (who) => { listCalls += 1; assert.equal(who, actor); return seed; },
    removePendingFn: (who, id) => {
      assert.equal(who, actor);
      assert.ok(['d-old1', 'd-old2', 'd-fresh'].includes(id), '普通候选绝不进入 removePending：' + id);
      if (id === 'd-old2') return { ok: false, code: 'extract.storage_error' }; // 模拟单条移除失败
      removed.push(id);
      return { ok: true, removed: true };
    },
  });
  assert.equal(listCalls, 1);
  assert.equal(pruned.ok, true);
  assert.equal(pruned.expiredNonStatement, 1, '只计成功移除的 d-old1');
  assert.equal(pruned.droppedNonStatement, 0);
  assert.equal(pruned.removeFailed, 1);
  assert.equal(pruned.heldCount, 2, 'd-fresh + 移除失败的 d-old2 都仍在 store');
  assert.equal(pruned.keptNonStatement, 2);
  assert.deepEqual(removed, ['d-old1']);
  // 全量判定（不受 GET 默认 limit=20 影响）：两条过期 hold 放在最旧端（默认 limit 读不到），仍被清理；
  // 25 条普通候选全保留，GET 默认仍只返回最新 20 条（既有读出语义不变）。
  writePending([
    held(actor, 'd-beyond-1', '你好', NOW - 30 * DAY),
    held(actor, 'd-beyond-2', '早上好', NOW - 30 * DAY),
    ...Array.from({ length: 25 }, (_, i) => candidate(actor, 'd-ordinary-' + i, '我对花生过敏' + i, iso(NOW - (90 + i) * DAY), { originText: '我对花生过敏' + i })),
  ]);
  assert.equal(listAllPending(actor).length, 27, '治理读口返回该 actor 全部候选');
  const r = await callGet(actor); // 默认 limit=20
  assert.equal(r.json.pendingGovernance.expiredNonStatement, 2, '过期 hold 在默认 limit=20 之外也被清理（全量判定）');
  assert.equal(r.json.pendingGovernance.heldCount, 0);
  assert.equal(r.json.items.length, 20, 'GET 默认 limit=20 既有读出语义不变');
  assert.equal(rawPending().length, 25, '25 条普通候选全保留，仅两条过期 hold 被清');
});
