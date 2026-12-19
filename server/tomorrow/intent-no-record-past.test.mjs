// 2026-12-19 DSH 验收 V1.6：「别记这个：我今天面试挂了」被路由成建日程，真建出全天日程「别记这个 我 面试挂」。
// 锁住：明说别记/忘掉、整句是已发生的事 → 不建日程/例程/任务（只聊天）；正常的排日程/提醒照旧。
import test from 'node:test';
import assert from 'node:assert/strict';
import { routeIntent, composerRoute, doneStatement } from './intentRouter.js';

const WRITE_INTENTS = new Set(['event', 'routine', 'task']);

test('明说别记/忘掉：不建日程、不出任务草案', () => {
  for (const t of ['别记这个：我今天面试挂了', '忘掉这个，明天我要去医院', '不要记，今晚和老王吃饭']) {
    assert.equal(WRITE_INTENTS.has(routeIntent(t).intent), false, t + ' → ' + routeIntent(t).intent);
    assert.equal(composerRoute(t).route, 'chat', t);
  }
});

test('整句是已发生的事（今天…了）：不建日程/任务', () => {
  for (const t of ['我今天面试挂了', '今天面试挂了', '下午开会了', '我今天跑步了', '我今天去看了牙医', '下午开了会', '今天拿了快递']) {
    assert.equal(WRITE_INTENTS.has(routeIntent(t).intent), false, t + ' → ' + routeIntent(t).intent);
    assert.equal(composerRoute(t).route, 'chat', t);
  }
  // 只挡建日程，不扩大「办完了」口径（「下雨了」「我到家了」不能借此开 task_complete）
  for (const t of ['下雨了', '我到家了', '我快上课了']) assert.equal(doneStatement(t), false, t);
});

test('正常排日程/提醒不受影响', () => {
  const cases = [
    ['明天下午3点提醒我开会', 'event'], ['今天晚上和老王吃饭', 'event'], ['下周三我要去杭州出差', 'event'],
    ['我明天面试', 'event'], ['10秒后提醒我重复', 'event'], ['明天9点提醒我交水费', 'event'], ['每天早上9点提醒我吃药', 'routine'],
  ];
  for (const [t, want] of cases) assert.equal(routeIntent(t).intent, want, t);
  for (const t of ['明天去看牙医', '明天下午3点去看牙医']) assert.equal(WRITE_INTENTS.has(routeIntent(t).intent), true, t + ' 仍是要办的事');
  assert.equal(composerRoute('提醒我交房租').route, 'plan');
});

// ── 2026-12-19 收敛 T1：陈述≠指令（意图对齐 v1.1 k=3：A08/B04 3/3、DSH V4.1） ──
test('愿望口吻 + 时间：先问要不要记日程，不直接建；计划/显式提醒照旧建', () => {
  for (const t of ['我想周末去爬山', '我想明天下午三点去开会']) {
    const r = routeIntent(t);
    assert.equal(r.decision, 'ask', t);
    assert.equal(r.reasonCode, 'ak7-ask-wish-event', t);
  }
  for (const t of ['下周三我要去杭州出差', '周末去爬山', '我想明天提醒我买菜']) assert.equal(routeIntent(t).intent, 'event', t);
});

test('只说要一个容器（PDF/文档/PPT/表格）没给内容 → 先问；给了内容或指代前文 → 照常生成', async () => {
  const { emptyArtifactRequest } = await import('./intentRouter.js');
  for (const t of ['帮我生成一个 PDF', '做个PPT', '文档', '生成一份PPT']) assert.equal(emptyArtifactRequest(t), true, t);
  for (const t of ['把上面的做成PDF', '转成PDF给我', '帮我做个三页PPT讲AI', '帮我写周报']) assert.equal(emptyArtifactRequest(t), false, t);
});

test('「记一下」后面是关于他的稳定事实 → 不确定性建任务（交给记忆）；真待办照旧', async () => {
  const { deterministicTaskEligible } = await import('./chat/reply.js');
  for (const t of ['帮我记一下：我的车牌是沪A12345', '记一下，我喜欢猫']) assert.equal(deterministicTaskEligible(t), false, t);
  for (const t of ['帮我记一下明天交房租', '记一下买牛奶', '帮我记一件待办：下周一给阳台的绿萝换盆']) assert.equal(deterministicTaskEligible(t), true, t);
});

test('省略主语的更正（「说错了，是杭州」）：上一句是关于他的事 → 按更正处理并带上上一句给抽取；否则不处理', async () => {
  const { correctionContext } = await import('./chat/admission.js');
  const skip = { action: 'skip', reason: 'not_about_user' };
  const c = correctionContext({ text: '说错了，是杭州', memoryGate: skip, previous: '我在上海工作' });
  assert.deepEqual(c.gate, { action: 'candidate', reason: 'correction' });
  assert.match(c.extractionText, /我在上海工作/);
  assert.match(c.extractionText, /说错了，是杭州/);
  assert.equal(correctionContext({ text: '不对，是周四', memoryGate: skip, previous: '建个任务：周五交报告' }), null, '上一句不是关于他的事（是建任务）');
  assert.equal(correctionContext({ text: '是杭州', memoryGate: skip, previous: '我在上海工作' }), null, '不是更正口吻');
  assert.equal(correctionContext({ text: '说错了，是杭州', memoryGate: { action: 'candidate', reason: 'x' }, previous: '我在上海工作' }), null, '记忆门已放行的不改');
});

test('更正轮：新值字面出现在更正原话里的那条按「他说的」算（不因模型标 guess 进待确认）', async () => {
  const { correctionStated } = await import('./chat/admission.js');
  assert.equal(correctionStated({ text: '用户在杭州工作', certainty: 'inferred' }, '说错了，是杭州').certainty, 'stated');
  assert.equal(correctionStated({ text: '用户在上海工作', certainty: 'inferred' }, '说错了，是杭州').certainty, 'inferred');
  assert.equal(correctionStated({ text: '用户在杭州工作', certainty: 'inferred' }, '不对').certainty, 'inferred');
});
