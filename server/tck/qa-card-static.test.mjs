// qa-card-static.test.mjs —— 11b QA 卡 v2 前端（QA-ANSWER-PROTOCOL-20261206 第六/七节）：
// tomorrow.html 钩子（script 标签 / clarify.asks 委托 / turn.started 桥）+ qa-card.js 纯逻辑
// （buildReadableText 与服务端 answerTextOf 逐字一致 / pageCount / canSubmit）。
// 静态测试口径同 today-tck：去掉浏览器环境后用 vm 加载脚本体，注入假 window。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { answerTextOf } from '../tomorrow/contracts/askCardV2.js';

const htmlPath = new URL('../../public/tomorrow.html', import.meta.url);
const jsPath = new URL('../../public/qa/qa-card.js', import.meta.url);
const html = fs.readFileSync(htmlPath, 'utf8');
const source = fs.readFileSync(jsPath, 'utf8');

function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

function loadModule() {
  const windowStub = {};
  const ctx = vm.createContext({ window: windowStub, console, fetch: () => { throw new Error('no fetch in static test'); } });
  vm.runInContext(source, ctx);
  assert.ok(windowStub.__qaCard, 'qa-card.js 必须挂 window.__qaCard');
  return windowStub.__qaCard;
}

const ask = {
  version: 2,
  skipLabel: '跳过',
  collects: null,
  questions: [
    { qid: 'q1', type: 'select', title: '想几点提醒你？', options: [{ id: 'morning', label: '早上' }, { id: 'night', label: '晚上' }], allowOther: true, otherMaxLength: 500 },
    { qid: 'q2', type: 'multi', title: '哪些天？', options: [{ id: 'sat', label: '周六' }, { id: 'sun', label: '周日' }], allowOther: true, otherMaxLength: 500 },
    { qid: 'q3', type: 'text', title: '补充一句？', options: [], allowOther: true, otherMaxLength: 500 },
  ],
};

test('tomorrow.html 钩子：qa-card.js 脚本标签 / clarify.asks 委托 / turn.started 桥 各恰一处', () => {
  assert.equal(countOccurrences(html, '<script src="/qa/qa-card.js"></script>'), 1, 'qa-card.js 脚本标签必须且只能有一处');
  assert.equal(countOccurrences(html, 'window.__qaCard.render(data, b'), 1, 'clarify.asks 委托必须且只能有一处');
  assert.equal(countOccurrences(html, 'window.__qaCard.onTurnStarted(data)'), 1, 'turn.started 桥必须且只能有一处');
  assert.ok(html.indexOf('<script type="module" src="/tck/today-tck.js"></script>') < html.indexOf('<script src="/qa/qa-card.js"></script>'), 'qa-card.js 在 tck 脚本之后加载');
  assert.ok(html.indexOf('renderClarifyAsks(data, b)') > 0, '旧选项卡仍是降级分支');
});

test('buildReadableText：与服务端 answerTextOf 逐字一致（协议第六节示例）', () => {
  const qa = loadModule();
  const answers = [
    { qid: 'q1', optionIds: ['morning'], other: '周末不要' },
    { qid: 'q2', optionIds: ['sat', 'sun'], other: null },
    { qid: 'q3', text: '下周三前' },
  ];
  const frontend = qa._pure.buildReadableText(ask, answers);
  const server = answerTextOf(ask, answers);
  assert.equal(frontend, server);
  assert.equal(server, '想几点提醒你？早上；其他：周末不要；哪些天？周六、周日；补充一句？下周三前');
  // time 题型
  const timeAsk = { version: 2, skipLabel: '跳过', collects: null, questions: [{ qid: 'q1', type: 'time', title: '几点？', options: [], allowOther: true, otherMaxLength: 500 }] };
  assert.equal(qa._pure.buildReadableText(timeAsk, [{ qid: 'q1', time: '2026-12-07T08:00' }]), answerTextOf(timeAsk, [{ qid: 'q1', time: '2026-12-07T08:00' }]));
  // 未答的题不拼进文本
  assert.equal(qa._pure.buildReadableText(ask, [{ qid: 'q1', optionIds: ['morning'], other: null }]), '想几点提醒你？早上');
});

test('pageCount / canSubmit：1–3 题分页与"每页必答"判定', () => {
  const qa = loadModule();
  assert.equal(qa._pure.pageCount(ask), 3);
  const state = { answers: { q1: { optionIds: [], other: '' }, q2: { optionIds: [], other: '' }, q3: { text: '' } } };
  assert.equal(qa._pure.canSubmit(state, ask, 0), false, '未选不可提交');
  state.answers.q1.optionIds = ['morning'];
  assert.equal(qa._pure.canSubmit(state, ask, 0), true, '单选即满足');
  state.answers.q2.optionIds = ['sat'];
  assert.equal(qa._pure.canSubmit(state, ask, 1), true);
  assert.equal(qa._pure.canSubmit(state, ask, 2), false, 'text 空不可提交');
  state.answers.q3.text = '补充';
  assert.equal(qa._pure.canSubmit(state, ask, 2), true);
  // 仅"其他"也算已答
  const onlyOther = { answers: { q1: { optionIds: [], other: '就早上吧' }, q2: { optionIds: [], other: '' }, q3: { text: '' } } };
  assert.equal(qa._pure.canSubmit(onlyOther, ask, 0), true);
  // time 题型：非法 ISO 不可提交
  const timeAsk = { version: 2, skipLabel: '跳过', collects: null, questions: [{ qid: 'q1', type: 'time', title: '几点？', options: [], allowOther: true, otherMaxLength: 500 }] };
  const timeState = { answers: { q1: { optionIds: [], other: '', text: '', time: '明天' } } };
  assert.equal(qa._pure.canSubmit(timeState, timeAsk, 0), false);
  timeState.answers.q1.time = '2026-12-07T08:00';
  assert.equal(qa._pure.canSubmit(timeState, timeAsk, 0), true);
});
