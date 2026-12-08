// 批次B：显式反馈最小作用域（记录/撤回/作用域/错误格式）+ 任务呈现状态落库（OWN 规则版）
// 每测试文件独立库：mkdtemp + STORE_BACKEND=sqlite + STORE_DATA_DIR/P5_STORE_PATH → 顶层 await 动态 import。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

await import('../store/index.js'); // 环境契约：隔离库就绪（反馈域不依赖 store 表，但按契约隔离）
const { createFeedbackStore, FEEDBACK_KINDS, validQuality } = await import('./feedback.js');
const { DEFER_TTL_MS, taskVisibleInFeed } = await import('./preferences.js');

let NOW = 1_700_000_000_000; // 可控 now 注入
const fb = createFeedbackStore({ filePath: path.join(dir, 'tomorrow-state.json'), now: () => NOW });

test('FB1 一条反馈只作用于对应 taskId/主题；撤回不影响其他', () => {
  assert.deepEqual(FEEDBACK_KINDS, ['not_interested', 'dismiss', 'rating', 'reaction'], '统一反馈模型（2026-11-30 圆桌：修反馈信道断链，卡片两类+消息 rating/reaction）');
  const a = fb.recordFeedback({ taskId: 't1', kind: 'not_interested', actor: 'u1' });
  const b = fb.recordFeedback({ taskId: 't2', kind: 'dismiss', actor: 'u1' });
  const c = fb.recordFeedback({ theme: 'daily', kind: 'dismiss', actor: 'u1' });
  assert.equal(a.ok, true);
  assert.ok(typeof a.feedback.feedbackId === 'string' && a.feedback.feedbackId.length > 0, '服务端生成 feedbackId');
  assert.equal(a.feedback.kind, 'not_interested');
  assert.equal(a.feedback.actor, 'u1');
  // 作用域：只命中对应 taskId / theme
  assert.deepEqual(fb.feedbackKindsFor({ taskId: 't1' }), ['not_interested'], '只命中 t1');
  assert.deepEqual(fb.feedbackKindsFor({ taskId: 't2' }), ['dismiss'], '只命中 t2');
  assert.deepEqual(fb.feedbackKindsFor({ theme: 'daily' }), ['dismiss'], '只命中 theme=daily');
  assert.deepEqual(fb.feedbackKindsFor({ taskId: 't1', theme: 'daily' }), [], '任务反馈不泄漏到主题查询');
  assert.deepEqual(fb.feedbackKindsFor({ theme: 'other' }), [], '主题反馈不泄漏到其他主题');
  assert.deepEqual(fb.feedbackKindsFor({ taskId: 't3' }), [], '未绑定任务无命中');
  // 撤回 t1 的反馈 → t1 恢复默认（无命中），其他任务/主题不受影响
  const rv = fb.revokeFeedback({ feedbackId: a.feedback.feedbackId, actor: 'u1' });
  assert.equal(rv.ok, true);
  assert.equal(rv.removed, true);
  assert.deepEqual(fb.feedbackKindsFor({ taskId: 't1' }), [], '撤回后恢复默认');
  assert.equal(fb.listFeedback({ taskId: 't2' }).length, 1, '撤回不影响 t2');
  assert.equal(fb.listFeedback({ taskId: 't2' })[0].feedbackId, b.feedback.feedbackId);
  assert.equal(fb.listFeedback({ theme: 'daily' }).length, 1, '撤回不影响 theme=daily');
  assert.equal(fb.listFeedback({ theme: 'daily' })[0].feedbackId, c.feedback.feedbackId);
});

test('FB2 错误格式与冲突/404/403：{object:error,code,message}', () => {
  const badKind = fb.recordFeedback({ taskId: 'x', kind: 'bad-kind', actor: 'u1' });
  assert.equal(badKind.ok, false);
  assert.deepEqual({ object: badKind.object, code: badKind.code }, { object: 'error', code: 'invalid_input' });
  assert.equal(fb.recordFeedback({ kind: 'not_interested', actor: 'u1' }).code, 'invalid_input', '无绑定拒绝');
  assert.equal(fb.recordFeedback({ kind: 'not_interested', taskId: 'x' }).code, 'invalid_input', '无 actor 拒绝');
  const f1 = fb.recordFeedback({ feedbackId: 'fb-fixed', taskId: 'x1', kind: 'dismiss', actor: 'u1' });
  assert.equal(f1.ok, true);
  const dup = fb.recordFeedback({ feedbackId: 'fb-fixed', taskId: 'x1', kind: 'dismiss', actor: 'u1' });
  assert.equal(dup.ok, false);
  assert.equal(dup.object, 'error');
  assert.equal(dup.code, 'conflict', '重复 feedbackId → conflict');
  assert.equal(fb.revokeFeedback({ feedbackId: 'fb-nope', actor: 'u1' }).code, 'not_found', '撤回不存在 → not_found');
  assert.equal(fb.revokeFeedback({ feedbackId: 'fb-fixed', actor: 'u2' }).code, 'forbidden', '非 owner 撤回 → forbidden');
  assert.equal(fb.listFeedback({ taskId: 'x1' }).length, 1, '拒绝的撤回不删除记录');
  assert.equal(fb.revokeFeedback({ feedbackId: 'fb-fixed', actor: 'u1' }).ok, true);
});

test('FB3 deferred 默认 24h 到期自动恢复（可控 now 注入 + 落库归一）', () => {
  const T = 1_700_000_000_000;
  NOW = T;
  const r = fb.setTaskState({ taskId: 't9', actor: 'u1', state: 'deferred' });
  assert.equal(r.ok, true);
  assert.equal(r.state.deferredUntil, T + DEFER_TTL_MS, '默认 ttl = 24h');
  NOW = T + DEFER_TTL_MS - 1;
  assert.equal(fb.getTaskState({ taskId: 't9', actor: 'u1' }).state, 'deferred', '到期前保持 deferred');
  NOW = T + DEFER_TTL_MS;
  const got = fb.getTaskState({ taskId: 't9', actor: 'u1' });
  assert.equal(got.state, 'pending', '到期自动恢复 pending');
  assert.equal(got.deferredUntil, null, '恢复后无期限');
  assert.deepEqual(fb.listTaskStates({ actor: 'u1' }).map((x) => x.state), ['pending'], '归一结果已落库');
});

test('FB4 muted 持久直到手动恢复；期间 feed 判定不出现', () => {
  const T = 1_700_000_000_000;
  NOW = T;
  const m = fb.setTaskState({ taskId: 't10', actor: 'u3', state: 'muted' });
  assert.equal(m.ok, true);
  assert.equal(m.state.deferredUntil, null, 'muted 无期限');
  NOW = T + 100 * 24 * 3600 * 1000; // 100 天后
  const got = fb.getTaskState({ taskId: 't10', actor: 'u3' });
  assert.equal(got.state, 'muted', '100 天后仍 muted（不自动恢复）');
  assert.equal(taskVisibleInFeed(got, NOW), false, 'muted 期间 feed 不出现');
  const rr = fb.restoreTaskState({ taskId: 't10', actor: 'u3' });
  assert.equal(rr.ok, true);
  assert.equal(rr.state.state, 'pending');
  assert.equal(taskVisibleInFeed(fb.getTaskState({ taskId: 't10', actor: 'u3' }), NOW), true, '手动恢复后 feed 出现');
});

test('FB5 非法状态/参数拒绝且不落库', () => {
  const bad = fb.setTaskState({ taskId: 't11', actor: 'u4', state: 'blocked' });
  assert.equal(bad.ok, false);
  assert.deepEqual({ object: bad.object, code: bad.code }, { object: 'error', code: 'invalid_input' });
  assert.equal(fb.setTaskState({ taskId: 't11', actor: '', state: 'muted' }).code, 'invalid_input');
  assert.equal(fb.setTaskState({ taskId: '', actor: 'u4', state: 'muted' }).code, 'invalid_input');
  assert.equal(fb.setTaskState({ taskId: 't11', actor: 'u4', state: 'deferred', ttlMs: -1 }).code, 'invalid_input');
  assert.equal(fb.getTaskState({ taskId: 't11', actor: 'u4' }), null, '非法写不落库');
});

test('FB6 M03 deferralCount：deferred 累计 +1；pending 恢复不重置；旧记录缺省 0', () => {
  const T = 1_700_000_000_000;
  NOW = T;
  const t = 't12';
  // deferred 两次 → deferralCount=2（写侧返回 + 读侧可见）
  const d1 = fb.setTaskState({ taskId: t, actor: 'u5', state: 'deferred' });
  assert.equal(d1.ok, true);
  assert.equal(d1.state.deferralCount, 1, '第一次延后 deferralCount=1');
  const d2 = fb.setTaskState({ taskId: t, actor: 'u5', state: 'deferred' });
  assert.equal(d2.state.deferralCount, 2, '第二次延后 deferralCount=2（累计）');
  // pending 恢复不重置（累计保持）
  const p = fb.setTaskState({ taskId: t, actor: 'u5', state: 'pending' });
  assert.equal(p.ok, true);
  assert.equal(p.state.deferralCount, 2, 'pending 恢复不重置 deferralCount');
  assert.equal(fb.getTaskState({ taskId: t, actor: 'u5' }).deferralCount, 2, '恢复后读侧仍为 2');
  // 恢复后再延后继续累计
  const d3 = fb.setTaskState({ taskId: t, actor: 'u5', state: 'deferred' });
  assert.equal(d3.state.deferralCount, 3, '恢复后再延后继续累计为 3');
  // 读侧 listTaskStates 返回该字段
  assert.equal(fb.listTaskStates({ actor: 'u5' }).find((x) => x.taskId === t).deferralCount, 3, 'listTaskStates 返回 deferralCount');
  // 旧记录缺省 0：构造无 deferralCount 字段的旧格式记录，读侧归一为 0
  const oldPath = path.join(dir, 'old-state.json');
  const oldFb = createFeedbackStore({ filePath: oldPath, now: () => NOW });
  oldFb.setTaskState({ taskId: 't-old', actor: 'u5', state: 'pending' });
  const raw = JSON.parse(fs.readFileSync(oldPath, 'utf8'));
  delete raw.taskStates[0].deferralCount; // 模拟 M03 前落库的旧记录
  fs.writeFileSync(oldPath, JSON.stringify(raw));
  const oldGot = oldFb.listTaskStates({ actor: 'u5' })[0];
  assert.equal(oldGot.deferralCount, 0, '旧记录读侧缺省 0');
  // 旧记录上直接延后：从 0 起算 → 1（不因缺字段而 NaN/异常）
  const oldD = oldFb.setTaskState({ taskId: 't-old', actor: 'u5', state: 'deferred' });
  assert.equal(oldD.state.deferralCount, 1, '旧记录上延后从 0 起算');
});

// ===== M07 三维正交反馈（helpfulness/accuracy/timing 独立计数） =====
test('FB7 M07 validQuality 白名单：合法三维返回归一对象；缺维/越界/未知字段/非对象 → null', () => {
  // 合法（≥3 条断言）：三维齐全且取值在白名单内
  assert.deepEqual(validQuality({ helpfulness: 'yes', accuracy: 'ok', timing: 'good' }), { helpfulness: 'yes', accuracy: 'ok', timing: 'good' }, '合法 yes/ok/good');
  assert.deepEqual(validQuality({ helpfulness: 'half', accuracy: 'wrong', timing: 'bad' }), { helpfulness: 'half', accuracy: 'wrong', timing: 'bad' }, '合法 half/wrong/bad');
  assert.deepEqual(validQuality({ helpfulness: 'no', accuracy: 'ok', timing: 'bad' }), { helpfulness: 'no', accuracy: 'ok', timing: 'bad' }, '合法 no/ok/bad');
  // 非法：缺失维度
  assert.equal(validQuality({ helpfulness: 'yes', accuracy: 'ok' }), null, '缺 timing → null');
  assert.equal(validQuality({ helpfulness: 'yes' }), null, '缺 accuracy/timing → null');
  // 非法：取值越界（白名单外）
  assert.equal(validQuality({ helpfulness: 'maybe', accuracy: 'ok', timing: 'good' }), null, 'helpfulness 越界 → null');
  assert.equal(validQuality({ helpfulness: 'yes', accuracy: 'half', timing: 'good' }), null, 'accuracy 越界 → null');
  assert.equal(validQuality({ helpfulness: 'yes', accuracy: 'ok', timing: 'early' }), null, 'timing 越界 → null');
  assert.equal(validQuality({ helpfulness: 'YES', accuracy: 'ok', timing: 'good' }), null, '大小写不归一 → null');
  // 非法：未知字段 / 非对象
  assert.equal(validQuality({ helpfulness: 'yes', accuracy: 'ok', timing: 'good', extra: 1 }), null, '未知字段 → null');
  assert.equal(validQuality(null), null, 'null → null');
  assert.equal(validQuality('yes'), null, '非对象 → null');
  assert.equal(validQuality(['yes', 'ok', 'good']), null, '数组 → null');
});

test('FB8 M07 recordQuality/qualityCounts：三维独立累计 +1，锁内落库，跨 actor 不串桶，非法不落库', () => {
  const zeros = { helpfulness: { yes: 0, half: 0, no: 0 }, accuracy: { ok: 0, wrong: 0 }, timing: { good: 0, bad: 0 } };
  // 首次写入：对应桶 +1，其他桶保持 0
  const q1 = fb.recordQuality({ actor: 'u6', quality: { helpfulness: 'yes', accuracy: 'ok', timing: 'good' } });
  assert.equal(q1.ok, true);
  assert.deepEqual(q1.counts, { helpfulness: { yes: 1, half: 0, no: 0 }, accuracy: { ok: 1, wrong: 0 }, timing: { good: 1, bad: 0 } }, '首次 +1 写入三维');
  // 第二次写入：独立累计（不重置其他桶）
  const q2 = fb.recordQuality({ actor: 'u6', quality: { helpfulness: 'no', accuracy: 'wrong', timing: 'bad' } });
  assert.equal(q2.ok, true);
  assert.deepEqual(q2.counts, { helpfulness: { yes: 1, half: 0, no: 1 }, accuracy: { ok: 1, wrong: 1 }, timing: { good: 1, bad: 1 } }, '第二次独立累计');
  // 读侧与写侧一致
  const c = fb.qualityCounts({ actor: 'u6' });
  assert.equal(c.ok, true);
  assert.deepEqual(c.counts, q2.counts, 'qualityCounts 读回与写返回一致');
  // 跨 actor 独立计数（互不串桶）
  fb.recordQuality({ actor: 'u7', quality: { helpfulness: 'half', accuracy: 'ok', timing: 'bad' } });
  assert.deepEqual(fb.qualityCounts({ actor: 'u7' }).counts, { helpfulness: { yes: 0, half: 1, no: 0 }, accuracy: { ok: 1, wrong: 0 }, timing: { good: 0, bad: 1 } }, 'u7 独立计数');
  assert.deepEqual(fb.qualityCounts({ actor: 'u6' }).counts, q2.counts, 'u6 计数不受 u7 影响');
  // 未知 actor：读侧全 0（归一，不造数据）
  assert.deepEqual(fb.qualityCounts({ actor: 'u8' }).counts, zeros, '未知 actor 全 0');
  // 非法 quality 拒绝且不落库
  const bad = fb.recordQuality({ actor: 'u6', quality: { helpfulness: 'yes' } });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'invalid_input');
  assert.deepEqual(fb.qualityCounts({ actor: 'u6' }).counts, q2.counts, '非法质量不累计');
  // 无 actor 拒绝
  assert.equal(fb.recordQuality({ quality: { helpfulness: 'yes', accuracy: 'ok', timing: 'good' } }).code, 'invalid_input', '无 actor 拒绝');
  // 落库验证：重开同文件新实例读回（磁盘持久 + 锁内写）
  const fb2 = createFeedbackStore({ filePath: fb.filePath, now: () => NOW });
  assert.deepEqual(fb2.qualityCounts({ actor: 'u6' }).counts, q2.counts, '重开实例读回落库计数');
  // 旧文件（无 qualityLogs 域）读侧安全归一为全 0
  const oldPath = path.join(dir, 'old-quality.json');
  const oldFb = createFeedbackStore({ filePath: oldPath, now: () => NOW });
  oldFb.recordFeedback({ taskId: 't-qold', kind: 'dismiss', actor: 'u6' });
  const raw = JSON.parse(fs.readFileSync(oldPath, 'utf8'));
  delete raw.qualityLogs; // 模拟 M07 前落库的旧文件
  fs.writeFileSync(oldPath, JSON.stringify(raw));
  assert.deepEqual(createFeedbackStore({ filePath: oldPath, now: () => NOW }).qualityCounts({ actor: 'u6' }).counts, zeros, '旧文件缺 qualityLogs → 全 0');
});
