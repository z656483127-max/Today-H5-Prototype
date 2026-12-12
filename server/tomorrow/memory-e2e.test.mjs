// 记忆链路端到端契约测试（cc 式：先建网，能证明"写入→注入→检索"三段每一步）
// 守什么（阶段 0 建网）：
//   ① 写入的侧聊摘要必须能被注入带出（不是只测函数返回，要断言注入 head 内容）；
//   ② 注入必须把"当前会话自己"排除（不重复带自己的话）；
//   ③ 语义污染：问句 / 错误回复类内容不应被当作事实写入（语义闸契约，先红后修）；
//   ④ 注入省略（indexOmitted）时必须能证明"新写入的事实没被常驻带出"，供检索兜底判断；
//   ⑤ 吞错可观测：写失败要留 memory.side_write_failed 事件，不能静默。
// 隔离：全部临时目录，不碰主仓数据；不启动 HTTP。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildInjection } from './memory/inject.js';

const actor = 'own-e2e';
const now = Date.UTC(2026, 11, 12, 9, 0, 0);

function fact(over = {}) {
  return {
    factId: 'f-' + Math.random().toString(36).slice(2, 8),
    actor,
    text: '事实',
    scope: 'global',
    type: 'fact',
    certainty: 'stated',
    createdAt: new Date(now).toISOString(),
    ...over,
  };
}

// ① 写入 → 注入：侧聊摘要写进记忆后，主对话注入 head 必须真的带上它
test('E2E-① 侧聊写入 → 主对话注入必须带出（不是只测函数返回）', () => {
  const summaries = [fact({ text: '评审材料准备到哪一步 → 材料还没到位', source: 'side:conv-a1' })];
  const out = buildInjection({ residents: [], retrieved: [], sideSummaries: summaries, sideMemory: true, currentConversationId: 'main' });
  const head = String(out?.head || '');
  assert.ok(head.includes('其他会话最近'), '注入必须出现「其他会话最近」段');
  assert.ok(head.includes('材料还没到位'), '注入必须真的带出侧聊结论（内容断言，不是形状断言）');
});

// ② 当前会话自己的话不重复注入
test('E2E-② 当前会话自己的摘要不重复注入', () => {
  const summaries = [fact({ text: '当前会话内容', source: 'side:conv-now' })];
  const out = buildInjection({ residents: [], retrieved: [], sideSummaries: summaries, sideMemory: true, currentConversationId: 'conv-now' });
  assert.ok(!String(out?.head || '').includes('其他会话最近'), '当前会话不注入自己');
});

// ③ 语义污染：问句/错误回复不能被当成"侧聊事实"写进去（语义闸契约）
// 说明：这里校验写入前的语义判定函数（semanticGate），先红后修；A 方案实现后应绿。
test('E2E-③ 语义闸：问句与"没听你提过"类回复不得写入', async () => {
  const mod = await import('./memory/sideSemanticGate.js').catch(() => null);
  assert.ok(mod, '缺少 memory/sideSemanticGate.js（A 方案待实现）');
  const gate = mod.sideSemanticGate;
  assert.ok(typeof gate === 'function', 'sideSemanticGate 必须是函数');
  assert.equal(gate('评审材料准备到哪一步了'), false, '问句不写');
  assert.equal(gate('我的发布会定在哪天、在哪'), false, '问句不写');
  assert.equal(gate('评审材料准备到哪一步了 → 你说过的没说与发布会有关的：没有这条记录'), false, '错误回复不写');
  assert.equal(gate('我的发布会定在 12 月 20 日，地点是杭州西溪'), true, '事实照写');
  assert.equal(gate('材料截止是今天 15:00，已经过了三个半小时 → 材料还没到位'), true, '事实+结论照写');
  // 助手回复里带问号不拦（助手反问很正常）：问号只判"用户原话"段
  assert.equal(gate('我们公司年会定在 1 月 18 日，在苏州金鸡湖 → 记下了。要不要顺便订酒店？'), true, '助手反问不拦事实');
  assert.equal(gate('发布会定在杭州西溪 → 好的，需要我提醒你吗？'), true, '助手反问不拦事实2');
});

// ④ 注入省略可观测：indexOmitted>0 时，注入必须能证明"省略了多少条"
test('E2E-④ 注入省略必须如实上报（indexOmitted）', () => {
  // 大量常驻事实，超过注入上限
  const residents = Array.from({ length: 80 }, (_, i) => fact({
    text: '偏好 ' + i + '：这是他的一条常驻记忆，用来把索引挤满',
    subject: 'self',
  }));
  const out = buildInjection({ residents, retrieved: [], sideSummaries: [], sideMemory: true });
  assert.ok(out && out.stats, '必须有 stats');
  assert.equal(typeof out.stats.indexOmitted, 'number', 'indexOmitted 必须是数字（可观测）');
});

// ⑤ 吞错可观测：写失败要留事件（不能静默）
test('E2E-⎔ saveAs 返回 ok:false 也必须留失败事件（假写入可观测）', async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(path.resolve(here, 'chat', 'admission.js'), 'utf8');
  assert.ok(/saved\.ok === false/.test(src), 'saveAs 返回 ok:false 必须判失败（fail-closed）');
  assert.ok(/saveAs_not_ok|saved\.code/.test(src), '失败原因必须进事件');
});

test('E2E-⑤ 侧聊写失败必须留事件（不静默吞错）', async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(path.resolve(here, 'chat', 'admission.js'), 'utf8');
  assert.ok(
    /memory\.side_write_failed|side_write_failed/.test(src),
    '侧聊写入失败必须留事件 memory.side_write_failed（当前是静默 catch）',
  );
});
