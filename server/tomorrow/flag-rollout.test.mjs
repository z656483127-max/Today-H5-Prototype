// G4 治理层 · 按账号灰度（全关 / 白名单账号 / 全开）读法统一封装。
//
// 验收（任务卡 G4 ③④）：
//   · 三态都能单独生效，且「不配灰度 = 沿用原 env 语义」（默认关、关 = 行为逐字不变）；
//   · 白名单账号能单独打开 TOMORROW_MEMORY_TOPICS，其他人不受影响——既测封装本身，
//     也测真实读点 chat/admission.maintainMemory（不是只测 helper）；
//   · 配置坏（非 JSON / 未知 mode / 拼错开关名）只忽略该条并报出，不改线上行为；
//   · 已接线的 4 个开关在业务代码里不再直接读 env；未接线的 2 个（chat/context.js 属 cc 本轮写域）
//     显式列在允许清单里，等 cc 下轮切换（清单外一出现即红）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FLAG_ROLLOUT_ENV, GRAY_MODES, GOVERNED_FLAGS,
  describeRolloutConfig, flagEnabled, flagState, parseRolloutConfig, resetRolloutCache,
} from './contracts/flagRollout.js';
import { maintainMemory } from './chat/admission.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SIX = Object.freeze([
  'TOMORROW_PLAN_V1', 'TOMORROW_CALC_TOOLS', 'TOMORROW_MEMORY_CHANGES',
  'TOMORROW_MEMORY_TASK_LINK', 'TOMORROW_MEMORY_TOPICS', 'TOMORROW_AGENT_TASKS',
]);
const rollout = (value) => ({ [FLAG_ROLLOUT_ENV]: JSON.stringify(value) });

test('三态与已接入清单：off/whitelist/on 三态，6 个本周新开关全部接入统一读取', () => {
  assert.deepEqual([...GRAY_MODES], ['off', 'whitelist', 'on']);
  assert.deepEqual([...GOVERNED_FLAGS].sort(), [...SIX].sort());
  for (const name of SIX) assert.equal(typeof flagEnabled(name, { env: {} }), 'boolean', name);
});

test('不配灰度 = 原来怎么读还怎么读（6 个开关都是 === "1"）', () => {
  for (const name of SIX) {
    assert.equal(flagEnabled(name, { env: {} }), false, name + ' 未设=关');
    assert.equal(flagEnabled(name, { env: { [name]: '0' } }), false, name + ' 0=关');
    assert.equal(flagEnabled(name, { env: { [name]: 'true' } }), false, name + ' 非 1=关');
    assert.equal(flagEnabled(name, { env: { [name]: '1' } }), true, name + ' 1=开');
    const state = flagState(name, { env: { [name]: '1' } });
    assert.equal(state.source, 'env');
    assert.equal(state.base, true);
  }
});

test('全关（mode=off）：env 写 1 也不开', () => {
  for (const name of SIX) {
    const env = { [name]: '1', ...rollout({ [name]: 'off' }) };
    assert.equal(flagEnabled(name, { env, actor: 'anyone' }), false, name);
  }
});

test('全开（mode=on）：不看 env，对所有人开（含未设 actor）', () => {
  for (const name of SIX) {
    const env = { ...rollout({ [name]: { mode: 'on' } }) };
    assert.equal(flagEnabled(name, { env }), true, name);
    assert.equal(flagEnabled(name, { env: { ...env, [name]: '0' } }), true, name + ' 盖过 env=0');
  }
});

test('白名单（mode=whitelist）：只有名单里的账号开，其他人/无身份不受影响', () => {
  const env = rollout({ TOMORROW_MEMORY_TOPICS: { mode: 'whitelist', accounts: ['owner-a', 'owner-b'] } });
  assert.equal(flagEnabled('TOMORROW_MEMORY_TOPICS', { env, actor: 'owner-a' }), true);
  assert.equal(flagEnabled('TOMORROW_MEMORY_TOPICS', { env, actor: 'owner-b' }), true);
  assert.equal(flagEnabled('TOMORROW_MEMORY_TOPICS', { env, actor: 'owner-c' }), false, '名单外必须不受影响');
  assert.equal(flagEnabled('TOMORROW_MEMORY_TOPICS', { env }), false, '没有身份信息不开');
  assert.equal(flagEnabled('TOMORROW_MEMORY_TOPICS', { env, actor: '' }), false);
  const state = flagState('TOMORROW_MEMORY_TOPICS', { env, actor: 'owner-c' });
  assert.equal(state.mode, 'whitelist');
  assert.equal(state.enabled, false);
  assert.equal(state.source, 'rollout');
});

test('白名单写法容错：数组 / 逗号分隔字符串 / 去空白与空项；空白名单 = 谁都不开', () => {
  for (const accounts of [['a', ' b '], 'a, b', ['a', '', null, 'b']]) {
    const env = rollout({ TOMORROW_MEMORY_TOPICS: { mode: 'whitelist', accounts } });
    assert.equal(flagEnabled('TOMORROW_MEMORY_TOPICS', { env, actor: 'a' }), true, JSON.stringify(accounts));
    assert.equal(flagEnabled('TOMORROW_MEMORY_TOPICS', { env, actor: 'b' }), true, JSON.stringify(accounts));
  }
  const empty = rollout({ TOMORROW_MEMORY_TOPICS: { mode: 'whitelist', accounts: [] } });
  assert.equal(flagEnabled('TOMORROW_MEMORY_TOPICS', { env: empty, actor: 'a' }), false);
});

test('字符串简写可用：{"FLAG":"on"} 与 {"FLAG":{"mode":"on"}} 等价', () => {
  const short = rollout({ TOMORROW_AGENT_TASKS: 'on' });
  assert.equal(flagEnabled('TOMORROW_AGENT_TASKS', { env: short }), true);
  assert.deepEqual(parseRolloutConfig(JSON.stringify({ TOMORROW_AGENT_TASKS: 'off' })).flags.get('TOMORROW_AGENT_TASKS').mode, 'off');
});

test('配置坏只忽略该条、不改变原行为，并可在 invalid 里看到', () => {
  resetRolloutCache();
  assert.deepEqual(parseRolloutConfig('{not json').invalid, [{ flag: null, reason: 'bad_json' }]);
  assert.deepEqual(parseRolloutConfig('[1,2]').invalid, [{ flag: null, reason: 'bad_shape' }]);
  const mixed = JSON.stringify({
    TOMORROW_MEMORY_TOPICS: { mode: 'nope', accounts: ['a'] },
    TOMORROW_MEMORY_TASK_LINK: { mode: 'whitelist', accounts: ['a'] },
    NOT_A_FLAG: { mode: 'on' },
  });
  const env = { [FLAG_ROLLOUT_ENV]: mixed, TOMORROW_MEMORY_TOPICS: '1' };
  // 坏 mode：忽略 → 回落到 env=1；拼错开关名：报告但不影响任何开关
  assert.equal(flagEnabled('TOMORROW_MEMORY_TOPICS', { env, actor: 'x' }), true);
  assert.equal(flagEnabled('TOMORROW_MEMORY_TASK_LINK', { env, actor: 'a' }), true);
  const desc = describeRolloutConfig(env);
  assert.equal(desc.configured, true);
  assert.deepEqual(desc.invalid.map((i) => i.flag + ':' + i.reason).sort(),
    ['NOT_A_FLAG:unknown_flag', 'TOMORROW_MEMORY_TOPICS:bad_mode']);
  assert.deepEqual(desc.flags, [{ flag: 'TOMORROW_MEMORY_TASK_LINK', mode: 'whitelist', accounts: ['a'] }]);
});

test('未接入统一读取的开关名直接报错（防拼错后静默永远关）', () => {
  assert.throws(() => flagEnabled('TOMORROW_NOT_REGISTERED'), /没有接入统一读取/);
  assert.throws(() => flagState('NOT_A_FLAG', {}), /没有接入统一读取/);
});

test('env 不被修改；清缓存后同一份配置重新解析', () => {
  const raw = JSON.stringify({ TOMORROW_MEMORY_TOPICS: { mode: 'on' } });
  const env = { [FLAG_ROLLOUT_ENV]: raw, TOMORROW_MEMORY_TOPICS: '0' };
  const before = JSON.stringify(env);
  assert.equal(flagEnabled('TOMORROW_MEMORY_TOPICS', { env }), true);
  assert.equal(JSON.stringify(env), before);
  resetRolloutCache();
  assert.equal(flagEnabled('TOMORROW_MEMORY_TOPICS', { env }), true);
});

// ---- 真实读点：白名单账号单独开 TOMORROW_MEMORY_TOPICS，其他人连模型都不多调一次 ----
function memoryStub() {
  const state = {
    facts: [{
      factId: 'f1', text: '我喜欢咖啡', type: 'fact', scope: 'global', certainty: 'stated',
      sensitivity: 'normal', sensitivityText: '我喜欢咖啡',
    }],
  };
  return {
    list: () => ({ ok: true, items: [] }),
    slotSupersedesToReview: () => [],
    profileSnapshot: () => ({ ok: true, state }),
  };
}

async function maintain(actor, env) {
  const calls = [];
  const transport = async (args) => { calls.push(args); return { mocked: true }; };
  const out = await maintainMemory({
    actor,
    text: '今天天气不错',
    at: Date.parse('2026-12-10T00:00:00Z'),
    env,
    transport,
    store: memoryStub(),
    messages: { userEpisodes: () => [] },
  });
  return { out, calls: calls.length };
}

test('真实读点验收：白名单账号单独开【主题归类】，其他人一次模型调用都不多', async () => {
  const env = {
    ...rollout({ TOMORROW_MEMORY_TOPICS: { mode: 'whitelist', accounts: ['owner-a'] } }),
    TOMORROW_MEMORY_TOPICS: '0',
  };
  const a = await maintain('owner-a', env);
  const b = await maintain('owner-b', env);
  assert.equal(a.calls, 1, '名单里的账号：带未归类条目 → 调一次维护模型');
  assert.equal(a.out.calls, 1);
  assert.equal(b.calls, 0, '名单外的账号：没有主题归类可做 → 不调模型');
  assert.equal(b.out.calls, 0);

  const on = await maintain('owner-b', { ...env, [FLAG_ROLLOUT_ENV]: JSON.stringify({ TOMORROW_MEMORY_TOPICS: 'on' }) });
  assert.equal(on.calls, 1, 'mode=on 对名单外也生效（对照组，证明差异来自灰度而不是别的门）');

  const off = await maintain('owner-a', {
    ...env,
    TOMORROW_MEMORY_TOPICS: '1',
    [FLAG_ROLLOUT_ENV]: JSON.stringify({ TOMORROW_MEMORY_TOPICS: 'off' }),
  });
  assert.equal(off.calls, 0, 'mode=off 盖过 env=1');
});

// ---- 源码接线门：不让读法再散回业务代码 ----
const WIRED = ['TOMORROW_PLAN_V1', 'TOMORROW_MEMORY_TOPICS', 'TOMORROW_MEMORY_TASK_LINK', 'TOMORROW_AGENT_TASKS'];
// 这两个开关的读点在 chat/context.js（cc 本轮写域，禁改）：登记为待切换，清单外一出现即红。
const LEGACY_READERS = {
  TOMORROW_CALC_TOOLS: ['server/tomorrow/chat/context.js'],
  TOMORROW_MEMORY_CHANGES: ['server/tomorrow/chat/context.js'],
};

function sourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['node_modules', '.next', 'archtest'].includes(entry.name) && !entry.name.startsWith('.')) sourceFiles(rel, out);
    } else if (/\.(js|mjs|cjs|jsx)$/.test(entry.name) && !/\.test\.(js|mjs|cjs)$/.test(entry.name)) out.push(rel);
  }
  return out;
}

function directEnvReads(flag) {
  const re = new RegExp('(?:process\\.)?env\\.' + flag + '\\b');
  const hits = [];
  for (const file of sourceFiles('server').concat(sourceFiles('lib'), sourceFiles('app'))) {
    if (file === 'server/tomorrow/contracts/flagRollout.js') continue; // 统一读取口自己
    const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').split(/\r?\n/);
    lines.forEach((line, index) => {
      if (/^\s*(?:\/\/|\*|\/\*)/.test(line)) return; // 注释不算读点
      if (re.test(line)) hits.push(file + ':' + (index + 1));
    });
  }
  return hits.sort();
}

test('接线门：已接入的 4 个开关业务代码里不再直接读 env', () => {
  for (const flag of WIRED) assert.deepEqual(directEnvReads(flag), [], flag + ' 仍在业务代码直读 env');
});

test('接线门：未接线的 2 个开关只出现在 chat/context.js（cc 下轮切换）', (t) => {
  for (const [flag, allowed] of Object.entries(LEGACY_READERS)) {
    const hits = directEnvReads(flag);
    const outside = hits.filter((hit) => !allowed.includes(hit.split(':')[0]));
    assert.deepEqual(outside, [], flag + ' 出现了允许清单外的直读点');
    if (hits.length === 0) t.diagnostic(flag + ' 的允许清单已可删除（读点已切走）');
  }
});
