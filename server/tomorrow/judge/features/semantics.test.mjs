// 契约反例测试（旁路特征层）——对应 INPUT-MAP.md §四 反例 6 条 + unknown 组合反例 4 条
import test from 'node:test';
import assert from 'node:assert/strict';
import { importanceFeature, urgencyFeature, noveltyFeature, actionabilityFeature, evidenceStatusFeature, evaluateFeatures } from './semantics.js';

test('反例1：缺依据不能自动判不重要——unknown 保留，不塌缩', () => {
  const r = importanceFeature({ text: '跟老王碰一下' });
  assert.equal(r.value, 'unknown');
  assert.notEqual(r.value, 'not_important');
});

test('反例2：高重要度不压过禁提（特征层不产生门禁覆盖——禁提在门禁层，特征不参与）', () => {
  const r = importanceFeature({ text: '这个报价必须今天谈' });
  assert.equal(r.value, 'important');
  // 特征只有"值"，没有任何门禁字段——门禁（禁提）由外围 PERIPHERAL-INPUTS 表管理，特征层无覆盖入口
  assert.ok(!('override' in r) && !('suppression' in r));
});

test('反例3：跨账号新颖性不串（owner 隔离）', () => {
  const now = Date.now();
  const history = [{ owner: 'A', identityKey: 'k1', observedAt: now - 1000, contentHash: 'h1' }];
  const r = noveltyFeature({ owner: 'B', identityKey: 'k1', history, nowMs: now });
  assert.equal(r.value, 'unknown'); // B 没有历史覆盖，不能借 A 的结果判首现
  const r2 = noveltyFeature({ owner: 'A', identityKey: 'k1', contentHash:'h1', history, nowMs: now });
  assert.equal(r2.value, 'duplicate');
});

test('反例4：过期信息不因分高复活（validUntil 语义在证据层——特征绑定 evaluatedAt，过期证据→待核实）', () => {
  const now = Date.now();
  const evidence = [{ claimKey: 'a', freshUntil: new Date(now - 3600 * 1000).toISOString() }];
  const r = evidenceStatusFeature({ evidence });
  assert.equal(r.value, 'to_verify');
});

test('反例5：可行动但未授权不能执行（特征层不产生执行授权——执行鉴权在动作层）', () => {
  const r = actionabilityFeature({ gaps: [], toolsAvailable: true });
  assert.equal(r.value, 'actionable');
  assert.ok(!('authorized' in r)); // "能做"≠"已获准"——授权不在特征层
});

test('反例6：模型不可用规则主链仍运行（basis=rule 特征不依赖模型）', () => {
  const r = evaluateFeatures({ text: '帮我看下报价', dueAt: null });
  assert.equal(r.bindings.basis, 'rule');
  assert.ok(r.features.importance.value); // 规则特征照常产出，无模型依赖
});

test('组合反例：unknown × 容量超出/情境不符/时机延后/截止时间——unknown 不被当"不重要"用', () => {
  const u = importanceFeature({ text: '跟老王碰一下' });
  assert.equal(u.value, 'unknown');
  // unknown 不贡献重要性升降：importanceFeature 对无依据输入返回 unknown 而非 not_important
  // 组合判断由调用方做（见 contract INPUT-MAP 5.4）——特征层保证的是"状态不被吞"
  const withDeadline = evaluateFeatures({ text: '跟老王碰一下', dueAt: new Date(Date.now() - 1000).toISOString() });
  assert.equal(withDeadline.features.importance.value, 'unknown');
  assert.equal(withDeadline.features.urgency.value, 'overdue'); // 截止时间独立裁决，与重要性无关
});

test('fingerprint 确定性：同输入同指纹，异输入异指纹', () => {
  const a = evaluateFeatures({ text: '任务A', dueAt: '2026-12-05', disposition: 'pending' });
  const b = evaluateFeatures({ text: '任务A', dueAt: '2026-12-05', disposition: 'pending' });
  const c = evaluateFeatures({ text: '任务B', dueAt: '2026-12-05', disposition: 'pending' });
  assert.equal(a.bindings.inputFingerprint, b.bindings.inputFingerprint);
  assert.notEqual(a.bindings.inputFingerprint, c.bindings.inputFingerprint);
});

test('紧急性随时钟变化：同输入不同 nowMs 结果不同（时间推导是确定性计算）', () => {
  const due = '2026-12-05T10:00:00Z';
  const before = urgencyFeature({ dueAt: due, nowMs: Date.parse('2026-12-04T16:00:00Z') }); // due 前 18h → due_soon
  const after = urgencyFeature({ dueAt: due, nowMs: Date.parse('2026-12-06T00:00:00Z') });
  assert.equal(before.value, 'due_soon');
  assert.equal(after.value, 'overdue');
});
