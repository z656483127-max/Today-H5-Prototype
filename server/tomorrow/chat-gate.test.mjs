// chat-gate.test.mjs —— 2026-12-10 稳定性线：/api/chat 频控 + 每日 token 预算
// 契约：
//   ① 每 actor 每分钟 N 轮（TOMORROW_CHAT_RATE_MAX，默认 20；0 关闭），第 N+1 轮 429 chat.rate_limited
//      + Retry-After 秒；不同 actor 互不影响。
//   ② 每 actor 每业务日（Asia/Shanghai）chat token 预算（TOMORROW_CHAT_DAILY_TOKEN_BUDGET，默认 5,000,000；
//      0 关闭）：按 usageLedger 的 usage.json 统计 input+output；超额 429 chat.daily_token_budget_exceeded，
//      次日 0 点自动恢复；账本不可读 fail-open（不阻断聊天）。
//   ③ /api/chat 路由必须在 ownerSession 之后、SSE 之前调用 chatAdmissionGate（静态接线）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-gate-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_CHAT_RATE_MAX = '0';
process.env.TOMORROW_CHAT_DAILY_TOKEN_BUDGET = '0';
test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

const {
  CHAT_ENDPOINT, chatAdmissionGate, chatDailyTokenBudget, chatDayStart, chatRateMax,
  dailyChatTokens, resetChatGate,
} = await import('./chatGate.js');

const usagePath = path.join(dir, 'usage.json');
function writeUsage(actors) {
  fs.writeFileSync(usagePath, JSON.stringify({ version: 1, actors }));
}
const DAY_MS = 86_400_000;
const SHANGHAI_OFFSET_MS = 8 * 3_600_000;

test('业务日边界：Asia/Shanghai 0 点切日（UTC 16:00）', () => {
  const before = Date.parse('2026-12-10T15:59:59Z'); // 北京 12-10 23:59:59
  const after = Date.parse('2026-12-10T16:00:00Z');  // 北京 12-11 00:00:00
  assert.equal(chatDayStart(before), Date.parse('2026-12-09T16:00:00Z'));
  assert.equal(chatDayStart(after), Date.parse('2026-12-10T16:00:00Z'));
  assert.equal(chatDayStart(before) + DAY_MS, chatDayStart(after));
});

test('token 统计：只算本 actor、本业务日、kind=chat 的 input+output', () => {
  const now = Date.parse('2026-12-10T04:00:00Z'); // 北京 12:00
  const start = chatDayStart(now);
  writeUsage({
    alice: { events: [
      { kind: 'chat', inputTokens: 100, outputTokens: 50, at: start + 1000 },
      { kind: 'search', inputTokens: 999, outputTokens: 999, at: start + 2000 },
      { kind: 'chat', inputTokens: 7, outputTokens: 3, at: start - 1 }, // 昨天
      { kind: 'chat', inputTokens: 5, outputTokens: 5, at: start + DAY_MS }, // 明天
      { kind: 'chat', inputTokens: 1, outputTokens: 1, at: now - SHANGHAI_OFFSET_MS },
    ] },
    bob: { events: [{ kind: 'chat', inputTokens: 7777, outputTokens: 7777, at: start + 1 }] },
  });
  const got = dailyChatTokens({ actor: 'alice', now, env: process.env });
  assert.equal(got.ok, true);
  assert.equal(got.inputTokens, 101);
  assert.equal(got.outputTokens, 51);
  assert.equal(got.tokens, 152);
  assert.equal(got.events, 2);
  assert.equal(dailyChatTokens({ actor: 'bob', now, env: process.env }).tokens, 15554);
  assert.equal(dailyChatTokens({ actor: 'nobody', now, env: process.env }).tokens, 0);
});

test('每日 token 预算：超额 429 + Retry-After 到次日 0 点；0=关闭；账本损坏 fail-open', () => {
  const now = Date.parse('2026-12-10T04:00:00Z');
  writeUsage({ carol: { events: [{ kind: 'chat', inputTokens: 800, outputTokens: 200, at: now }] } });
  const env = { TOMORROW_CHAT_RATE_MAX: '0', TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '1000' };
  const blocked = chatAdmissionGate({ actor: 'carol', now, env });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.code, 'chat.daily_token_budget_exceeded');
  assert.match(blocked.body.message, /预算/);
  assert.ok(Number(blocked.headers['Retry-After']) > 0);
  assert.equal(blocked.body.used, 1000);

  const high = chatAdmissionGate({ actor: 'carol', now, env: { ...env, TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '1001' } });
  assert.equal(high, null, '未达上限放行');
  assert.equal(chatAdmissionGate({ actor: 'carol', now, env: { ...env, TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '0' } }), null, '0=关闭');

  fs.writeFileSync(usagePath, '{not json');
  assert.equal(chatAdmissionGate({ actor: 'carol', now, env }), null, '账本不可读时 fail-open');
  fs.rmSync(usagePath, { force: true });
  assert.equal(chatAdmissionGate({ actor: 'carol', now, env }), null, '账本不存在时按 0');
});

test('频控：每 actor 每分钟 N 轮，第 N+1 轮 429 chat.rate_limited + Retry-After；不同 actor 独立', () => {
  resetChatGate();
  assert.equal(chatRateMax({ TOMORROW_CHAT_RATE_MAX: '2' }), 2);
  assert.equal(chatRateMax({}), 20);
  assert.equal(chatRateMax({ TOMORROW_CHAT_RATE_MAX: '0' }), 0);
  const env = { TOMORROW_CHAT_RATE_MAX: '2', TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '0' };
  assert.equal(chatAdmissionGate({ actor: 'dave', env }), null);
  assert.equal(chatAdmissionGate({ actor: 'dave', env }), null);
  const blocked = chatAdmissionGate({ actor: 'dave', env });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.code, 'chat.rate_limited');
  assert.match(blocked.body.message, /频繁/);
  assert.ok(Number(blocked.headers['Retry-After']) >= 1);
  assert.equal(chatAdmissionGate({ actor: 'erin', env }), null, '另一个 actor 不受影响');
  resetChatGate();
});

test('路由接线：ownerSession 之后、beginChat/SSE 之前调用 chatAdmissionGate', () => {
  const source = fs.readFileSync(path.join(ROOT, 'app', 'api', 'chat', 'route.js'), 'utf8');
  const sessionAt = source.indexOf('ownerSession(req)');
  const gateAt = source.indexOf('chatAdmissionGate(');
  const beginAt = source.indexOf('beginChat(');
  assert.ok(sessionAt > 0 && gateAt > sessionAt && beginAt > gateAt, '闸门顺序：session → gate → beginChat');
  assert.match(source, /status: gate\.status/, '拒绝用 429 JSON 返回');
  const gateSource = fs.readFileSync(path.join(ROOT, 'server', 'tomorrow', 'chatGate.js'), 'utf8');
  assert.match(gateSource, /chat\.rate_limited/, '频控 code');
  assert.match(gateSource, /chat\.daily_token_budget_exceeded/, '预算 code');
});

test('R9.5 配发额度：chat-quota-grants.json 按 actor/day 加在基础日预算上；其他 actor 不受影响；过期不加', async () => {
  const { chatAdmissionGate, chatDailyTokenGrant, chatGrantBusinessDay } = await import('./chatGate.js');
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-grant-'));
  try {
    const actor = 'own-grant-test';
    const now = Date.parse('2026-12-16T03:00:00+08:00');
    const day = chatGrantBusinessDay(now);
    const usage = (actors) => fs.writeFileSync(path.join(dir2, 'usage.json'), JSON.stringify({ version: 1, actors }));
    const ev = (n) => ({ events: [{ kind: 'chat', at: now - 1000, inputTokens: Math.floor(n * 0.6), outputTokens: n - Math.floor(n * 0.6) }] });
    usage({ [actor]: ev(11000), 'own-b': ev(6000), 'own-c': ev(6000), 'own-d': ev(6000) });
    fs.writeFileSync(path.join(dir2, 'chat-quota-grants.json'), JSON.stringify({ version: 1, grants: [
      { actor, day, extraTokens: 5000, reason: 'test-today' },
      { actor: 'own-b', day: null, extraTokens: 9999, reason: 'test-daily' },
      { actor: 'own-d', day: '2026-12-15', extraTokens: 9999, reason: 'test-expired' },
    ] }));
    const env = { ...process.env, STORE_DATA_DIR: dir2, TOMORROW_CHAT_RATE_MAX: '0', TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '5000' };
    assert.equal(chatDailyTokenGrant({ actor, now, env }).extraTokens, 5000);
    assert.equal(chatDailyTokenGrant({ actor: 'own-b', now, env }).extraTokens, 9999);
    assert.equal(chatDailyTokenGrant({ actor: 'own-d', now, env }).extraTokens, 0, '过期配发不加');
    assert.equal(chatDailyTokenGrant({ actor: 'nobody', now, env }).extraTokens, 0);
    const blocked = chatAdmissionGate({ actor, env, now, limiter: null });
    assert.equal(blocked && blocked.status, 429);
    assert.equal(blocked.body.limit, 10000, '5000 基础 + 5000 配发');
    assert.equal(blocked.body.baseLimit, 5000);
    assert.equal(blocked.body.grantedTokens, 5000);
    assert.equal(chatAdmissionGate({ actor: 'own-b', env, now, limiter: null }), null, '6000 < 5000+9999 放行');
    const c = chatAdmissionGate({ actor: 'own-c', env, now, limiter: null });
    assert.equal(c && c.status, 429, '无配发 6000>5000 拒绝');
    assert.equal(c.body.limit, 5000);
    const d = chatAdmissionGate({ actor: 'own-d', env, now, limiter: null });
    assert.equal(d && d.status, 429, '过期配发不生效');
  } finally { try { fs.rmSync(dir2, { recursive: true, force: true }); } catch {} }
});
