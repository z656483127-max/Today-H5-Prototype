// suppression.test.mjs — B1b #62 屏蔽机制链条纯函数测试（无副作用；store 用临时目录）。
// 覆盖：规则校验（scope/taskId/topic/reason/ttl 上限）、有效期/撤回判定、checkSuppression 优先级
//      （task > theme > global）与过期/撤回忽略、applySuppressionChain 四步（观测/标记/拦截/可查可改）、
//      JSON 域规则表 CRUD（建/查/改/撤）+ 损坏 fail-closed。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SUPPRESSION_SCOPES,
  DEFAULT_TTL_MS,
  MAX_TTL_MS,
  normalizeRule,
  isRuleActive,
  ruleRevocable,
  checkSuppression,
  applySuppressionChain,
  createSuppressionStore,
} from './suppression.js';

const NOW = 1700000000000;
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sup-')), 'suppression-rules.json');

function rule(over = {}) {
  const n = normalizeRule({ scope: 'theme', topic: '合作方案', reason: '你之前拒接过这类', ...over }, { actor: 'a', now: () => NOW });
  assert.equal(n.ok, true, JSON.stringify(n));
  return n.rule;
}

test('规则校验：scope/taskId/topic/reason/ttl 分支 fail-closed', () => {
  assert.deepEqual([...SUPPRESSION_SCOPES], ['task', 'theme', 'global']);
  assert.equal(normalizeRule(null, { actor: 'a' }).ok, false);
  assert.equal(normalizeRule({ scope: 'bogus', reason: 'r' }, { actor: 'a' }).ok, false);
  assert.equal(normalizeRule({ scope: 'task', reason: 'r' }, { actor: 'a' }).ok, false, 'task 缺 taskId');
  assert.equal(normalizeRule({ scope: 'theme', reason: 'r' }, { actor: 'a' }).ok, false, 'theme 缺 topic');
  assert.equal(normalizeRule({ scope: 'theme', topic: 'x', reason: '' }, { actor: 'a' }).ok, false, '缺理由');
  assert.equal(normalizeRule({ scope: 'theme', topic: 'x', reason: 'r', ttlMs: 0 }, { actor: 'a' }).ok, false);
  assert.equal(normalizeRule({ scope: 'theme', topic: 'x', reason: 'r', ttlMs: -5 }, { actor: 'a' }).ok, false);
  assert.equal(normalizeRule({ scope: 'theme', topic: 'x', reason: 'r', ttlMs: MAX_TTL_MS + 1 }, { actor: 'a' }).ok, false, '不允许永久/超期屏蔽');
  assert.equal(normalizeRule({ scope: 'theme', topic: 'x', reason: 'r', ttlMs: 'abc' }, { actor: 'a' }).ok, false);
  const okGlobal = normalizeRule({ scope: 'global', reason: '全部降噪' }, { actor: 'a', now: () => NOW });
  assert.equal(okGlobal.ok, true);
  assert.equal(okGlobal.rule.topic, null);
  assert.equal(okGlobal.rule.ttlMs, DEFAULT_TTL_MS);
  assert.equal(okGlobal.rule.expiresAt, new Date(NOW + DEFAULT_TTL_MS).toISOString());
});

test('有效期：过期/撤回均不生效', () => {
  const r = rule({ ttlMs: 1000 });
  assert.equal(isRuleActive(r, NOW), true);
  assert.equal(isRuleActive(r, NOW + 999), true);
  assert.equal(isRuleActive(r, NOW + 1000), false, '到期即失效');
  const revoked = { ...r, revokedAt: new Date(NOW).toISOString() };
  assert.equal(isRuleActive(revoked, NOW), false);
  assert.equal(ruleRevocable(r).method, 'DELETE');
  assert.match(ruleRevocable(r).path, /^\/api\/tomorrow\/suppression\//);
});

test('checkSuppression：task > theme > global 优先级，过期/撤回忽略', () => {
  const taskRule = rule({ scope: 'task', taskId: 't1', reason: '单任务屏蔽' });
  const themeRule = rule({ scope: 'theme', topic: '合作方案', reason: '同主题屏蔽' });
  const globalRule = rule({ scope: 'global', topic: undefined, reason: '全局降噪' });
  const rules = [globalRule, themeRule, taskRule];
  const target = { taskId: 't1', theme: '合作方案', topic: '合作方案' };
  const hit = checkSuppression(rules, target, { now: NOW });
  assert.equal(hit.blocked, true);
  assert.equal(hit.scope, 'task');
  assert.equal(hit.ruleId, taskRule.id);
  assert.equal(hit.revocable.kind, 'suppression');

  const themeOnly = checkSuppression(rules, { taskId: 't2', theme: '合作方案' }, { now: NOW });
  assert.equal(themeOnly.scope, 'theme');
  const globalOnly = checkSuppression(rules, { taskId: 't9', theme: '别的' }, { now: NOW });
  assert.equal(globalOnly.scope, 'global');

  const expiredRules = [{ ...taskRule, expiresAt: new Date(NOW - 1).toISOString() }, { ...themeRule, expiresAt: new Date(NOW - 1).toISOString() }];
  assert.equal(checkSuppression(expiredRules, target, { now: NOW }).blocked, false);
  const revokedRules = [{ ...taskRule, revokedAt: new Date(NOW).toISOString() }];
  assert.equal(checkSuppression(revokedRules, target, { now: NOW }).blocked, false);
  assert.equal(checkSuppression(null, target, { now: NOW }).blocked, false);
});

test('applySuppressionChain：四步（observed/marked/blocked/viewable）+ 只标注不改原对象', () => {
  const rules = [rule({ scope: 'theme', topic: '合作方案', reason: '同主题降噪' })];
  const input = [
    { id: 't1', title: '合作方案', theme: '合作方案', reason: 'OWN 规则版：现在给' },
    { id: 't2', title: '竞品资料', theme: '竞品资料', reason: 'OWN 规则版：现在给' },
  ];
  const frozen = JSON.stringify(input);
  const out = applySuppressionChain(input, rules, { now: NOW });
  assert.equal(out.chain.observed, 2);
  assert.equal(out.chain.marked, 1);
  assert.equal(out.chain.blocked, 1);
  assert.equal(out.chain.viewable, 1);
  assert.equal(out.items[0].suppressed, true);
  assert.equal(out.items[0].state, 'suppressed');
  assert.equal(out.items[0].chainStep, 3);
  assert.match(out.items[0].reason, /屏蔽链：同主题降噪/);
  assert.equal(out.items[0].suppression.revocable.method, 'DELETE');
  assert.equal(out.items[1].suppressed, undefined, '未命中条目不标注');
  assert.equal(JSON.stringify(input), frozen, '不修改入参');
});

test('规则表 JSON 域：建/查/改/撤 + actor 隔离 + 撤回幂等', () => {
  const filePath = tmpFile();
  let nowMs = NOW;
  const s = createSuppressionStore({ filePath, now: () => nowMs });
  const c = s.create({ actor: 'a', scope: 'theme', topic: '合作方案', reason: '降噪', ttlMs: 60000 });
  assert.equal(c.ok, true);
  assert.equal(c.active, true);
  const id = c.rule.id;
  assert.equal(s.list('a').rules.length, 1);
  assert.equal(s.list('b').rules.length, 0, 'actor 隔离');
  assert.equal(s.get('a', id).id, id);
  assert.equal(s.get('b', id), null);
  // 改理由/改期
  const u = s.update('a', id, { reason: '改理由', ttlMs: 120000 });
  assert.equal(u.ok, true);
  assert.equal(u.rule.reason, '改理由');
  assert.equal(u.rule.ttlMs, 120000);
  // 撤回（保留记录、不物理删除；可查）
  const rv = s.revoke('a', id);
  assert.equal(rv.ok, true);
  assert.equal(rv.rule.revokedAt, new Date(NOW).toISOString());
  assert.equal(s.list('a', { includeRevoked: true }).rules.length, 1, '撤回后仍可查');
  assert.equal(s.list('a', { includeRevoked: false }).rules.length, 0, '活动规则排除已撤回');
  assert.equal(s.revoke('a', id).alreadyRevoked, true, '重复撤回幂等');
  assert.equal(s.update('a', id, { reason: 'x' }).error.code, 'suppression.revoked');
  assert.equal(s.revoke('a', 'missing').error.code, 'suppression.not_found');
  // 到期后 active 过滤
  nowMs = NOW + 10 * 24 * 3600 * 1000;
  assert.equal(s.list('a', { includeRevoked: false }).rules.length, 0);
});

test('规则表：非法建规则 fail-closed；损坏文件抛错', () => {
  const filePath = tmpFile();
  const s = createSuppressionStore({ filePath });
  assert.equal(s.create({ actor: 'a', scope: 'theme', reason: 'r' }).ok, false);
  fs.writeFileSync(filePath, '{"version":1,"rules":[{"id":1}]}', 'utf8');
  assert.throws(() => s.list('a'), /invalid suppression rule/);
});

// —— feed 接线契约（task-78 K3）——
// 镜像 app/api/tomorrow/feed/route.js 的屏蔽段（GET 只读规则 → context 之后逐卡 checkSuppression → 命中降 skip +
// 撤回入口 + 摘要仅数量）；HTTP 端到端另由隔离实例 3948 验证。此处保证纯函数契约与零回归边界。
function feedCard(over = {}) {
  return {
    id: 't1',
    title: '明天行动清单（1 项）',
    theme: '整理合作方案',
    decision: 'give_now',
    reason: 'OWN 规则版：已保存且未完成，现在给',
    feedbackItems: [],
    ...over,
  };
}
function applySuppressionToFeed(items, rules, { now = NOW } = {}) {
  const active = Array.isArray(rules) ? rules.filter((r) => isRuleActive(r, now)) : [];
  let matched = 0;
  const out = items.map((card) => {
    const hit = active.length ? checkSuppression(active, { taskId: card.id, theme: card.theme, topic: card.theme }, { now }) : { blocked: false };
    if (!hit.blocked) return { ...card };
    matched += 1;
    return {
      ...card,
      decision: 'skip',
      reason: card.reason + '；已按屏蔽规则不给（可撤回）',
      suppressed: true,
      suppressionId: hit.ruleId,
      suppression: { ruleId: hit.ruleId, scope: hit.scope, reason: hit.reason, expiresAt: hit.expiresAt, revocable: hit.revocable },
    };
  });
  return { items: out, summary: { active: active.length, matched } };
}

test('feed 接线：task 规则命中→skip + 理由追加 + suppressionId；未命中原样（零回归）', () => {
  const taskRule = rule({ scope: 'task', taskId: 't1', reason: '单任务屏蔽' });
  const cards = [feedCard(), feedCard({ id: 't2' })];
  const frozen = JSON.stringify(cards);
  const { items, summary } = applySuppressionToFeed(cards, [taskRule]);
  assert.equal(summary.active, 1);
  assert.equal(summary.matched, 1);
  assert.equal(items[0].decision, 'skip');
  assert.match(items[0].reason, /已按屏蔽规则不给（可撤回）/);
  assert.equal(items[0].suppressed, true);
  assert.equal(items[0].suppressionId, taskRule.id);
  assert.equal(items[0].suppression.scope, 'task');
  assert.equal(items[0].suppression.revocable.method, 'DELETE');
  assert.match(items[0].suppression.revocable.path, /\/api\/tomorrow\/suppression\//);
  // 零回归：未命中卡片字段完全不变，也无 suppressed 标注
  assert.deepEqual(items[1], cards[1]);
  assert.equal(items[1].decision, 'give_now');
  assert.equal(items[1].suppressed, undefined);
  assert.equal(items[1].suppressionId, undefined);
  assert.equal(JSON.stringify(cards), frozen, '不修改入参（GET 纯读）');
});

test('feed 接线：theme 规则命中同主题多卡；不同主题不受影响', () => {
  const themeRule = rule({ scope: 'theme', topic: '整理合作方案', reason: '同主题降噪' });
  const cards = [
    feedCard({ id: 't1', theme: '整理合作方案' }),
    feedCard({ id: 't2', theme: '整理合作方案' }),
    feedCard({ id: 't3', theme: '联系供应商', decision: 'give_brief' }),
  ];
  const { items, summary } = applySuppressionToFeed(cards, [themeRule]);
  assert.equal(summary.matched, 2);
  assert.equal(items[0].decision, 'skip');
  assert.equal(items[1].decision, 'skip');
  assert.equal(items[0].suppressionId, themeRule.id);
  assert.equal(items[1].suppressionId, themeRule.id);
  assert.equal(items[2].decision, 'give_brief', '不同主题保持原决策');
  assert.equal(items[2].suppressed, undefined);
});

test('feed 接线：task > theme > global 优先级保持不变；global 命中全部', () => {
  const taskRule = rule({ scope: 'task', taskId: 't1', reason: '单任务' });
  const themeRule = rule({ scope: 'theme', topic: '整理合作方案', reason: '同主题' });
  const globalRule = rule({ scope: 'global', topic: undefined, reason: '全局降噪' });
  const cards = [feedCard({ id: 't1' }), feedCard({ id: 't2' }), feedCard({ id: 't3', theme: '联系供应商' })];
  const { items } = applySuppressionToFeed(cards, [globalRule, themeRule, taskRule]);
  assert.equal(items[0].suppression.scope, 'task');
  assert.equal(items[0].suppressionId, taskRule.id);
  assert.equal(items[1].suppression.scope, 'theme');
  assert.equal(items[1].suppressionId, themeRule.id);
  assert.equal(items[2].suppression.scope, 'global');
  assert.equal(items[2].suppressionId, globalRule.id);
  // 已被既有决策链判为 later 的卡，命中屏蔽同样降为 skip（遮住而不是延后）
  const laterHit = applySuppressionToFeed([feedCard({ decision: 'later' })], [taskRule]);
  assert.equal(laterHit.items[0].decision, 'skip');
});

test('feed 接线：撤回/过期立刻恢复 give_now（GET 无缓存语义）', () => {
  const taskRule = rule({ scope: 'task', taskId: 't1', reason: '单任务' });
  const cards = [feedCard()];
  const revoked = { ...taskRule, revokedAt: new Date(NOW).toISOString() };
  const expired = { ...taskRule, expiresAt: new Date(NOW - 1).toISOString() };
  for (const rules of [[revoked], [expired]]) {
    const out = applySuppressionToFeed(cards, rules);
    assert.equal(out.items[0].decision, 'give_now');
    assert.equal(out.items[0].suppressed, undefined);
    assert.equal(out.summary.matched, 0);
    assert.equal(out.summary.active, 0);
  }
  // store 级闭环：建→命中→撤→恢复；到期→不命中
  let nowMs = NOW;
  const s = createSuppressionStore({ filePath: tmpFile(), now: () => nowMs });
  const c = s.create({ actor: 'a', scope: 'task', taskId: 't1', reason: '临时屏蔽', ttlMs: 1000 });
  assert.equal(c.ok, true);
  const activeRules = () => s.list('a', { includeRevoked: false }).rules;
  assert.equal(applySuppressionToFeed(cards, activeRules(), { now: nowMs }).items[0].decision, 'skip');
  s.revoke('a', c.rule.id);
  assert.equal(applySuppressionToFeed(cards, activeRules(), { now: nowMs }).items[0].decision, 'give_now', '撤回后立即恢复');
  const c2 = s.create({ actor: 'a', scope: 'task', taskId: 't1', reason: '短期', ttlMs: 500 });
  nowMs = NOW + 501;
  assert.equal(applySuppressionToFeed(cards, activeRules(), { now: nowMs }).items[0].decision, 'give_now', '到期后不命中');
  assert.equal(c2.ok, true);
});

test('feed 接线：空/非法规则不影响任何卡片；摘要不泄露规则明细', () => {
  const cards = [feedCard(), feedCard({ id: 't2', decision: 'later' })];
  const frozen = JSON.stringify(cards);
  for (const rules of [null, undefined, [], [null], [{}], [{ scope: 'bogus', reason: 'x' }]]) {
    const out = applySuppressionToFeed(cards, rules);
    assert.deepEqual(out.items, cards, JSON.stringify(rules));
    assert.equal(out.summary.matched, 0);
    assert.equal(out.summary.active, 0);
    assert.equal(Object.keys(out.summary).sort().join(','), 'active,matched', '摘要只有数量，无规则明细');
  }
  assert.equal(JSON.stringify(cards), frozen);
});