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
  for (const t of ['我今天面试挂了', '今天面试挂了', '下午开会了', '我今天跑步了']) {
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
  assert.equal(composerRoute('提醒我交房租').route, 'plan');
});
