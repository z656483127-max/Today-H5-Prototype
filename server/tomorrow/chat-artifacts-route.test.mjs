// 12-10 对照 Today「能做 PPT/表格/文档/可视化页」实测修的三处：
// ① 要文件的请求不再被追问「给谁用/预算/谁验收」；② 长对话里模型照抄历史「做好了」不调工具 → 本轮贴提醒；
// ③ DeepSeek 把调用写成 DSML 标记吐进正文 → 解析成真调用，历史副本里整段去掉
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { recoverDsmlToolCalls, modelCopyOfReply } from './chat/reply.js';
import { screenGaps } from './application/gapDetect.js';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const DS = '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="generate_visual_page">\n<｜｜DSML｜｜ parameter name="title" string="true">温泉 vs 滑雪</｜｜DSML｜｜ parameter>\n<｜｜DSML｜｜ parameter name="rows" string="false">[1,2]</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>';

test('DSML 伪调用：本轮开放的工具 → 解析成真调用（string=false 按 JSON）；没开放的 / 没有标记的不猜', () => {
  const c = recoverDsmlToolCalls(DS, [{ function: { name: 'generate_visual_page' } }]);
  assert.equal(c.length, 1);
  assert.deepEqual(JSON.parse(c[0].function.arguments), { title: '温泉 vs 滑雪', rows: [1, 2] });
  assert.equal(recoverDsmlToolCalls(DS, [{ function: { name: 'task_create' } }]), null);
  assert.equal(recoverDsmlToolCalls('普通回复', [{ function: { name: 'generate_visual_page' } }]), null);
  assert.doesNotMatch(modelCopyOfReply('好的\n' + DS), /DSML/, '历史副本里整段去掉');
});

test('要文件的请求直接产出，不追问验收人/预算', () => {
  for (const t of ['帮我做一份季度报告的PPT，5页左右', '帮我做个Excel表格，列一下下周要做的事']) {
    const g = screenGaps({ text: t });
    assert.equal((g.questions || []).length, 0, t);
  }
});

test('文档意图轮：贴本轮提醒（先调工具、没调不能说做好了）', () => {
  const src = fs.readFileSync(new URL('./chat/reply.js', import.meta.url), 'utf8');
  // R7 P1-A：常见材料请求默认走模型 + 真实来源（materialWanted），文档路由与活材料轮都要贴本轮提醒。
  assert.match(src, /const docReminder = \(intent\?\.intent === 'document' \|\| materialWanted\)/);
  assert.match(src, /\[changeGuide, doneGuide, docReminder\]/);
});

test('可视化页：「做个可视化页面」「做成时间线网页」路由到页面（generate_visual_page）；有文档词的仍是文档；没调工具编链接 → 更正', async () => {
  const { routeIntent } = await import('./intentRouter.js');
  const { artifactClaimCorrection } = await import('./chat/reply.js');
  for (const t of ['帮我生成一个可视化网页，对比杭州温泉和室内滑雪两个方案', '做个可视化页面看看我这周的安排', '把下周的事做成一张时间线网页']) {
    const r = routeIntent(t); assert.deepEqual([r.intent, r.formatHint], ['document', 'page'], t);
  }
  assert.equal(routeIntent('帮我做一份季度报告的PPT').formatHint, 'pptx');
  assert.equal(routeIntent('今天天气怎么样').intent, 'chat');
  assert.match(artifactClaimCorrection('页面生成了，点开看：\n/api/generate/v1/artifacts/7Kp3nQvTbM5rWxLcHsYdFgZaE9oJ2u', []), /更正/);
  const html = tomorrowPageSource();
  assert.match(html, /if\(isViz && !apiOn\(\)\)\{ handleVizRequest\(text\); \}/, '有服务端时不再出本地样板页');
});

test('可视化页：正文里有裸 URL 也补【页面】卡（A 线真机 T3）；工具不再让模型「直接把链接给用户」', () => {
  const src = fs.readFileSync(new URL('./chat/reply.js', import.meta.url), 'utf8');
  assert.match(src, /if \(line && !finalText\.includes\(line\.trim\(\)\) && !signal\.aborted\) \{/);
  const tools = fs.readFileSync(new URL('../../lib/tools.js', import.meta.url), 'utf8');
  assert.doesNotMatch(tools, /直接把链接给用户/);
  assert.match(tools, /页面卡会由系统自动附在你这条回复下面/);
});
