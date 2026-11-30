// M09 通知频控：推送间隔下限 intervalThrottle（4次/6h 舒适上限的最小实现，缺省 90 分钟一条）
// O21 追加（简报时间偏好 defer9）：defer9Check 纯函数 + guardianTick 接线，用例追加于 M09 之后。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// O21 追加：env 须在 pushGuardian 模块求值前设置（其传递依赖 store/index.js 在模块求值时就按 env 选后端与数据目录），
// 故改为顶层 await 动态导入；M09 的 intervalThrottle 为纯函数，不受影响。
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guardian-'));
process.env.STORE_BACKEND = 'json';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.PUSH_SUBSCRIPTIONS_PATH = path.join(dir, 'push-subscriptions.json');
// G4-fix：固定测试密钥（与 pushService.test.mjs 同源，消除随机密钥 flake）
process.env.PUSH_VAPID_PRIVATE = 'stCQxLlu2vCZuER_t1d57e8UF30wVK6LcsZrj0zKRUc';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { intervalThrottle, defer9Check, guardianTick } = await import('./pushGuardian.js');
const { store } = await import('../store/index.js');

const MIN = 60 * 1000;

test('M09 intervalThrottle：无上次推送记录 → 放行', () => {
  const r1 = intervalThrottle({ lastPushAt: null, now: Date.now() });
  assert.equal(r1.blocked, false);
  assert.equal(r1.waitMs, 0);
  const r2 = intervalThrottle({ now: Date.now() });
  assert.equal(r2.blocked, false, '缺省 lastPushAt 同样放行');
});

test('M09 intervalThrottle：间隔内 → blocked + waitMs=剩余', () => {
  const now = Date.now();
  const r = intervalThrottle({ lastPushAt: new Date(now - 30 * MIN).toISOString(), now });
  assert.equal(r.blocked, true);
  assert.equal(r.waitMs, 60 * MIN, '缺省 90 分钟间隔，已过 30 分钟 → 剩 60 分钟');
});

test('M09 intervalThrottle：间隔外 → 放行；自定义 minIntervalMs 生效', () => {
  const now = Date.now();
  const r = intervalThrottle({ lastPushAt: new Date(now - 91 * MIN).toISOString(), now });
  assert.equal(r.blocked, false);
  assert.equal(r.waitMs, 0);
  const r2 = intervalThrottle({ lastPushAt: now - 5 * 1000, now, minIntervalMs: 10 * 1000 });
  assert.equal(r2.blocked, true);
  assert.equal(r2.waitMs, 5 * 1000, '10 秒间隔，已过 5 秒 → 剩 5 秒');
});

test('M09 intervalThrottle：非法 lastPushAt 不误拦（fail-open）', () => {
  const r = intervalThrottle({ lastPushAt: 'not-a-date', now: Date.now() });
  assert.equal(r.blocked, false);
});

// ============ O21 简报时间偏好（defer9，追加） ============

const at9 = (y, m, d) => new Date(y, m, d, 9, 0, 0, 0).getTime();
const DEFER9_TEXT = '明天的事明天 9 点再推'; // public/tomorrow.html PREF_TEXT.defer9

test('O21 defer9Check：含「9 点」且「明天」→ deferUntilNext9；9 点还没到 → 今天 9 点', () => {
  const now = new Date(2026, 0, 5, 8, 30, 0, 0);
  const r = defer9Check({ now, prefs: [{ id: 'p1', ownerId: 'a', text: DEFER9_TEXT }] });
  assert.equal(r.deferUntilNext9, true);
  assert.equal(r.next9Ms, at9(2026, 0, 5), '没过 9 点 → 今天 9:00');
});

test('O21 defer9Check：今天 9 点已过 → 放行（审核 HIGH 修正：原实现 9 点后全天拦）', () => {
  const after = defer9Check({ now: new Date(2026, 0, 5, 10, 30, 0, 0), prefs: [DEFER9_TEXT] });
  assert.equal(after.deferUntilNext9, false, '10:30 必须放行（原 bug：说成明天 9 点=永不推送）');
  const lateNight = defer9Check({ now: new Date(2026, 0, 31, 22, 0, 0, 0), prefs: [{ text: DEFER9_TEXT }] });
  assert.equal(lateNight.deferUntilNext9, false, '22:00 放行');
});

test('O21 defer9Check：9 点整 = 窗口打开（放行），「明早 9点」变体同样命中', () => {
  const atNine = defer9Check({ now: new Date(2026, 0, 5, 9, 0, 0, 0), prefs: [{ text: '明早 9点 再推' }] });
  assert.equal(atNine.deferUntilNext9, false, '9:00 整窗口打开');
});

test('O21 defer9Check：无匹配文案 / 空 prefs → deferUntilNext9=false', () => {
  const now = new Date(2026, 0, 5, 8, 0, 0, 0);
  assert.deepEqual(defer9Check({ now, prefs: [] }), { deferUntilNext9: false });
  assert.equal(defer9Check({ now, prefs: [{ text: '晚上 10 点后不推新卡（急事除外）' }] }).deferUntilNext9, false, '10 点不是 9 点');
  assert.equal(defer9Check({ now, prefs: [{ text: '明天再说' }] }).deferUntilNext9, false, '有明天无 9 点');
  assert.equal(defer9Check({ now, prefs: [{ text: '9 点开会' }] }).deferUntilNext9, false, '有 9 点无明天/明早');
});

test('O21 guardianTick 接线：defer9 偏好开且未到 9 点 → skipped=defer9（G8/G7 之后）', async () => {
  const actor = 'demo-actor';
  fs.writeFileSync(process.env.PUSH_SUBSCRIPTIONS_PATH, JSON.stringify({
    version: 1,
    subs: [{ actor, endpoint: 'https://push.example/s1', p256dh: 'x', auth: 'y', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
    sent: [],
  }));
  store.explicitPrefs.create({ id: 'pref-defer9', ownerId: actor, text: DEFER9_TEXT });
  const r = await guardianTick({ actor, nowMs: new Date(2026, 0, 5, 8, 30, 0, 0).getTime() });
  assert.equal(r.ok, true);
  assert.equal(r.skipped, 'defer9');
  assert.equal(r.note, '简报时间偏好：9 点再推');
});
