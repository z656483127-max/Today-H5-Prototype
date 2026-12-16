// 交叉验证 12-09：模型说「派出去了」但没调 agent_task_create → 回复末尾当场更正
import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchClaimCorrection } from './chat/reply.js';

test('声称派了但本轮没有成功派发 → 给更正', () => {
  assert.match(dispatchClaimCorrection('刚刚派出去了，查完发到这里。', []), /没派成功/);
  assert.match(dispatchClaimCorrection('我把它并进去了——查的人会按这个来做，结果出来一起发到这里。', []), /没派成功/);
  assert.match(dispatchClaimCorrection('已派出后台任务', [{ name: 'agent_task_create', ok: false }]), /没派成功/);
  assert.equal(dispatchClaimCorrection('刚刚派了，在跑', [], { idle: false }), '', '真有在跑的任务时不更正');
});
test('「刚刚派了，在跑」这种说法也拦', () => {
  assert.match(dispatchClaimCorrection('刚刚派了，任务在跑。我没有重复派。', [], { idle: true }), /没派成功/);
});
test('真派成功 / 没声称 → 不打扰', () => {
  assert.equal(dispatchClaimCorrection('派出去了，查完发到这里', [{ name: 'agent_task_create', ok: true }]), '');
  assert.equal(dispatchClaimCorrection('好的，记下了', []), '');
  assert.equal(dispatchClaimCorrection('你老婆下周被外派了，要提前准备吗？', []), '');
  assert.equal(dispatchClaimCorrection('你最近还在跑步吗？外卖已经派送了。', []), '', '日常话题里的「在跑/派送」不误伤');
});
test('「还在查」：后台真有在跑的任务时不更正，没有时更正', () => {
  assert.equal(dispatchClaimCorrection('还在查，出来我直接发这里。', [], { idle: false }), '');
  assert.match(dispatchClaimCorrection('还在查，出来我直接发这里。', [], { idle: true }), /没派成功/);
});

// ga26 B3/B4（2026-12-10）：task_create 已真实建成，正文却沿用历史「草案/点确认」口吻；
// 或工具明明在册，模型却说「聊天里没法建」——都要在收尾处按真实结果更正。
const { taskReceiptCorrection, taskCapabilityCorrection } = await import('./chat/reply.js');
const TASK_NOTE = { name: 'task_create', ok: true, task: { title: '开会（GA26界面测试）' } };
const TASK_TOOLS = [{ type: 'function', function: { name: 'task_create' } }];

test('task_create 真建成 + 正文说草案/点确认 → 更正为已建成，带上真实任务名', () => {
  const fix = taskReceiptCorrection('我收成任务草案了，你点确认就建成任务。', [TASK_NOTE]);
  assert.match(fix, /已经建好了/);
  assert.match(fix, /开会（GA26界面测试）/);
  assert.match(fix, /任务页能看到/);
  assert.match(taskReceiptCorrection('先放草案，确认后再建。', [TASK_NOTE]), /更正/);
});

test('正常回执 / 没真建成 → 不打扰', () => {
  assert.equal(taskReceiptCorrection('已经建好了，在任务页能看到。', [TASK_NOTE]), '');
  assert.equal(taskReceiptCorrection('我收成草案了，你点确认。', []), '');
  assert.equal(taskReceiptCorrection('我收成草案了，你点确认。', [{ name: 'task_create', ok: false }]), '');
});

test('已明确新建成功 + 只是提到旧的未确认草案 → 不误加更正', () => {
  const text = '原来的「买牛奶」提醒不在任务清单里，可能一直只是没确认的草案，所以没能直接改。我又新建了一条：买牛奶，12月18日（周五），现在能在任务页看到。';
  assert.equal(taskReceiptCorrection(text, [{ ...TASK_NOTE, task: { title: '买牛奶' } }]), '');
});

test('工具在册却说「聊天里没法建提醒」→ 更正能力声明；真建成时不重复更正', () => {
  assert.match(taskCapabilityCorrection('任务我没法在聊天里直接建，得你亲口说一句。', { tools: TASK_TOOLS }), /可以直接建任务/);
  assert.equal(taskCapabilityCorrection('任务我没法在聊天里直接建。', { tools: TASK_TOOLS, tasksMade: [TASK_NOTE] }), '');
  assert.equal(taskCapabilityCorrection('任务我没法在聊天里直接建。', { tools: [] }), '');
  assert.equal(taskCapabilityCorrection('我没法在聊天里直接建群。', { tools: TASK_TOOLS }), '', '日常说法不误伤');
});

test('没真建成却回「收成草案/点确认」→ 如实说没建，并声明聊天里能直接建', () => {
  const fix = taskCapabilityCorrection('我收成任务草案了，你点确认就建成任务。', { tools: TASK_TOOLS });
  assert.match(fix, /还没真建任务/);
  assert.match(fix, /可以直接建/);
});
