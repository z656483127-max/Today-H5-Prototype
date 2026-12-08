// ds-p1-push-dedup.test.mjs —— P1-3「同一任务可能重复推送」DSH 冻结反例（TDD 红灯）。
// 基线：c278c1c（test:p5 全量 1795/1795 绿）。本文件修复前应为红（缺陷存在），Codex 修复后应转绿。
//
// 【缺陷现状（只读确认 @c278c1c，见 Codex 全局复盘「先修的五组问题 · P1 手动推送重复」行）】
//   · server/tomorrow/pushService.js deliver()（:262-297）：发送前只有一次非原子复查
//     `snapshot.sentKeys.has(dedupKey)`（:266）；收据（markSent → sent[] 落盘）在 fetch 成功之后
//     才写（:295），且 markSent 返回值被忽略（收据写失败静默）。
//   · app/api/tomorrow/push/route.js:64 每个手动 POST {action:'send'} 请求直接调 deliver。
//   已实测两个现象：
//     a) 同账号、同任务、同日期的两个手动发送请求重叠 → 两个 deliver 都在收据落盘前通过复查
//        → 替身发送器收到 2 次；
//     b) 首次投递成功后收据写失败仍报成功（sent[] 未落盘）→ 重试再次通过复查 → 又送 1 次。
//   复盘验收口径：同一任务并发时只有一个请求取得发送资格；供应商已可能收到但回执无法持久化时
//   进入待核对状态，重试不产生第二次投递。
//
// 【冻结契约（Codex 按此修复；本文件是 P1-3 手动推送去重的唯一验收口径）】
//   C1 幂等去重：同（actor, taskId, 本地日期）的手动发送并发/重叠 → 替身发送器（fetchImpl）
//      恰好收到 1 次投递；且两个返回结果中恰好一个可宣称 sent>0，另一个必须是 dedup 跳过
//      /无投递（不得双双报 sent=1）。
//   C2 收据写失败：首次投递已成功（替身已收到 1 次），但收据（sent[] 落盘）写失败后，
//      以「发送成功状态」为准（发送资格标记必须先于投递持久化）——重试不得再投递
//      （替身总计仍为 1 次，0 额外发送）；重试结果允许 fail-closed（ok:false，如待核对/
//      存储错误）或 dedup 跳过，但不允许报告新的成功投递。
//   C3 不同任务同日、不同日期同任务、不同 actor 同任务同日：各自独立去重键 → 各自投递
//      1 次（修复不得过度去重）。
//   C4 顺序重复：同一键顺序第二次调用必须 dedup 跳过（reason:'dedup'），替身总数保持 1。
//
// 【反例断言（本文件冻结 7 个 test）】
//   1) 并发两个相同发送（同 actor/taskId/日期）→ 替身恰好 1 次，结果只有一个 sent>0 —— 现在红
//   2) 发送成功 + 收据写失败（瞬时 .lock 竞争，故障恢复后重试）→ 重试 0 额外发送、
//      不报新的成功投递                                                       —— 现在红
//   3) 不同任务同日 → 各自 1 次                                               —— 现在绿（护栏）
//   4) 同任务不同日期 → 各自 1 次                                              —— 现在绿（护栏）
//   5) 不同 actor 同任务同日 → 各自 1 次                                       —— 现在绿（护栏）
//   6) 顺序重复发送 → 第二次 dedup 跳过、替身总数 1                             —— 现在绿（护栏）
//   7) 同 actor/任务/日期（同日内分钟级抖动）生成同一去重键                     —— 现在绿（护栏）
//
// 现状预测（@c278c1c）：1)、2) 红（缺陷存在），3)–7) 绿 → 2 红 5 绿。
// 运行（仓库根）：node --test server/tomorrow/ds-p1-push-dedup.test.mjs
// 接绿要求（Codex）：按 C1–C4 修复（发送资格标记先于投递持久化；收据失败进入待核对且重试不重发）
//   后全部 7 个 test 转绿；修复不得破坏 C3/C4 护栏（过度去重同样判红）。
// 本文件只写测试、不改产品代码、不改 package.json、不启服务、不联网、不写仓库 data/。
// =========================================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPushService, deriveVapidPublic } from './pushService.js';

// ---- 固定 VAPID 密钥（与 pushService.test.mjs G4-fix 同源，消除随机 flake）----
const VAPID_PRIV = 'stCQxLlu2vCZuER_t1d57e8UF30wVK6LcsZrj0zKRUc';
const VAPID_PUB = deriveVapidPublic(VAPID_PRIV);
const VAPID = { subject: 'mailto:admin@example.com', publicKey: VAPID_PUB, privateKey: VAPID_PRIV };

// ---- 替身订阅（静态密钥对 + 假 endpoint；替身发送器 = fetchImpl，真发不出网络）----
const subEcdh = crypto.createECDH('prime256v1');
subEcdh.generateKeys();
const SUB = {
  endpoint: 'https://push.example/ds-p1',
  keys: {
    p256dh: subEcdh.getPublicKey(null, 'uncompressed').toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  },
};

const DAY = 24 * 60 * 60 * 1000;
const NOW_MS = Date.parse('2026-12-01T09:00:00.000Z');

// 每个用例独立临时数据目录 + 独立替身发送器（onCall(n, storePath)：第 n 次替身调用时注入故障）
function newService({ onCall } = {}) {
  const storePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ds-p1-push-')), 'push-subscriptions.json');
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (typeof onCall === 'function') onCall(calls.length, storePath);
    return { status: 201 }; // 替身供应商：投递成功（2xx）
  };
  const svc = createPushService({ env: { PUSH_SUBSCRIPTIONS_PATH: storePath }, fetchImpl });
  return { svc, storePath, calls };
}

// 模拟 route.js:64 的一次手动发送（同 actor/taskId/日期 → 同去重键）
function manualSend(svc, { actor, taskId, nowMs = NOW_MS }) {
  return svc.deliver({
    actor,
    payload: { title: 'Tomorrow 提醒', body: '有一件事现在该推给你：' + taskId },
    target: '/tomorrow.html?tab=tasks&taskId=' + encodeURIComponent(taskId),
    dedupKey: svc.dedupKeyOf({ actor, taskId, nowMs }),
    vapid: VAPID,
  });
}

// ==================================================================================
// 一、C1 幂等去重：并发/重叠 → 替身恰好 1 次（现在红：两个 deliver 都先过复查再写收据）
// ==================================================================================

test('P1-3 C1 并发重叠：同 actor/taskId/日期两个手动发送并发 → 替身恰好 1 次', async () => {
  const { svc, calls } = newService();
  const actor = 'alice';
  const taskId = 'task-race';
  assert.equal(svc.upsertSubscription({ actor, subscription: SUB }).ok, true);
  const key = svc.dedupKeyOf({ actor, taskId, nowMs: NOW_MS });
  const req = { actor, payload: { title: 't', body: 'b' }, target: '/x', dedupKey: key, vapid: VAPID };
  const [r1, r2] = await Promise.all([svc.deliver(req), svc.deliver(req)]);
  assert.equal(
    calls.length,
    1,
    `并发两个同键手动发送必须只投递 1 次（只有一个请求取得发送资格），实际替身收到 ${calls.length} 次`,
  );
  const claimed = [r1, r2].filter((r) => r && r.sent > 0).length;
  assert.equal(
    claimed,
    1,
    `两个结果中恰好一个可宣称 sent>0，实际 ${claimed} 个：r1=${JSON.stringify(r1)} r2=${JSON.stringify(r2)}`,
  );
});

// ==================================================================================
// 二、C2 收据写失败：已成功发送后重试不得重发（现在红：markSent 失败被静默，重试再送）
// ==================================================================================

test('P1-3 C2 收据写失败：已成功发送后重试 0 额外发送、不报新的成功投递', async () => {
  const { svc, storePath, calls } = newService({
    onCall: (n) => {
      if (n !== 1) return;
      // 首次替身调用时制造瞬时收据写竞争：占用 .lock，使投递成功后的收据写
      // （withLock openSync 'wx'）EEXIST 失败。若实现持锁跨越投递（.lock 已存在），
      // EEXIST 属预期，忽略即可——此时收据可正常落盘，后续重试同样不得重发。
      try { fs.writeFileSync(storePath + '.lock', 'transient-busy', { flag: 'wx' }); } catch (_) { /* ignore */ }
    },
  });
  const actor = 'alice';
  const taskId = 'task-receipt';
  assert.equal(svc.upsertSubscription({ actor, subscription: SUB }).ok, true);
  const key = svc.dedupKeyOf({ actor, taskId, nowMs: NOW_MS });
  const req = { actor, payload: { title: 't', body: 'b' }, target: '/x', dedupKey: key, vapid: VAPID };
  await svc.deliver(req);
  assert.equal(calls.length, 1, '首次投递：替身必须已收到 1 次（供应商已可能收到）');
  try { fs.unlinkSync(storePath + '.lock'); } catch (_) { /* ignore */ } // 瞬时故障恢复
  const retry = await svc.deliver(req);
  assert.equal(
    calls.length,
    1,
    `收据写失败后的重试不得再投递（以发送成功状态为准，不依赖收据），替身总数应为 1，实际 ${calls.length}`,
  );
  assert.ok(
    !(retry && retry.ok && retry.sent > 0),
    '重试不得报告新的成功投递（允许 ok:false 待核对/dedup 跳过）：' + JSON.stringify(retry),
  );
});

// ==================================================================================
// 三、C3/C4 护栏：不同任务/日期/actor 各自发送；顺序重复跳过（现在绿，修复后必须保持绿）
// ==================================================================================

test('P1-3 C3 护栏：不同任务同日 → 各自投递 1 次（不得过度去重）', async () => {
  const { svc, calls } = newService();
  const actor = 'alice';
  assert.equal(svc.upsertSubscription({ actor, subscription: SUB }).ok, true);
  const a = await manualSend(svc, { actor, taskId: 'task-a' });
  const b = await manualSend(svc, { actor, taskId: 'task-b' });
  assert.equal(calls.length, 2, `不同任务应各自发送，替身应收到 2 次，实际 ${calls.length}`);
  assert.equal(a.sent, 1);
  assert.equal(b.sent, 1);
});

test('P1-3 C3 护栏：同任务不同日期 → 各自投递 1 次（不得过度去重）', async () => {
  const { svc, calls } = newService();
  const actor = 'alice';
  const taskId = 'task-daily';
  assert.equal(svc.upsertSubscription({ actor, subscription: SUB }).ok, true);
  const a = await manualSend(svc, { actor, taskId, nowMs: NOW_MS - 2 * DAY });
  const b = await manualSend(svc, { actor, taskId, nowMs: NOW_MS });
  assert.equal(calls.length, 2, `不同日期应各自发送，替身应收到 2 次，实际 ${calls.length}`);
  assert.equal(a.sent, 1);
  assert.equal(b.sent, 1);
});

test('P1-3 C3 护栏：不同 actor 同任务同日 → 各自投递 1 次（不得过度去重）', async () => {
  const { svc, calls } = newService();
  const taskId = 'task-actor';
  assert.equal(svc.upsertSubscription({ actor: 'alice', subscription: SUB }).ok, true);
  assert.equal(svc.upsertSubscription({ actor: 'bob', subscription: SUB }).ok, true);
  const a = await manualSend(svc, { actor: 'alice', taskId });
  const b = await manualSend(svc, { actor: 'bob', taskId });
  assert.equal(calls.length, 2, `不同 actor 应各自发送，替身应收到 2 次，实际 ${calls.length}`);
  assert.equal(a.sent, 1);
  assert.equal(b.sent, 1);
});

test('P1-3 C4 护栏：同键顺序重复 → 第二次 dedup 跳过，替身总数 1', async () => {
  const { svc, calls } = newService();
  const actor = 'alice';
  const taskId = 'task-seq';
  assert.equal(svc.upsertSubscription({ actor, subscription: SUB }).ok, true);
  const key = svc.dedupKeyOf({ actor, taskId, nowMs: NOW_MS });
  const req = { actor, payload: { title: 't', body: 'b' }, target: '/x', dedupKey: key, vapid: VAPID };
  const first = await svc.deliver(req);
  const second = await svc.deliver(req);
  assert.equal(calls.length, 1, `顺序重复应只投递 1 次，替身实际收到 ${calls.length} 次`);
  assert.equal(first.sent, 1);
  assert.equal(second.reason, 'dedup');
});

test('P1-3 C3 护栏：同 actor/任务/日期 → 去重键一致（同日内分钟级抖动同一键）', () => {
  const { svc } = newService();
  const k1 = svc.dedupKeyOf({ actor: 'alice', taskId: 't', nowMs: NOW_MS });
  const k2 = svc.dedupKeyOf({ actor: 'alice', taskId: 't', nowMs: NOW_MS + 5 * 60 * 1000 });
  assert.equal(k1, k2, '同日内不同时刻（分钟级抖动）必须归一到同一去重键');
  const k3 = svc.dedupKeyOf({ actor: 'alice', taskId: 't2', nowMs: NOW_MS });
  assert.notEqual(k1, k3, '不同任务必须生成不同去重键');
});
