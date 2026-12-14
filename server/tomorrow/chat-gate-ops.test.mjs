// chat-gate-ops.test.mjs —— P0-6 内测运维（2026-12-14）：成本闸默认档 + 隔离低阈值 429 可读性核实。
// 核实结论（与 chat-gate.test.mjs 的原有默认断言一致，不改旧行为）：
//   · 代码默认值不是「无闸」：TOMORROW_CHAT_RATE_MAX 默认 20 轮/分钟/actor，TOMORROW_CHAT_DAILY_TOKEN_BUDGET 默认 5,000,000/业务日/actor；
//     只有显式设 0 才关闭（e2e/p5 的 0 / 50M / 1000 是测试档覆盖，不是默认）。
//   · 超额 429 体是普通 JSON（object:'error' + code + 中文 message + Retry-After），路由用 Response.json(..., {status}) 返回，不是 SSE / 5xx。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const {
  CHAT_GATE_BETA_DEFAULTS, chatAdmissionGate, chatDailyTokenBudget, chatRateMax, resetChatGate,
} = await import('./chatGate.js');

const NOW = Date.parse('2026-12-14T04:00:00Z');

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-gate-ops-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  return dir;
}
function writeUsage(dir, actors) {
  fs.writeFileSync(path.join(dir, 'usage.json'), JSON.stringify({ version: 1, actors }));
}

test('默认档有闸：20 轮/分钟/actor + 500 万 token/业务日/actor；仅显式 0 关闭；非法值回落默认', () => {
  assert.deepEqual(CHAT_GATE_BETA_DEFAULTS, { rateMaxPerMinute: 20, dailyTokenBudget: 5_000_000 });
  assert.equal(chatRateMax({}), 20, '未配置时默认 20，不是 0');
  assert.equal(chatDailyTokenBudget({}), 5_000_000, '未配置时默认 500 万，不是 0');
  assert.equal(chatRateMax({ TOMORROW_CHAT_RATE_MAX: '0' }), 0, '显式 0 才关闭频控');
  assert.equal(chatDailyTokenBudget({ TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '0' }), 0, '显式 0 才关闭预算');
  assert.equal(chatRateMax({ TOMORROW_CHAT_RATE_MAX: 'not-a-number' }), 20);
  assert.equal(chatDailyTokenBudget({ TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '-1' }), 5_000_000);
  assert.equal(chatRateMax({ TOMORROW_CHAT_RATE_MAX: '60' }), 60, '放宽档可配置');
  assert.equal(chatDailyTokenBudget({ TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '20000000' }), 20_000_000);
});

test('隔离临时目录低阈值（预算=1）：超额返回 429 可读 JSON + Retry-After（非 5xx、非 SSE）', async (t) => {
  const dir = tmp(t);
  // 仅写隔离临时目录里的 usage.json；不碰仓库 data/ 或 C:\todaycap。
  writeUsage(dir, { 'ops-budget-user': { events: [{ kind: 'chat', inputTokens: 2, outputTokens: 1, at: NOW }] } });
  const env = {
    STORE_DATA_DIR: dir,
    TOMORROW_USAGE_PATH: path.join(dir, 'usage.json'),
    TOMORROW_CHAT_RATE_MAX: '0',
    TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '1',
  };
  const blocked = chatAdmissionGate({ actor: 'ops-budget-user', env, now: NOW });
  assert.ok(blocked, '超过预算必须被拦');
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers['Retry-After']) > 0);
  assert.equal(blocked.body.object, 'error');
  assert.equal(blocked.body.code, 'chat.daily_token_budget_exceeded');
  assert.equal(blocked.body.dimension, 'chat_tokens');
  assert.equal(blocked.body.limit, 1);
  assert.equal(blocked.body.used, 3);
  assert.match(blocked.body.message, /预算/);
  assert.ok(blocked.body.retryAfterSeconds > 0);

  // 与 /api/chat 路由同一返回方式：Response.json(gate.body, { status: gate.status, headers })，body 可被 JSON.parse。
  const response = Response.json(blocked.body, { status: blocked.status, headers: blocked.headers });
  assert.equal(response.status, 429);
  assert.match(response.headers.get('content-type') || '', /application\/json/i);
  assert.equal(response.headers.get('retry-after'), blocked.headers['Retry-After']);
  const parsed = await response.json();
  assert.equal(parsed.code, 'chat.daily_token_budget_exceeded');
  assert.equal(typeof parsed.message, 'string');
  assert.ok(parsed.message.length > 0);
  assert.ok(blocked.status < 500, '超额不得落到 5xx');

  // 预算调高 1 个 token → 未被拦（说明是阈值生效而不是恒拒绝）；预算 0 → 关闭。
  assert.equal(chatAdmissionGate({ actor: 'ops-budget-user', env: { ...env, TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '4' }, now: NOW }), null);
  assert.equal(chatAdmissionGate({ actor: 'ops-budget-user', env: { ...env, TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '0' }, now: NOW }), null);
});

test('频控超额同样是 429 可读 JSON（chat.rate_limited + Retry-After），默认档下第 21 轮才拦', async (t) => {
  const dir = tmp(t);
  // 预算关闭，只看频控；显式用内测默认档 20 验证第 21 轮才拒绝（不依赖任何 e2e/p5 的 env 覆盖）。
  const env = { STORE_DATA_DIR: dir, TOMORROW_CHAT_RATE_MAX: '', TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '0' };
  resetChatGate();
  try {
    const actor = 'ops-rate-user-' + process.pid;
    for (let i = 0; i < 20; i += 1) {
      assert.equal(chatAdmissionGate({ actor, env, now: NOW }), null, '前 20 轮放行 #' + (i + 1));
    }
    const blocked = chatAdmissionGate({ actor, env, now: NOW });
    assert.ok(blocked, '第 21 轮应被频控拦');
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.code, 'chat.rate_limited');
    assert.match(blocked.body.message, /频繁/);
    assert.ok(Number(blocked.headers['Retry-After']) >= 1);
    const response = Response.json(blocked.body, { status: blocked.status, headers: blocked.headers });
    assert.equal(response.status, 429);
    assert.match(response.headers.get('content-type') || '', /application\/json/i);
    const parsed = await response.json();
    assert.equal(parsed.code, 'chat.rate_limited');
    assert.equal(chatAdmissionGate({ actor: actor + '-other', env, now: NOW }), null, '不同 actor 互不影响');
    assert.equal(blocked.status < 500, true);
  } finally {
    resetChatGate();
  }
});
