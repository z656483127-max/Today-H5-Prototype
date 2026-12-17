// 任务卡 20261217-02 P1 语义判断影子期：只记录不生效；开关关零调用；硬边界合并；日志不含原文。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SEMANTIC_PROMPT, parseSemanticJudgement, semanticInputOf, semanticDims, ruleDims, diffDims, judgeSemantic,
} from './judge/semanticJudgement.js';
import {
  startSemanticShadow, readSemanticShadow, takeShadowRun, semanticShadowEnabled, shadowEntry, summarizeSemanticShadow,
} from './readModels/semanticShadow.js';
import { roleConfig } from './judge/roleModel.js';
import { planResponse } from './responsePlan.js';
import { routeIntent } from './intentRouter.js';

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'semshadow-'));
const J = (o = {}) => ({ act: 'none', is_completion_statement: false, is_question: false, is_schedule_request: false, unknown_term: null,
  memory_value: 'skip', needs_clarification: false, question: null, confidence: 0.9, evidence: '', reason: '', ...o });
const okComplete = (o) => async () => ({ ok: true, content: JSON.stringify(J(o)), usage: { prompt_tokens: 600, completion_tokens: 80 } });

test('角色：chat.judge = flash 不思考、影子期 3 秒超时（看清延迟分布）、观察期', () => {
  const c = roleConfig('chat', {}, { task: 'judge' });
  assert.equal(c.model, 'deepseek-flash');
  assert.equal(c.thinking, false);
  assert.equal(c.timeoutMs, 3000);
  assert.equal(c.stage, 'observing');
});

test('提示词讲原则不列触发词：8 条原则 + JSON 形状，没有「关键词/触发词」清单', () => {
  for (const k of ['act', 'is_completion_statement', 'is_question', 'is_schedule_request', 'unknown_term', 'memory_value', 'needs_clarification', 'confidence']) assert.ok(SEMANTIC_PROMPT.includes(k), k);
  assert.doesNotMatch(SEMANTIC_PROMPT, /关键词|触发词|命中/);
  assert.ok(SEMANTIC_PROMPT.length < 1500, '提示词不靠堆长度');
});

test('解析：不合 schema → null；置信度夹到 0..1；问题与未知词截断', () => {
  assert.equal(parseSemanticJudgement('不是 JSON'), null);
  assert.equal(parseSemanticJudgement(JSON.stringify(J({ act: 'maybe' }))), null);
  assert.equal(parseSemanticJudgement(JSON.stringify(J({ memory_value: 'all' }))), null);
  assert.equal(parseSemanticJudgement(JSON.stringify(J({ confidence: 'high' }))), null);
  const p = parseSemanticJudgement(JSON.stringify(J({ confidence: 3, question: '问'.repeat(100), unknown_term: '  ' })));
  assert.equal(p.confidence, 1);
  assert.equal(p.question.length, 60);
  assert.equal(p.unknown_term, null);
});

test('输入最小集：本句 ≤500 字 + 最近 4 条各 ≤200 字 + 程序给的附件事实；不含系统消息', () => {
  const history = [
    { role: 'system', content: '记忆：他住上海' },
    { role: 'user', content: '一' }, { role: 'assistant', content: '二' }, { role: 'user', content: '三〔附件：a.pdf · 文档 · 1 KB〕' },
    { role: 'assistant', content: 'x'.repeat(300) }, { role: 'user', content: '五' },
  ];
  const input = semanticInputOf({ text: '帮我看看〔附件：b.png · 图片 · 2 KB〕', history });
  assert.equal(input.recent.length, 4);
  assert.deepEqual(input.recent.map((m) => m.role), ['助手', '用户', '助手', '用户']);
  assert.equal(input.recent[2].text.length, 200);
  assert.equal(input.current, '帮我看看〔附件〕');
  assert.deepEqual(input.attachment, { new_this_turn: 1, earlier_in_conversation: 1 });
  assert.ok(!JSON.stringify(input).includes('住上海'));
});

test('硬边界 H1：没有行动也没有未知词时，模型想问也不问', () => {
  const d = semanticDims(J({ needs_clarification: true, question: '你想几点去？' }), { text: '下个月准备开始健身' });
  assert.equal(d.ask, false);
  assert.equal(d.action, false);
  const u = semanticDims(J({ unknown_term: '车将', needs_clarification: true }), { text: '车将又坏了' });
  assert.equal(u.ask, true);
  assert.equal(u.unknown, true);
});

test('硬边界 H2：deliver 低置信 / 完成陈述不放开产出；修订上一版、接受提议是程序事实照常放开', () => {
  assert.equal(semanticDims(J({ act: 'deliver', confidence: 0.3 }), { text: '整一份' }).artifact, false);
  assert.equal(semanticDims(J({ act: 'deliver', is_completion_statement: true }), { text: '纪要我整理好发群里了' }).artifact, false);
  assert.equal(semanticDims(J({ act: 'deliver' }), { text: '出一版下周健身计划' }).artifact, true);
  assert.equal(semanticDims(J({ act: 'none' }), { text: '第二段改短', rulePlan: { reason: 'revise_prior_material' } }).artifact, true);
  // act=do 低置信不执行
  assert.equal(semanticDims(J({ act: 'do', confidence: 0.4 }), { text: '张罗一下' }).action, false);
});

test('硬边界 H3/H8：明说别记永远 skip；profile 低置信降为 candidate', () => {
  const plan = planResponse({ text: '这个别记，我随口说的：我讨厌香菜' });
  assert.equal(plan.signals.memory, 'user_said_do_not_record');
  assert.equal(semanticDims(J({ memory_value: 'profile' }), { text: '这个别记', rulePlan: plan }).memory, 'skip');
  assert.equal(semanticDims(J({ memory_value: 'profile', confidence: 0.4 }), { text: '我对花生过敏' }).memory, 'candidate');
});

test('硬边界 H6：是不是日程由语义层判，建什么/缺什么由 parseWorkTime 定', () => {
  const now = Date.parse('2026-12-17T10:00:00+08:00');
  const ev = semanticDims(J({ is_schedule_request: true, needs_clarification: true }), { text: '明天下午三点开会', nowMs: now });
  assert.equal(ev.schedule, 'event');
  assert.equal(ev.ask, false, '解析成功就不追问，哪怕模型想问');
  const r = semanticDims(J({ is_schedule_request: true }), { text: '每天早上8点提醒我吃药', nowMs: now });
  assert.equal(r.schedule, 'routine');
  const nd = semanticDims(J({ is_schedule_request: true }), { text: '提醒我交水费', nowMs: now });
  assert.equal(nd.schedule, 'ask_date');
  assert.equal(nd.ask, true);
  // 作息陈述：模型判不是日程 → 不建例程
  assert.equal(semanticDims(J({ memory_value: 'profile' }), { text: '我每天早上六点起床', nowMs: now }).schedule, 'chat');
});

test('规则维度与逐维差异：快速路径只比日程；plan 路径比六维', () => {
  assert.deepEqual(ruleDims(null, { ok: true, intent: 'event', reasonCode: 'ak7-event' }), { path: 'fast', schedule: 'event' });
  // 审计 S7 真实分歧：作息陈述被规则当成建例程（快速路径）；语义层判不是日程 → 只差日程一维
  const intent = routeIntent('我每天早上六点起床');
  const fast = ruleDims(null, intent);
  const sem = semanticDims(J({ memory_value: 'candidate' }), { text: '我每天早上六点起床' });
  assert.deepEqual(diffDims(fast, sem), fast.schedule === 'chat' ? [] : ['schedule']);
  // plan 路径：六维逐一比较
  const plan = planResponse({ text: '下个月准备开始健身' });
  const rule = ruleDims(plan, { ok: true, intent: 'chat' });
  assert.equal(rule.path, 'plan');
  const sem2 = semanticDims(J({ memory_value: 'candidate' }), { text: '下个月准备开始健身' });
  const expected = ['action', 'artifact', 'ask', 'unknown', 'memory', 'schedule'].filter((k) => rule[k] !== sem2[k]);
  assert.deepEqual(diffDims(rule, sem2), expected);
  assert.deepEqual(diffDims({ path: 'fast', schedule: 'event' }, { ...sem, schedule: 'event' }), []);
  assert.deepEqual(diffDims(rule, null), []);
});

test('judgeSemantic：成功带用时/token；失败、mock、抛错都不外抛', async () => {
  const ok = await judgeSemantic({ current: '你好' }, { complete: okComplete({}) });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.tokens, { input: 600, output: 80 });
  assert.equal((await judgeSemantic({}, { complete: async () => ({ ok: false, code: 'cancelled' }) })).code, 'timeout');
  assert.equal((await judgeSemantic({}, { complete: async () => ({ ok: true, mocked: true, content: '{}' }) })).code, 'mocked');
  assert.equal((await judgeSemantic({}, { complete: async () => ({ ok: true, content: '乱码' }) })).code, 'parse_failed');
  assert.equal((await judgeSemantic({}, { complete: async () => { throw new Error('boom'); } })).ok, false);
});

test('开关：只有 TOMORROW_SEMANTIC_JUDGE=shadow 才开；关时不调模型', () => {
  assert.equal(semanticShadowEnabled({}), false);
  assert.equal(semanticShadowEnabled({ TOMORROW_SEMANTIC_JUDGE: '1' }), false);
  assert.equal(semanticShadowEnabled({ TOMORROW_SEMANTIC_JUDGE: 'shadow' }), true);
  let called = 0;
  const complete = async () => { called++; return { ok: true, content: '{}' }; };
  assert.equal(startSemanticShadow({ actor: 'u1', text: 'hi', history: [] }, { env: {}, deps: { complete } }), null);
  const on = { TOMORROW_SEMANTIC_JUDGE: 'shadow' };
  assert.equal(startSemanticShadow({ actor: 'u1', text: 'hi', history: [], replay: { id: 'x' } }, { env: on, deps: { complete, counter: new Map() } }), null, '重放不判');
  assert.equal(startSemanticShadow({ actor: 'u1', text: 'hi', history: [], noMemory: true }, { env: on, deps: { complete, counter: new Map() } }), null, '「这次聊天不记」不判');
  assert.equal(called, 0);
});

test('影子：只记录不生效——reply 不被改动；日志有两边维度与差异，不含原文/evidence/question/未知词', async () => {
  const filePath = path.join(dir(), 's.json');
  const env = { TOMORROW_SEMANTIC_JUDGE: 'shadow' };
  const text = '半小时后叫我收衣服，车将的事回头再说';
  const complete = async (opts) => {
    assert.equal(opts.json, true);
    assert.equal(opts.temperature, 0);
    const input = JSON.parse(opts.messages[1].content);
    assert.equal(input.current, text);
    assert.deepEqual(input.recent.map((m) => m.text), ['在吗', '在的']);
    return { ok: true, content: JSON.stringify(J({ act: 'do', is_schedule_request: true, unknown_term: '车将', question: '车将是什么？',
      needs_clarification: true, evidence: '收衣服', reason: '要提醒' })), usage: { prompt_tokens: 610, completion_tokens: 90 } };
  };
  const history = [{ role: 'user', content: '在吗' }, { role: 'assistant', content: '在的' }, { role: 'user', content: text }];
  const shadow = startSemanticShadow({ actor: 'u1', turnId: 't1', conversationId: 'main', text, history }, { env, deps: { complete, filePath, counter: new Map() } });
  assert.ok(shadow);
  const plan = planResponse({ text });
  const reply = { ok: true, model: { requestMode: 'real' }, intent: { ok: true, intent: 'chat' }, responsePlan: plan, tools: [] };
  const before = JSON.stringify(reply);
  const r = await shadow.settle(reply);
  assert.equal(JSON.stringify(reply), before, 'reply 不被改动');
  assert.equal(shadow.settle(reply), null, '同一轮只落一次');
  assert.ok(r.ok);
  const rows = readSemanticShadow({ actor: 'u1', filePath });
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.turnId, 't1');
  assert.equal(row.path, 'plan');
  assert.equal(row.semantic.unknown, true);
  assert.ok(Array.isArray(row.diff));
  assert.deepEqual(row.tokens, { input: 610, output: 90 });
  assert.ok(Number.isFinite(row.judgeMs) && Number.isFinite(row.prepMs) && Number.isFinite(row.extraWaitMs));
  const raw = JSON.stringify(row);
  for (const s of ['收衣服', '车将', '车将是什么', '要提醒']) assert.ok(!raw.includes(s), '日志不含原文片段 / 模型转述：' + s);
  assert.equal('reason' in row.model, false, '模型 reason 会转述原话，不落盘');
  assert.equal(row.textLen, text.length);
  assert.match(row.textHash, /^[0-9a-f]{16}$/);
});

test('影子：mock 模式 / 无 Key 不落日志；模型失败照样落一条带 error 的（算超时率）', async () => {
  const env = { TOMORROW_SEMANTIC_JUDGE: 'shadow' };
  const f1 = path.join(dir(), 'a.json');
  const s1 = startSemanticShadow({ actor: 'u1', text: 'hi', history: [] }, { env, deps: { complete: okComplete({}), filePath: f1, counter: new Map() } });
  assert.equal((await s1.settle({ ok: true, model: { requestMode: 'mock' } })).skipped, 'mock_mode');
  const s2 = startSemanticShadow({ actor: 'u1', text: 'hi', history: [] }, { env, deps: { complete: async () => ({ ok: true, mocked: true, content: '{}' }), filePath: f1, counter: new Map() } });
  assert.equal((await s2.settle({ ok: true, model: { requestMode: 'real' } })).skipped, 'mocked');
  assert.equal(readSemanticShadow({ filePath: f1 }).length, 0);
  const s3 = startSemanticShadow({ actor: 'u1', text: 'hi', history: [] }, { env, deps: { complete: async () => ({ ok: false, code: 'cancelled' }), filePath: f1, counter: new Map() } });
  await s3.settle({ ok: true, model: { requestMode: 'real' }, responsePlan: planResponse({ text: 'hi' }), intent: { ok: true, intent: 'chat' } });
  const rows = readSemanticShadow({ filePath: f1 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].error, 'timeout');
  assert.equal(rows[0].semantic, null);
  assert.deepEqual(rows[0].diff, []);
});

test('每人每日上限：超额本轮不判（默认 200，可配；0 = 不判）', () => {
  const counter = new Map();
  const env = { TOMORROW_SEMANTIC_SHADOW_DAILY_RUNS: '2' };
  const now = Date.parse('2026-12-17T10:00:00+08:00');
  assert.equal(takeShadowRun('u1', { env, now, counter }), true);
  assert.equal(takeShadowRun('u1', { env, now, counter }), true);
  assert.equal(takeShadowRun('u1', { env, now, counter }), false);
  assert.equal(takeShadowRun('u2', { env, now, counter }), true, '按人计');
  assert.equal(takeShadowRun('u1', { env, now: now + 24 * 3600e3, counter }), true, '第二天重置');
  assert.equal(takeShadowRun('u3', { env: { TOMORROW_SEMANTIC_SHADOW_DAILY_RUNS: '0' }, now, counter }), false);
});

test('快速路径（确定性日程）这一轮也记一条：只比日程维度', () => {
  const e = shadowEntry({ actor: 'u1', turnId: 't', text: '明天9点提醒我开会', reply: { intent: { ok: true, intent: 'event', reasonCode: 'ak7-event' } },
    judged: { ok: true, judgement: J({ act: 'do', is_schedule_request: true }), ms: 400 }, prepMs: 600, now: Date.parse('2026-12-17T10:00:00+08:00') });
  assert.equal(e.path, 'fast');
  assert.deepEqual(e.diff, []);
  assert.equal(e.extraWaitMs, 0);
});

test('接线：application/chat.js 在组装回复前发出、组装后 settle，且不 await 影子结果', () => {
  const src = fs.readFileSync(new URL('./application/chat.js', import.meta.url), 'utf8');
  const start = src.indexOf('startSemanticShadow({');
  const prep = src.indexOf('const reply = prepareOwnerReply(');
  const settle = src.indexOf('semanticShadow.settle(reply)');
  assert.ok(start > 0 && prep > start && settle > prep);
  assert.doesNotMatch(src, /await\s+semanticShadow/);
});

test('影子期汇总：逐维不一致率、超时率、等待分位数', () => {
  const base = { rule: { path: 'plan', action: false, artifact: false, ask: false, unknown: false, memory: 'skip', schedule: 'chat' } };
  const rows = [
    { ...base, semantic: { action: true, artifact: false, ask: false, unknown: false, memory: 'skip', schedule: 'chat' }, diff: ['action'], judgeMs: 400, extraWaitMs: 0, tokens: { input: 600, output: 80 }, path: 'plan' },
    { ...base, semantic: { action: false, artifact: false, ask: false, unknown: false, memory: 'skip', schedule: 'chat' }, diff: [], judgeMs: 500, extraWaitMs: 100, tokens: { input: 620, output: 90 }, path: 'plan' },
    { ...base, semantic: null, diff: [], error: 'timeout', judgeMs: 1200, extraWaitMs: 800, path: 'plan' },
    { rule: { path: 'fast', schedule: 'routine' }, semantic: { action: false, artifact: false, ask: false, unknown: false, memory: 'candidate', schedule: 'chat' }, diff: ['schedule'], judgeMs: 450, path: 'fast' },
  ];
  const s = summarizeSemanticShadow(rows);
  assert.equal(s.rows, 4);
  assert.equal(s.judged, 3);
  assert.equal(s.timeoutRate, 0.25);
  assert.equal(s.overBudgetRate, 0.25, '1200ms 预算：只有失败那条回退');
  assert.equal(summarizeSemanticShadow(rows, { budgetMs: 450 }).overBudgetRate, 0.5);
  assert.deepEqual(s.dims.action, { compared: 2, differ: 1, rate: 0.5, pairs: { 'false→true': 1 } });
  assert.deepEqual(s.dims.schedule.pairs, { 'routine→chat': 1 });
  assert.equal(s.dims.schedule.compared, 3);
  assert.deepEqual(s.tokens, { input: 610, output: 85 });
  assert.deepEqual(s.paths, { plan: 3, fast: 1 });
  assert.equal(s.anyDiff, 2);
  assert.deepEqual(summarizeSemanticShadow(null).dims.action, { compared: 0, differ: 0, rate: null, pairs: {} });
});
