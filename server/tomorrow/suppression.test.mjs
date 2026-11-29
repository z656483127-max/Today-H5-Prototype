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
