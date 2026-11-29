// B1a #63 形态选择 + #57 双模式对照：全分支测试（隔离约定：mkdtemp + 静态 import 前设存储环境）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b1a-form-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { selectForm, FORMS, NO_DELIVERY_STATES } = await import('./briefForm.js');
const { contrastOf, todayRowOf } = await import('./modeContrast.js');

// ============ selectForm 全分支 ============

test('B1a selectForm：suppressed / no_delivery → 不投（deliver:false, form:null）', () => {
  for (const s of NO_DELIVERY_STATES) {
    const r = selectForm({ state: s });
    assert.equal(r.deliver, false);
    assert.equal(r.form, null);
    assert.match(r.reason, new RegExp(s));
    assert.equal(r.basis, 'state');
  }
});

test('B1a selectForm：偏好含「简洁」→ one（字符串与 [{text}] 两种形状）', () => {
  assert.equal(selectForm({ preference: '默认简洁呈现' }).form, 'one');
  assert.equal(selectForm({ preference: [{ text: '默认简洁呈现' }] }).form, 'one');
  // 与 preferences.applyPrefsToDecision 同口径：仅 includes('简洁') 命中（'简报不超过 3 句'不含关键词 → 不命中）
  assert.equal(selectForm({ preference: [{ text: '简报不超过 3 句' }] }).form, 'full');
  assert.equal(selectForm({ preference: [{ text: '晚上少推送' }] }).form, 'full', '无简洁关键词不命中');
});

test('B1a selectForm：scene=commute → conclusion；rest/work/非法 → full', () => {
  assert.equal(selectForm({ scene: 'commute' }).form, 'conclusion');
  assert.equal(selectForm({ scene: 'rest' }).form, 'full');
  assert.equal(selectForm({ scene: 'work' }).form, 'full');
  assert.equal(selectForm({ scene: 'unknown-x' }).form, 'full');
});

test('B1a selectForm：默认 full 且带 reason；capacity 传入只标注不生效（阈值未闭合）', () => {
  const r = selectForm({});
  assert.equal(r.deliver, true);
  assert.equal(r.form, 'full');
  assert.ok(r.reason.includes('完整四层'));
  const c = selectForm({ capacity: 'tight' });
  assert.equal(c.form, 'full', 'capacity 不改变选择（未接入）');
  assert.ok(c.capacityNote && c.capacityNote.includes('UNKNOWN'), 'capacityNote 诚实标注');
  assert.ok(FORMS.includes('card') && FORMS.includes('voice'), '五形态词汇含 card/voice（由通道决定）');
});

// ============ modeContrast 全分支 ============

function task(id, over = {}) {
  return {
    id, name: '任务' + id, description: '原文' + id, status: 'succeeded', disposition: 'pending',
    taskType: 'plan',
    result: { title: '成果' + id, items: [{ what: '事项' + id }], uncertainties: [] },
    ...over,
  };
}
function fakeFb(over = {}) {
  return {
    getTaskState: () => ({ state: 'pending' }),
    feedbackKindsFor: () => [],
    listFeedback: () => [],
    ...over,
  };
}

test('B1a contrastOf：today 恒全量 push（含 muted 也推，材料行为），tomorrow 按规则链', () => {
  const fb = fakeFb({
    getTaskState: ({ taskId }) => (taskId === 't-muted' ? { state: 'muted' } : { state: 'pending' }),
  });
  const tasks = [task('t-1'), task('t-2', { disposition: 'done' }), task('t-3'), task('t-muted')];
  const c = contrastOf({ fb, actor: 'a', prefs: [], scene: 'work', tasks });
  assert.equal(c.mode, 'rule');
  assert.ok(c.today.every((r) => r.decision === 'push' && r.deliveryState === 'push'), 'today 全 push（含 muted）');
  assert.equal(c.today.length, 4);
  const byId = Object.fromEntries(c.tomorrow.map((r) => [r.id, r]));
  assert.equal(byId['t-1'].decision, 'give_now');
  assert.equal(byId['t-1'].deliveryState, 'push');
  assert.equal(byId['t-1'].form, 'full');
  assert.equal(byId['t-2'].decision, 'give_brief');
  assert.equal(byId['t-2'].deliveryState, 'push_reform');
  assert.equal(byId['t-muted'].deliveryState, 'suppressed');
  assert.equal(byId['t-muted'].form, null, 'suppressed 不选形态');
  assert.equal(byId['t-muted'].decision, 'skip');
  assert.ok(byId['t-muted'].reason.includes('已禁提'), 'muted 理由诚实标注');
});

test('B1a contrastOf：deferred→deferred_dnd；not_interested→no_delivery；偏好简洁→push_reform+one', () => {
  const fb = fakeFb({
    getTaskState: ({ taskId }) => (taskId === 't-d' ? { state: 'deferred', deferredUntil: Date.now() + 3600e3 } : { state: 'pending' }),
    feedbackKindsFor: ({ taskId }) => (taskId === 't-ni' ? ['not_interested'] : []),
    listFeedback: ({ theme }) => (theme ? [{ feedbackId: 'f1', kind: 'not_interested', theme, actor: 'a', createdAt: new Date().toISOString() }] : []),
  });
  const tasks = [task('t-d'), task('t-ni'), task('t-p')];
  const c = contrastOf({ fb, actor: 'a', prefs: [{ text: '默认简洁呈现' }], scene: 'work', tasks });
  const byId = Object.fromEntries(c.tomorrow.map((r) => [r.id, r]));
  assert.equal(byId['t-d'].decision, 'later');
  assert.equal(byId['t-d'].deliveryState, 'deferred_dnd');
  assert.equal(byId['t-ni'].deliveryState, 'no_delivery');
  assert.equal(byId['t-ni'].form, null);
  assert.equal(byId['t-p'].deliveryState, 'push_reform', '简洁偏好把 give_now 降 give_brief');
  assert.equal(byId['t-p'].form, 'one', '简洁偏好 → 一句话');
});

test('B1a contrastOf：scene=commute 作用于 give_now（情境降级），与 feed 链同口径', () => {
  const fb = fakeFb();
  const c = contrastOf({ fb, actor: 'a', prefs: [], scene: 'commute', tasks: [task('t-1')] });
  const r = c.tomorrow[0];
  assert.equal(r.decision, 'give_brief', '通勤把 give_now 降 give_brief（applyContext）');
  assert.equal(r.deliveryState, 'push_reform');
  assert.equal(r.form, 'conclusion', '通勤 → 结论+依据');
  assert.ok(r.reason.includes('OWN 规则版'));
});

test('B1a contrastOf：非 succeeded 任务 → skip/no_delivery；brief 回指存在', () => {
  const fb = fakeFb();
  const c = contrastOf({ fb, actor: 'a', prefs: [], scene: 'work', tasks: [task('t-f', { status: 'failed' })] });
  assert.equal(c.tomorrow[0].decision, 'skip');
  assert.equal(c.tomorrow[0].deliveryState, 'no_delivery');
  assert.equal(c.today[0].brief.conclusion, '成果t-f', 'today 行也带 brief 回指');
});
