// 提醒时机反馈（cc 2026-12-09，对齐 Today「发送时机合适吗？时机合适 / 时机不合适」）：记下 → 学到要避开的时段 → 推送判断挪时段；到点的不挪。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'timing-fb-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_TIMING_FEEDBACK_PATH = path.join(dir, 'timing-feedback.json');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');

const { timingProfileOf, timingHold, bucketOfHour, hourIn } = await import('./timingProfile.js');
const { createTimingFeedbackStore } = await import('./timingFeedbackStore.js');
const { recordTimingFeedback, learnedTiming } = await import('./application/timingFeedback.js');

// 北京时间 → UTC ISO
const bj = (d, h, m = 0) => new Date(Date.UTC(2026, 11, d, h - 8, m)).toISOString();

test('时段：按业务时区小时分 7 段', () => {
  assert.equal(bucketOfHour(7), '早上');
  assert.equal(bucketOfHour(23), '晚上');
  assert.equal(bucketOfHour(3), '深夜');
  assert.equal(hourIn(Date.parse(bj(9, 7, 30))), 7);
});

test('口径：同一时段不合适 ≥2 且 ≥ 合适的 2 倍才避开；太早/太晚给提前量建议；窗口外的不算', () => {
  const now = Date.parse(bj(9, 12));
  const items = [
    { verdict: 'poor', deliveredAt: bj(7, 7), reason: 'too_early' }, { verdict: 'poor', deliveredAt: bj(8, 7, 20), reason: 'too_early' },
    { verdict: 'poor', deliveredAt: bj(8, 15) }, { verdict: 'well', deliveredAt: bj(8, 16) },
    { verdict: 'poor', deliveredAt: '2026-01-01T00:00:00Z' },
  ];
  const p = timingProfileOf(items, { now });
  assert.deepEqual(p.avoid, ['早上']);
  assert.deepEqual(p.buckets['早上'], { well: 0, poor: 2 });
  assert.deepEqual(p.buckets['下午'], { well: 1, poor: 1 }, '一比一不避开');
  assert.equal(p.leadShift, 'later');
  assert.equal(p.n, 4, '60 天外的不算');
});

test('挪时段：避开的时段里不主动推、挪到下一个合适时段；2 小时内到点的照常', () => {
  const profile = { avoid: ['早上'] };
  const at7 = Date.parse(bj(9, 7, 30));
  const h = timingHold({ id: 't1' }, { now: at7, profile });
  assert.equal(h.hold, true);
  assert.equal(h.code, 'not_now', '走已有的「当前时机」软约束，可协商');
  assert.equal(h.nextBucket, '上午');
  assert.match(h.reason, /早上提醒不合适，挪到上午再给/);
  assert.equal(timingHold({ id: 't2', dueAt: at7 + 3600e3 }, { now: at7, profile }), null, '1 小时后到点：不挪');
  assert.equal(timingHold({ id: 't3' }, { now: Date.parse(bj(9, 10)), profile }), null, '不在避开时段');
  assert.equal(timingHold({ id: 't4' }, { now: at7, profile: null }), null);
  assert.equal(timingHold({ id: 't5', dueAt: null }, { now: at7, profile }).hold, true, 'dueAt:null 不是到点（Number(null)=0 曾全被豁免，交叉验证抓到）');
  assert.equal(timingHold({ id: 't6', dueAt: '' }, { now: at7, profile }).hold, true);
  assert.equal(timingHold({ id: 't7', dueAt: new Date(at7 + 3600e3).toISOString() }, { now: at7, profile }), null, 'ISO 串 1 小时后到点：不挪');
});

test('存储+门面：同一目标以最后一次为准；非法输入 400 口径；学到的口径可读', () => {
  const store = createTimingFeedbackStore({ now: () => Date.parse(bj(9, 12)) });
  assert.equal(store.record('tf-a', { targetKind: 'push', targetId: 'p1', verdict: 'meh' }).code, 'invalid_input');
  assert.equal(store.record('tf-a', { targetKind: 'push', targetId: 'p1', verdict: 'well', reason: 'too_early' }).code, 'invalid_input', '合适就没有太早太晚');
  assert.equal(store.record('tf-a', { targetKind: 'push', targetId: 'p1', verdict: 'poor', deliveredAt: '2099-01-01T00:00:00Z' }).code, 'invalid_input');
  assert.equal(store.record('tf-a', { targetKind: 'push', targetId: 'p1', verdict: 'well', deliveredAt: bj(8, 7) }).ok, true);
  assert.equal(store.record('tf-a', { targetKind: 'push', targetId: 'p1', verdict: 'poor', deliveredAt: bj(8, 7) }).ok, true);
  assert.equal(store.list('tf-a').length, 1, '同一目标改主意只留最后一次');
  assert.equal(store.record('tf-a', { targetKind: 'push', targetId: 'p2', verdict: 'poor', deliveredAt: 5 }).code, 'invalid_input', 'deliveredAt 只收 ISO 串');
  const r = recordTimingFeedback('tf-a', { targetKind: 'task', targetId: 'task-9', verdict: 'poor', reason: 'bad_moment', deliveredAt: bj(9, 7, 10) }, { store });
  assert.equal(r.ok, true);
  assert.deepEqual(r.learned.avoid, ['早上']);
  assert.equal(learnedTiming('tf-other', { store }).n, 0, '别人的不算');
});

test('接线：推送判断的上下文带上时机口径，刹车在避开时段挂 not_now（源码核对）', () => {
  const inputs = fs.readFileSync(new URL('./readModels/pushInputs.js', import.meta.url), 'utf8');
  assert.match(inputs, /timing: timingOf\(actor, now\)/);
  const brake = fs.readFileSync(new URL('./brakePolicy.js', import.meta.url), 'utf8');
  assert.match(brake, /timingHold\(task,\{now:ctx\.now/);
  const purge = fs.readFileSync(new URL('./application/ownerPurge.js', import.meta.url), 'utf8');
  assert.match(purge, /'timing-feedback','TOMORROW_TIMING_FEEDBACK_PATH','timing-feedback\.json'/);
});

test('刹车真跑：避开时段 → hold not_now（可协商「这条其实该告诉我」）；没口径/快到点 → 照常', async () => {
  const { reviewNotificationBrake } = await import('./brakePolicy.js');
  const { defaultFeedbackStore } = await import('./feedback.js');
  const now = Date.parse(bj(9, 7, 30));
  const ctx = { actor: 'tf-brake', now, fbS: defaultFeedbackStore().fresh(), suppressionRules: [], timing: { avoid: ['早上'] } };
  const task = { id: 'task-1', status: 'succeeded', taskType: 'plan', result: {} };
  const held = reviewNotificationBrake(task, ctx, { scene: 'work', hour: 10 });
  assert.equal(held.hold, true);
  assert.equal(held.code, 'not_now');
  assert.equal(held.source, 'timing_feedback');
  assert.equal(held.canOverride, true);
  assert.equal(reviewNotificationBrake(task, { ...ctx, timing: null }, { scene: 'work', hour: 10 }).hold, false);
  assert.equal(reviewNotificationBrake({ ...task, dueAt: now + 1800e3 }, ctx, { scene: 'work', hour: 10 }).hold, false, '半小时后到点：照常');
});

test('导出：本人的时机反馈原始记录（不带 actor、不含别人的）', async () => {
  const { timingFeedbackForExport } = await import('./application/timingFeedback.js');
  const store = createTimingFeedbackStore({ now: () => Date.parse(bj(9, 12)) });
  store.record('tf-x', { targetKind: 'card', targetId: 'c1', verdict: 'well' });
  store.record('tf-y', { targetKind: 'card', targetId: 'c1', verdict: 'poor' });
  const rows = timingFeedbackForExport('tf-x', { store });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actor, undefined);
  const exp = fs.readFileSync(new URL('../../app/api/tomorrow/export/route.js', import.meta.url), 'utf8');
  assert.match(exp, /timingFeedback = timingFeedbackForExport\(actor\)/);
});

test('第二步隐式口味：他自己发消息的时段 → 从不在的时段先不主动推、挪到他常在的下一个时段；样本不够不下结论；到点提醒不挪；明说不合适优先', async () => {
  const { activityOf, timingProfileOf, timingHold } = await import('./timingProfile.js');
  const zone = 'Asia/Shanghai';
  const now = Date.parse('2026-12-20T12:00:00Z'); // 北京 20:00 傍晚
  const at = (day, hour) => Date.UTC(2026, 11, day, hour - 8, 10); // 北京时间 day 日 hour 点
  const times = [];
  for (let d = 10; d <= 19; d++) { times.push(at(d, 8), at(d, 8), at(d, 13), at(d, 22)); } // 早上、中午、晚上常在；上午/下午/傍晚从不在
  const act = activityOf(times, { now, zone });
  assert.ok(act.days >= 7 && act.events >= 30);
  assert.deepEqual(act.quiet.sort(), ['上午', '下午', '傍晚', '深夜'].sort());
  assert.ok(act.active.includes('晚上') && act.active.includes('早上'));
  const p = timingProfileOf([], { now, zone, activity: act });
  const hold = timingHold({ dueAt: null }, { now, zone, profile: p });
  assert.equal(hold.source, 'timing_activity'); assert.equal(hold.bucket, '傍晚'); assert.equal(hold.nextBucket, '晚上');
  assert.match(hold.reason, /傍晚你一般不在，挪到晚上/);
  assert.equal(timingHold({ dueAt: now + 3600e3 }, { now, zone, profile: p }), null, '到点/快到点的提醒不挪');
  const few = activityOf(times.slice(0, 10), { now, zone });
  assert.deepEqual([few.quiet, few.active], [[], []], '样本不够不下结论');
  const explicit = timingProfileOf([{ verdict: 'poor', reason: 'bad_moment', deliveredAt: new Date(now - 86400e3).toISOString() }, { verdict: 'poor', reason: 'bad_moment', deliveredAt: new Date(now - 2 * 86400e3).toISOString() }], { now, zone, activity: act });
  const h2 = timingHold({ dueAt: null }, { now, zone, profile: explicit });
  assert.equal(h2.source, 'timing_feedback', '他明说过不合适的优先'); assert.ok(!explicit.quiet.includes('傍晚'));
  const src = (await import('node:fs')).readFileSync(new URL('./readModels/pushInputs.js', import.meta.url), 'utf8');
  assert.match(src, /activityOf\(createMessageStore\(\)\.userEpisodes\(\{ actor, limit: 2000 \}\)\.map\(\(e\) => e\.ts\)/);
});

// B1（2026-12-13 DSH）：targetKind 跨端统一 canonical='task'。
// 经典版发 task、工作台发 card —— 同一目标必须只保留一条（最后一次为准），否则 across-surface 双计。
test('targetKind 跨端归一：card 与 task 视为同一目标，只保留最后一条', () => {
  const store = createTimingFeedbackStore();
  const actor = 'tf-kind-unify';
  assert.equal(store.record(actor, { targetKind: 'card', targetId: 'k1', verdict: 'well' }).ok, true);
  assert.equal(store.record(actor, { targetKind: 'task', targetId: 'k1', verdict: 'poor', reason: 'too_late' }).ok, true);
  const rows = store.list(actor).filter((x) => x.targetId === 'k1');
  assert.equal(rows.length, 1, '同一目标跨端只留一条');
  assert.equal(rows[0].targetKind, 'task', '落库/响应统一为 canonical task');
  assert.equal(rows[0].verdict, 'poor', '最后一次为准');
  // 反向顺序同样归一
  assert.equal(store.record(actor, { targetKind: 'task', targetId: 'k2', verdict: 'well' }).ok, true);
  assert.equal(store.record(actor, { targetKind: 'card', targetId: 'k2', verdict: 'poor', reason: 'too_early' }).ok, true);
  const rows2 = store.list(actor).filter((x) => x.targetId === 'k2');
  assert.equal(rows2.length, 1);
  assert.equal(rows2[0].targetKind, 'task');
  assert.equal(rows2[0].reason, 'too_early');
});

// B3（2026-12-13 DSH）：导出 fail-closed——存储损坏必须抛 storage_error（导出路由 503），不能静默空数组。
test('导出 fail-closed：时机存储损坏抛 storage_error；正常返回脱敏行', async () => {
  const { timingFeedbackForExport } = await import('./application/timingFeedback.js');
  assert.throws(
    () => timingFeedbackForExport('u1', { store: { listResult: () => ({ ok: false, code: 'storage_error', message: '坏' }) } }),
    (e) => e && e.code === 'storage_error',
  );
  const rows = timingFeedbackForExport('u1', {
    store: { listResult: () => ({ ok: true, items: [{ actor: 'u1', targetKind: 'task', targetId: 't1', verdict: 'well', at: '2026-12-10T00:00:00.000Z' }] }) },
  });
  assert.deepEqual(rows, [{ targetKind: 'task', targetId: 't1', verdict: 'well', at: '2026-12-10T00:00:00.000Z' }]);
});
