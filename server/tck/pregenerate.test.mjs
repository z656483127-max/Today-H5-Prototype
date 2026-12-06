// pregenerate.test.mjs —— 晨间预生成（任务卡⑥）：双门控/窗口、幂等（dayKey 去重）、失败不阻塞（sourceRuns 留痕）、
// 结果入卡片包存储（today 清单立即可读）、例程驱动接线（runRoutinesTick 附跑）。
// 全程注入假 collect/generate/store，不发真实模型请求、不启动 HTTP、数据目录 mkdtemp 隔离。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tck-pregenerate-'));
process.env.STORE_DATA_DIR = path.join(dir, 'store');
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });

const pregen = await import(pathToFileURL(path.join(ROOT, 'server', 'tck', 'pregenerate.mjs')).href);
const { createTckBundleStore } = await import(pathToFileURL(path.join(ROOT, 'server', 'tck', 'store', 'index.mjs')).href);
const driver = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'routines', 'driver.js')).href);
const { generateTckCards } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'generate', 'tckCard.js')).href);

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

const testEnv = () => ({ TCK_CARD: '1', TCK_PREGEN: '1', STORE_DATA_DIR: process.env.STORE_DATA_DIR });
const dueNow = (offsetMs = 60_000) => pregen.pregenerateDueAtOf(Date.now()) + offsetMs;
const H64 = (seed) => String(seed).padEnd(64, 'a').slice(0, 64);
const goodCard = (hash) => ({
  topic: { title: '周报' },
  ok: true,
  hash,
  manifest: { id: 'card.x', name: '周报' },
  zip: Buffer.from('zip-bytes'),
});
const okGenerate = (hash = H64('g')) => async () => ({ ok: true, topicBasis: 'rule', topics: [], cards: [goodCard(hash)] });

// ==================== ① 开关（双门控） ====================
test('① 双门控：默认全关；只开一个不开；TCK_CARD+TCK_PREGEN 双开才开；其它开关不联动', () => {
  assert.equal(pregen.tckPregenerateEnabled({}), false, '默认关闭');
  assert.equal(pregen.tckPregenerateEnabled({ TCK_CARD: '1' }), false, '只开总开关不开');
  assert.equal(pregen.tckPregenerateEnabled({ TCK_PREGEN: '1' }), false, '只开预生成开关不开');
  assert.equal(pregen.tckPregenerateEnabled({ TCK_CARD: '1', TCK_PREGEN: '1' }), true, '双开才开');
  assert.equal(pregen.tckPregenerateEnabled({ TCK_CARD: '1', TCK_PREGEN: '0' }), false);
  assert.equal(pregen.tckPregenerateEnabled({ TCK_CARD: '0', TCK_PREGEN: '1' }), false);
  assert.equal(pregen.tckPregenerateEnabled({ ROUTINES_TICK: '1' }), false, '例程轮询开关不联动预生成');
});

test('①b 开关（tick 级）：双门控任一关 → skipped=disabled；窗口外 → out_of_window，均不触碰采集/生成/存储', async () => {
  const touched = () => { throw new Error('关态不得触碰'); };
  const off = await pregen.runTckPregenerateTick({
    now: dueNow(),
    env: { TCK_CARD: '1', TCK_PREGEN: '0', STORE_DATA_DIR: process.env.STORE_DATA_DIR },
    actors: ['a'],
    deps: { collect: touched, generate: touched, store: touched },
  });
  assert.deepEqual(off, { ok: true, skipped: 'disabled', results: [] }, 'TCK_PREGEN 关 → 零读零写');
  const cardOff = await pregen.runTckPregenerateTick({
    now: dueNow(),
    env: { TCK_CARD: '0', TCK_PREGEN: '1', STORE_DATA_DIR: process.env.STORE_DATA_DIR },
    actors: ['a'],
    deps: { collect: touched, generate: touched, store: touched },
  });
  assert.equal(cardOff.skipped, 'disabled', 'TCK_CARD 关 → 零读零写');
  const early = await pregen.runTckPregenerateTick({
    now: dueNow(-60_000),
    env: testEnv(),
    actors: ['a'],
    deps: { collect: touched, generate: touched, store: touched },
  });
  assert.deepEqual(early, { ok: true, skipped: 'out_of_window', results: [] }, '07:30 前不跑');
});

// ==================== ② 窗口 ====================
test('② 窗口（due 语义）：07:30 前一毫秒不放行；到点/之后放行；本地日重算；非法时间 false', () => {
  const due = pregen.pregenerateDueAtOf(Date.now());
  assert.equal(Number.isFinite(due), true);
  assert.equal(pregen.shouldRunPregenerate(due - 1), false, '07:30 前一毫秒不放行');
  assert.equal(pregen.shouldRunPregenerate(due), true, '到点放行');
  assert.equal(pregen.shouldRunPregenerate(due + 60_000), true, '窗口后放行（进程错过窗口可补跑）');
  const yesterday = due - 24 * 60 * 60 * 1000;
  assert.equal(pregen.shouldRunPregenerate(yesterday - 60_000), false, '昨天 06:30 不算今天已到点');
  assert.equal(pregen.shouldRunPregenerate(yesterday), true, '昨天 07:30 按昨天本地日判定');
  assert.equal(pregen.shouldRunPregenerate('bad'), false);
  assert.equal(pregen.shouldRunPregenerate(NaN), false);
  assert.equal(pregen.shouldRunPregenerate(new Date(due), { hour: 23, minute: 59 }), false, '时刻可注入（23:59 未到）');
});

// ==================== ③ 幂等 ====================
test('③ 幂等：同一天同 actor 只生成一次（重复 tick → duplicate，不再调生成主流程）；跨天重新生成；状态落盘', async () => {
  const env = testEnv();
  const now = dueNow();
  let calls = 0;
  const saved = [];
  const deps = {
    collect: async () => ({ facts: [{ id: 'conv:main:m1', source: 'conversation', kind: 'qa', text: '今天要交周报' }], sourceRuns: [{ name: 'conversation', ok: true, count: 1, ms: 1 }] }),
    generate: async ({ facts }) => {
      calls += 1;
      assert.equal(facts.length, 1, '采集结果原样进生成主流程');
      return { ok: true, topicBasis: 'rule', topics: [], cards: [goodCard(H64('g1'))] };
    },
    store: () => ({ save: (input) => { saved.push(input); return { ok: true, created: true, record: { hash: input.hash } }; } }),
  };
  const first = await pregen.runTckPregenerateTick({ now, env, actors: ['demo-operator'], deps });
  assert.equal(first.ok, true);
  assert.equal(first.generated, 1);
  assert.equal(first.failed, 0);
  assert.equal(calls, 1);

  // 同一窗口内重复 tick（60s 轮询的下一轮）：幂等命中，不再调生成主流程
  const again = await pregen.runTckPregenerateTick({ now: now + 60_000, env, actors: ['demo-operator'], deps });
  assert.equal(again.generated, 0);
  assert.equal(again.duplicates, 1);
  assert.equal(again.failed, 0);
  assert.equal(calls, 1, '重复 tick 不再调生成主流程');

  // 跨天：新 dayKey → 重新生成一次
  const nextDay = await pregen.runTckPregenerateTick({ now: now + 24 * 60 * 60 * 1000, env, actors: ['demo-operator'], deps });
  assert.equal(nextDay.generated, 1);
  assert.equal(calls, 2);

  // 调度状态落盘：lastRunDay 已记，runs 两条（含 sourceRuns 与 hashes）
  const state = JSON.parse(fs.readFileSync(pregen.tckPregenerateSchedulePath(env), 'utf8'));
  assert.equal(state.version, pregen.PREGEN_SCHEDULE_VERSION);
  const runs = state.runs.filter((r) => r.actor === 'demo-operator');
  assert.equal(runs.length, 2);
  assert.ok(runs.every((r) => r.outcome === 'ok' && r.ok === true && r.hashes.length === 1));
  assert.equal(runs[0].sourceRuns.length, 1, 'sourceRuns 随运行记录落盘');
  assert.equal(saved.length, 2, '两次成功各存一张卡');
  assert.equal(saved[0].ownerId, 'demo-operator');
  assert.equal(saved[0].cardId, 'card.x');
});

// ==================== ④ 失败不阻塞 ====================
test('④ 失败不阻塞：单 actor 采集/生成失败 → tick 仍 ok、其它 actor 照常生成、失败记 runs（含 sourceRuns），当天不再重试', async () => {
  const env = testEnv();
  const now = dueNow();
  const deps = {
    collect: async ({ actor }) => {
      if (actor === 'bad-actor') throw new Error('conversation store down');
      return { facts: [{ id: 'f1', text: '素材' }], sourceRuns: [{ name: 'conversation', ok: true, count: 1, ms: 0 }] };
    },
    generate: async ({ facts }) => {
      if (!facts.length) throw new Error('generate exploded');
      return { ok: true, topicBasis: 'rule', topics: [], cards: [goodCard(H64('good'))] };
    },
    store: () => ({ save: (input) => ({ ok: true, created: true, record: { hash: input.hash } }) }),
  };
  const run = await pregen.runTckPregenerateTick({ now, env, actors: ['bad-actor', 'good-actor'], deps });
  assert.equal(run.ok, true, '任何失败都不阻塞整条 tick');
  assert.equal(run.generated, 1, '好 actor 照常生成');
  assert.equal(run.failed, 1, '坏 actor 计 failed');

  const state = JSON.parse(fs.readFileSync(pregen.tckPregenerateSchedulePath(env), 'utf8'));
  const bad = state.runs.find((r) => r.actor === 'bad-actor');
  assert.equal(bad.outcome, 'failed');
  assert.equal(bad.ok, false);
  assert.equal(bad.hashes.length, 0);
  assert.match(bad.error, /generate exploded/, '生成失败原因落盘');
  assert.equal(bad.sourceRuns.length, 1, '采集失败也记 sourceRuns');
  assert.equal(bad.sourceRuns[0].ok, false);
  assert.match(bad.sourceRuns[0].error, /conversation store down/);
  assert.equal(bad.pending, undefined, 'pending 占位已被最终结果替换');

  // 失败也占用当天（同一天至多尝试一次）：不再每 60s 重复打模型，用户可手动生成兜底
  const retry = await pregen.runTckPregenerateTick({ now: now + 120_000, env, actors: ['bad-actor'], deps });
  assert.equal(retry.duplicates, 1, '当天不再重试');
  assert.equal(retry.failed, 0);
});

test('④b 生成成功但无卡（无素材/选题为空）→ no_card 不算失败；sourceRuns 留痕', async () => {
  const env = testEnv();
  const deps = {
    collect: async () => ({ facts: [], sourceRuns: [{ name: 'conversation', ok: true, count: 0, skipped: true, ms: 0 }] }),
    generate: async () => ({ ok: true, topicBasis: 'rule', topics: [], cards: [] }),
    store: () => { throw new Error('无卡不应触存储'); },
  };
  const run = await pregen.runTckPregenerateTick({ now: dueNow(), env, actors: ['quiet-actor'], deps });
  assert.equal(run.ok, true);
  assert.equal(run.noCard, 1);
  assert.equal(run.failed, 0);
  const state = JSON.parse(fs.readFileSync(pregen.tckPregenerateSchedulePath(env), 'utf8'));
  const entry = state.runs.find((r) => r.actor === 'quiet-actor');
  assert.equal(entry.outcome, 'no_card');
  assert.equal(entry.ok, true);
  assert.equal(entry.sourceRuns[0].skipped, true);
});

// ==================== ⑤ 结果入卡片包存储 ====================
test('⑤ 结果入卡片包存储：预生成保存走同一存储（真实 store），today 清单立即可读、包可取', async () => {
  const env = testEnv();
  const realStore = createTckBundleStore({ dir: path.join(env.STORE_DATA_DIR, 'tck'), dailyLimit: 3 });
  const hash = H64('pregen');
  const deps = {
    collect: async () => ({ facts: [{ id: 'f1', text: '素材' }], sourceRuns: [{ name: 'conversation', ok: true, count: 1, ms: 0 }] }),
    generate: okGenerate(hash),
    store: () => realStore,
  };
  const run = await pregen.runTckPregenerateTick({ now: dueNow(), env, actors: ['store-actor'], deps });
  assert.equal(run.generated, 1);
  const listed = realStore.list({ ownerId: 'store-actor' });
  assert.equal(listed.ok, true);
  assert.equal(listed.items.length, 1, 'today 清单直接读到预生成卡（开页不等 7–15 秒）');
  assert.equal(listed.items[0].hash, hash);
  const got = realStore.get({ hash, ownerId: 'store-actor' });
  assert.equal(got.ok, true);
  assert.deepEqual(got.zip, Buffer.from('zip-bytes'), '包内容与生成主流程产物一致');
});

// ==================== ⑥ 复用生成主流程 ====================
test('⑥ 复用生成主流程：默认生成器就是已完成主流程 generateTckCards（事实核对/闸门/审批同一路径，零旁路）', () => {
  assert.equal(pregen.defaultGenerate, generateTckCards);
});

// ==================== ⑦ 例程驱动接线 ====================
test('⑦ 例程驱动接线：runRoutinesTick 每轮附跑预生成；双门控关时 skipped=disabled；tick 抛错不影响附跑', async () => {
  const calls = [];
  const fakeTick = () => ({ status: 200, body: { object: 'routines-tick', totals: { owners: 0, claimed: 0, executed: 0, failed: 0 } } });
  const fakePregenerate = (args) => { calls.push(args); return { ok: true, skipped: 'disabled' }; };
  const env = { STORE_DATA_DIR: process.env.STORE_DATA_DIR };
  const run = driver.runRoutinesTick({ now: 1234567890, tick: fakeTick, pregenerate: fakePregenerate, env });
  assert.equal(run.ok, true);
  assert.deepEqual(run.result, { status: 200, body: { object: 'routines-tick', totals: { owners: 0, claimed: 0, executed: 0, failed: 0 } } }, '例程结果形状不变');
  await run.pregen;
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { now: 1234567890, env, actors: [] }, '预生成收到 now/env/actor 清单');

  // 默认接线：双门控全关 → 真实预生成 skipped=disabled（不读不写存储）
  const real = driver.runRoutinesTick({ now: Date.now(), tick: fakeTick, env });
  assert.equal(real.ok, true);
  const pregenResult = await real.pregen;
  assert.equal(pregenResult.ok, true);
  assert.equal(pregenResult.skipped, 'disabled');

  // tick 抛错：例程结果收敛 ok:false，附跑预生成照常执行（互不阻塞）
  const broken = driver.runRoutinesTick({ now: 1, tick: () => { throw new Error('store down'); }, pregenerate: fakePregenerate, env });
  assert.equal(broken.ok, false);
  assert.match(broken.error, /store down/);
  assert.equal(broken.result, undefined);
  await broken.pregen;
  assert.equal(calls.length, 2, 'tick 失败不阻塞附跑预生成');

  // 预生成自身抛错：收敛为 pregen {ok:false}，不影响 run.ok
  const badPregen = driver.runRoutinesTick({ now: 2, tick: fakeTick, pregenerate: () => { throw new Error('pregen exploded'); }, env });
  assert.equal(badPregen.ok, true, '预生成失败不反向影响例程结果');
  const settled = await badPregen.pregen;
  assert.equal(settled.ok, false);
  assert.match(settled.error, /pregen exploded/);
});

// ==================== 合流：生产路径委托应用层（cc 2026-12-06） ====================
test('合流：未注入 deps 时委托 application/tckPregen（单一实现、不写本模块调度文件、无活跃者不调模型）', async () => {
  const { businessTimeZone } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'businessDay.js')).href);
  const sub = fs.mkdtempSync(path.join(dir, 'delegate-'));
  const hourNow = Number(new Intl.DateTimeFormat('en-GB', { timeZone: businessTimeZone({}), hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  const off = (hourNow + 3) % 24;
  const env = { TCK_CARD: '1', TCK_PREGEN: '1', STORE_DATA_DIR: sub, TCK_PREGEN_MORNING_HOUR: String(off), TCK_PREGEN_EVENING_HOUR: String(off) };
  const run = await pregen.runTckPregenerateTick({ env, actors: ['someone'] });
  assert.equal(run.delegated, 'application/tckPregen');
  assert.equal(run.skipped, 'out_of_window', '窗口由应用层（业务时区早/晚整点）判定');
  assert.equal(fs.existsSync(pregen.tckPregenerateSchedulePath(env)), false, '委托路径不写 tck-pregenerate.json');
  const disabled = await pregen.runTckPregenerateTick({ env: { ...env, TCK_PREGEN: '0' }, actors: ['someone'] });
  assert.equal(disabled.skipped, 'disabled');
  assert.equal(disabled.delegated, undefined, '关态在委托前直接返回');
});
