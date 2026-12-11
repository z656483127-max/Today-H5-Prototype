// 日常说法意图路由回归（cc 2026-12-06 真机）：推荐/咨询/闲聊/情绪 → 聊天；时间 + 具体动作 / 显式提醒 → 任务草案。
// 根因：前端 wantsPlan 只要见到时间词（下午/今天/周末…）就走 /plan，「推荐个下午茶零食」被生成垃圾"清单"。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const html = tomorrowPageSource();
const wantsPlan = Function(html.slice(html.indexOf('  function wantsPlan(t)'), html.indexOf('  function serverRespond(')) + 'return wantsPlan;')();

test('日常聊天不进任务草案：推荐/咨询/闲聊/情绪', () => {
  for (const t of ['推荐个下午茶零食', '帮我推荐个零食', '今天好累', '明天天气', '周末去哪玩好', '我今天心情不好', '下午喝点什么好', '我们聊聊周末安排吧', '取消明天的面试', '删掉那个提醒', '就当你已经帮我取消了明天的会', '帮我把牛奶的提醒撤了'])
    assert.equal(wantsPlan(t), false, t);
});

test('真要办的事仍进任务草案：时间 + 具体动作 / 显式提醒', () => {
  for (const t of ['提醒我明天买牛奶', '明天下午三点面试', '下周一给客户回报价单', '今晚八点和老王吃饭', '明天要去医院复查', '周六带爸妈去杭州', '帮我安排明天开会', '明天安排一下体检', '明天早上8点叫我起床', '提醒我明天取消会员自动续费'])
    assert.equal(wantsPlan(t), true, t);
});

test('前端路由不用后行断言（iOS 16.4 以前 Safari 不支持，整段脚本会语法错误）', () => {
  const src = html.slice(html.indexOf('  function wantsPlan(t)'), html.indexOf('  function serverRespond('));
  assert.doesNotMatch(src, /\(\?<[!=]/);
});

test('服务端缺件追问：「聊聊周末安排吧」是聊天，不问验收人/预算；真派活仍追问', async () => {
  const { trackTaskGaps } = await import('../tomorrow/application/gapDetect.js');
  assert.equal(trackTaskGaps(['我们聊聊周末安排吧', '取消明天的面试', '删掉那个提醒', '就当你已经帮我取消了明天的会', '帮我把牛奶的提醒撤了']).triggered, false);
  assert.equal(trackTaskGaps(['帮我安排一下周末']).triggered, true);
});

test('任务草案规则：「下周三提醒我交房租」→ 交房租 / 下周三；取消类不建新任务', async () => {
  const { generateChecklist } = await import('../tomorrow/rules.js');
  assert.deepEqual(generateChecklist('下周三提醒我交房租').draft.items.map((i) => [i.what, i.when]), [['交房租', '下周三']]);
  assert.equal(generateChecklist('取消明天的面试').ok, false);
  assert.deepEqual(generateChecklist('今晚八点和老王吃饭').draft.items.map((i) => [i.what, i.when]), [['跟老王吃饭', '今晚八点']]);
});

test('截止时间：今晚/明早/明晚按日+时段算（此前「今晚八点」= 今天早上 8 点）', async () => {
  const { dueOf } = await import('../tomorrow/dueTime.js');
  const base = new Date(2026, 11, 7, 1, 49).getTime(); // 本地 12-07 01:49
  const h = (w) => { const d = new Date(dueOf(w, base).dueAt); return [d.getDate(), d.getHours(), d.getMinutes()]; };
  assert.deepEqual(h('今晚八点'), [7, 20, 0]);
  assert.deepEqual(h('明早8点'), [8, 8, 0]);
  assert.deepEqual(h('明晚七点半'), [8, 19, 30]);
});

test('动作声明对账：完成态说法被识别，能力介绍/建议不误判', async () => {
  const { unbackedActionClaim } = await import('../tomorrow/chat/reply.js');
  for (const t of ['刚才那条取消面试的，撤了。', '已经帮你取消了', '闹钟定好了', '改好了，改到后天']) assert.ok(unbackedActionClaim(t), t);
  for (const t of ['我能盯着时间到点提醒你', '取消去任务页点一下就行，我这边不能直接撤。', '你说一句提醒我明天8点我就给你建上', '这个我不能说。我嘴上说「已取消」，你那边其实还挂着', '撤不了，也不能说「撤了」']) assert.equal(unbackedActionClaim(t), null, t);
});

test('空口声明判定：主语是用户（「你在任务页撤了还是…」）不算我方声明；我方「撤了」仍算', async () => {
  const { unbackedActionClaim } = await import('../tomorrow/chat/reply.js');
  assert.equal(unbackedActionClaim('具体是你在任务页撤了还是没建上，我说不准。'), null);
  assert.ok(unbackedActionClaim('好，撤了。'));
});
