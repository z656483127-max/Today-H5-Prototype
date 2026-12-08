// 第 10 项（cc 2026-12-06）：DSH 的 90 句口语长尾从"只读报告"升为门禁回归——以后改路由，这 90 句任何一句回退都红。
// 原状 63/90；本轮修 27 句（口语时间/动作、未来"把X交了"不再误判办完、去不了/不用提醒/A还是B 不建任务、办完口语扩充）。
// 外加反向护栏：修补不能把原有"办完了 / 闲聊"判成要建任务。
import test from 'node:test';
import assert from 'node:assert/strict';
import { LONGTAIL_ROUTE, LONGTAIL_PLAN, LONGTAIL_DONE } from '../../evals/intent/composer-longtail.mjs';
import { composerRoute, doneStatement } from './intentRouter.js';

test('长尾 90 句：规模锁定 40/30/20', () => {
  assert.deepEqual([LONGTAIL_ROUTE.length, LONGTAIL_PLAN.length, LONGTAIL_DONE.length], [40, 30, 20]);
});

for (const [name, rows] of [['① 口语路由', LONGTAIL_ROUTE], ['② 计划', LONGTAIL_PLAN]]) {
  test('长尾 ' + name + '：全部按期望分流', () => {
    const bad = rows.filter(([t, exp]) => composerRoute(t).route !== exp).map(([t, exp]) => t + ' → ' + composerRoute(t).route + '(' + composerRoute(t).reasonCode + ')，期望 ' + exp);
    assert.deepEqual(bad, []);
  });
}

test('长尾 ③ 口头完成：全部 chat + doneStatement', () => {
  const bad = LONGTAIL_DONE.filter(([t]) => composerRoute(t).route !== 'chat' || doneStatement(t) !== true).map(([t]) => t);
  assert.deepEqual(bad, []);
});

test('反向护栏：时间修饰名词仍是办完；未来状语不是办完（避免误标完成已有任务）', () => {
  for (const t of ['明天的报告交了', '房租交了', '今天的会开完了', '快递收到了', '报告交了，放心吧']) assert.equal(doneStatement(t), true, t);
  for (const t of ['明天早上把药吃了', '周五之前把报告交了', '过两天把水电费交了', '我快上课了', '下班了']) assert.equal(doneStatement(t), false, t);
  for (const t of ['回头再聊', '回头看看', '一会儿见', '回头见', '过两天就好了', '陪我聊会天', '这个视频挺好笑', '唉，明天又要上班了', '下班了', '好累啊', '今天天气不错', '晚上吃啥', '你还是挺聪明的']) assert.equal(composerRoute(t).route, 'chat', t);
});
