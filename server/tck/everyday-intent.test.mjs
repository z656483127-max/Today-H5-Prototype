// 日常说法意图路由回归（cc 2026-12-06 真机）：推荐/咨询/闲聊/情绪 → 聊天；时间 + 具体动作 / 显式提醒 → 任务草案。
// 根因：前端 wantsPlan 只要见到时间词（下午/今天/周末…）就走 /plan，「推荐个下午茶零食」被生成垃圾"清单"。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const html = fs.readFileSync(path.join(root, 'public', 'tomorrow.html'), 'utf8');
const wantsPlan = Function(html.slice(html.indexOf('  function wantsPlan(t)'), html.indexOf('  function serverRespond(')) + 'return wantsPlan;')();

test('日常聊天不进任务草案：推荐/咨询/闲聊/情绪', () => {
  for (const t of ['推荐个下午茶零食', '帮我推荐个零食', '今天好累', '明天天气', '周末去哪玩好', '我今天心情不好', '下午喝点什么好', '我们聊聊周末安排吧', '取消明天的面试', '删掉那个提醒'])
    assert.equal(wantsPlan(t), false, t);
});

test('真要办的事仍进任务草案：时间 + 具体动作 / 显式提醒', () => {
  for (const t of ['提醒我明天买牛奶', '明天下午三点面试', '下周一给客户回报价单', '今晚八点和老王吃饭', '明天要去医院复查', '周六带爸妈去杭州', '帮我安排明天开会', '明天安排一下体检', '明天早上8点叫我起床'])
    assert.equal(wantsPlan(t), true, t);
});

test('前端路由不用后行断言（iOS 16.4 以前 Safari 不支持，整段脚本会语法错误）', () => {
  const src = html.slice(html.indexOf('  function wantsPlan(t)'), html.indexOf('  function serverRespond('));
  assert.doesNotMatch(src, /\(\?<[!=]/);
});

test('服务端缺件追问：「聊聊周末安排吧」是聊天，不问验收人/预算；真派活仍追问', async () => {
  const { trackTaskGaps } = await import('../tomorrow/application/gapDetect.js');
  assert.equal(trackTaskGaps(['我们聊聊周末安排吧', '取消明天的面试', '删掉那个提醒']).triggered, false);
  assert.equal(trackTaskGaps(['帮我安排一下周末']).triggered, true);
});

test('任务草案规则：「下周三提醒我交房租」→ 交房租 / 下周三；取消类不建新任务', async () => {
  const { generateChecklist } = await import('../tomorrow/rules.js');
  assert.deepEqual(generateChecklist('下周三提醒我交房租').draft.items.map((i) => [i.what, i.when]), [['交房租', '下周三']]);
  assert.equal(generateChecklist('取消明天的面试').ok, false);
  assert.deepEqual(generateChecklist('今晚八点和老王吃饭').draft.items.map((i) => [i.what, i.when]), [['跟老王吃饭', '今晚八点']]);
});
