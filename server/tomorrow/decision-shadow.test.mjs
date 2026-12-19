// S2 影子对照：旧的多处判断 vs 回复计划，只记录不生效。
import test from 'node:test';
import assert from 'node:assert/strict';
import { decisionShadowOf, decisionShadowLine, DECISION_SHADOW_PREFIX } from './chat/decisionShadow.js';
import { prepareReply } from './chat/reply.js';

const tool = (name) => ({ type: 'function', function: { name } });

test('一致：聊天轮两边都说聊；规则办事链两边都说办', () => {
  const chat = decisionShadowOf({ plan: { mode: 'chat', needs_action: false, needs_clarification: false }, intent: { intent: 'chat', decision: 'route' }, tools: [] });
  assert.deepEqual(chat.diffs, []);
  const act = decisionShadowOf({ plan: { mode: 'action', needs_action: true, needs_clarification: false }, intent: { intent: 'event', decision: 'route' }, work: true });
  assert.equal(act.agree, true);
});

test('不一致按类记下：路由与计划不符 / 只有一方要追问 / 只有旧链路给了写工具 / 只有计划要办', () => {
  const a = decisionShadowOf({ plan: { mode: 'chat' }, intent: { intent: 'task', decision: 'route' } });
  assert.ok(a.diffs.includes('route_vs_mode'));
  const b = decisionShadowOf({ plan: { mode: 'chat', needs_clarification: true }, intent: { intent: 'chat' } });
  assert.ok(b.diffs.includes('ask_only_plan'));
  const c = decisionShadowOf({ plan: { mode: 'chat' }, intent: { intent: 'chat' }, tools: [tool('event_create')] });
  assert.ok(c.diffs.includes('write_only_old'));
  const c2 = decisionShadowOf({ plan: { mode: 'chat' }, intent: { intent: 'chat' }, tools: [tool('event_create')], writeConsent: false });
  assert.ok(!c2.diffs.includes('write_only_old'), '写入许可已关 = 旧链路实际不会写');
  const d = decisionShadowOf({ plan: { mode: 'action', needs_action: true }, intent: { intent: 'chat' }, tools: [] });
  assert.ok(d.diffs.includes('act_only_plan'));
  assert.equal(decisionShadowOf({ plan: null }), null);
});

test('记录行只含判定与原因码，不含原话；prepareReply 的规则办事链也带出回复计划', () => {
  const r = prepareReply({ history: [{ role: 'user', content: '明天早上8点提醒我给小满带游泳包' }], taskTurns: null, replay: null, memory: null, noTools: false, toolContext: {}, thinking: undefined, workMeta: { actor: 'a', turnId: 't1', conversationId: 'c1' } });
  assert.ok(r.workAction, '规则办事链');
  assert.ok(r.responsePlan && r.responsePlan.mode, '回复计划随办事链返回');
  const s = decisionShadowOf({ plan: r.responsePlan, intent: r.intent, tools: r.tools, work: !!r.workAction });
  const line = decisionShadowLine(s);
  assert.ok(line.startsWith(DECISION_SHADOW_PREFIX));
  assert.ok(!line.includes('小满') && !line.includes('游泳包'));
});

test('S2 分类补齐：改时间 / 取消已有的事 → 计划判「办·改已有」，不再误判成交付物；修订上一版材料仍是交付', async () => {
  const { planResponse } = await import('./responsePlan.js');
  for (const t of ['改成11点', '取消明天的面试', '把买牛奶改到后天']) {
    const p = planResponse({ text: t });
    assert.equal(p.mode, 'action', t);
    assert.equal(p.reason, 'change_existing', t);
    assert.equal(p.artifact_allowed, false, t + '：改时间的轮不给生成文件');
  }
  const rev = planResponse({ text: '把这份方案的第二段改成三条要点', revisionContext: true });
  assert.notEqual(rev.reason, 'change_existing');
  assert.equal(planResponse({ text: '把客户提案改成给客户看的版本' }).mode, 'deliver', '改的是材料：仍是交付');
  assert.equal(planResponse({ text: '今天天气怎么样' }).mode, 'answer');
});

test('S2 第 3 步：接着助手上一句的短答按「办」判（与写工具越界闸同一口径）；没有上一句的同样短答不判办', async () => {
  const { planResponse } = await import('./responsePlan.js');
  const cases = [
    ['交电费', '提醒你什么事？说一句就好，比如「交电费」。', 'answer_write_question'],
    ['好', '要我帮你设个提醒吗？', 'accept_write_offer'],
    ['不是开会，是面试', '已设提醒：今天 18:24 开会。', 'correct_recent_write'],
  ];
  for (const [u, a, reason] of cases) {
    const p = planResponse({ text: u, priorAssistantText: a });
    assert.equal(p.mode, 'action', u);
    assert.equal(p.reason, reason, u);
  }
  assert.notEqual(planResponse({ text: '好', priorAssistantText: '今天天气不错。' }).mode, 'action', '没有提议就不是办');
  assert.notEqual(planResponse({ text: '交电费' }).reason, 'answer_write_question');
});
