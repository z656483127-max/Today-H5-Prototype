// ds-batch1-ledger.test.mjs —— 批次1 反例：延迟记账状态机 + 计费 8 锁定原因（DSH 反例交付）
// 基线：c2de26e（全量 1324 绿）。用途：TDD 红灯——现在应失败（缺功能）；Codex 按本文件契约接线后同一命令应转绿。
// 口径（对齐 Today 原版枚举与 xagent 参考实现 billing / usage_records）：
//   延迟记账 = 派发前先预占 dispatching → 核实后按实际用量 confirmed（计入 used）
//     / 确认未发出 not_sent（只释放 reserved，不进 used）
//     / 超时仍无法确认 → unknown（保留预占待核对，不自动释放、不得再次派发）。
//   usageSummary 需同时给出额度视图 used/reserved（基线只有 JSON 用量成本聚合，看不到未结算预占；
//     used/reserved 接受顶层或 billing/quota 容器，二者皆视为同一契约）。
//   锁定原因 = Today 原版 serviceState / 场景枚举中的锁定态：4 基础 + 4 补充，取值必须来自原版枚举；
//     normal / usage_warning 不是锁定原因，不得收进枚举。枚举导出且每个值可判定（isLockReason 或 resolveLockReason）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as ledger from './usageLedger.js';
import * as billing from './billingLedger.js';

const ACTOR = 'ds-batch1-ledger-actor';
// 上海 2026-12-01 10:00（同一计费自然日），与基线 billing.test.mjs 的固定时间口径一致
const DAY = Date.parse('2026-12-01T02:00:00.000Z');

// Today 原版枚举取证（target/today-app-extracted/dist/app/app/index.js）：
//   serviceState 全量：normal / usage_warning / usage_locked / trial_expired_locked /
//     payment_locked / abuse_locked / version_blocked / admin_locked
//   scenario / notice：trial_usage_locked / authorized_trial_usage_locked / pro_usage_locked /
//     ultra_usage_locked / account_paused
// 本项目锁定矩阵（target/REVIEW-复审补充.md C.2）：4 基础态 + 6 项补充态。
const BASE_LOCK_REASONS = Object.freeze(['payment_locked', 'trial_expired_locked', 'abuse_locked', 'admin_locked']);
const SUPPLEMENT_LOCK_REASONS = Object.freeze([
  'usage_locked', 'version_blocked', 'account_paused',
  'trial_usage_locked', 'authorized_trial_usage_locked', 'pro_usage_locked', 'ultra_usage_locked',
]);
const NON_LOCK_STATES = Object.freeze(['normal', 'usage_warning']);

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-ledger-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = {
    TOMORROW_BILLING_ENABLED: '1',
    TOMORROW_BILLING_DB: path.join(dir, 'billing.sqlite'),
    TOMORROW_USAGE_PATH: path.join(dir, 'usage.json'),
    TOMORROW_BILLING_CHAT_RUNS_LIMIT: '4',
    TOMORROW_BILLING_DEEPSEEK_SEARCH_REQUESTS_LIMIT: '3',
    TOMORROW_BILLING_TAVILY_CREDITS_LIMIT: '5',
  };
  return {
    env,
    begin: (requestId, dimension = 'chat_runs', units = 1, now = DAY) =>
      ledger.beginUsageDispatch({ actor: ACTOR, requestId, dimension, units, env, now }),
    settle: (requestId, state, actualUnits, now = DAY) =>
      ledger.settleUsageDispatch({
        actor: ACTOR, requestId, state,
        ...(actualUnits === undefined ? {} : { actualUnits }), env, now,
      }),
    remaining: (now = DAY) => ledger.billingRemaining({ actor: ACTOR, env, now }),
    summary: (now = DAY) => ledger.usageSummary({ actor: ACTOR, env, now }),
  };
}

function must(result, label = '') {
  assert.equal(result && result.ok, true, (label ? label + '：' : '') + JSON.stringify(result));
  return result;
}

// 额度视图取值：接受顶层 used/reserved，也接受 billing/quota/ledger 容器（同一契约的合理落点）
function quotaTotals(summary) {
  const holders = [summary, summary && summary.billing, summary && summary.quota, summary && summary.ledger];
  for (const holder of holders) {
    if (holder && typeof holder === 'object'
        && typeof holder.used === 'number' && typeof holder.reserved === 'number') {
      return { used: holder.used, reserved: holder.reserved };
    }
  }
  return null;
}

function dimensionOf(remainingResult, dimension) {
  must(remainingResult, 'billingRemaining');
  const { limit, used, reserved, remaining } = remainingResult.dimensions[dimension];
  assert.equal(remaining, limit - used - reserved, 'remaining 应等于 limit - used - reserved');
  return { limit, used, reserved, remaining };
}

const SWEEP_NAMES = [
  'sweepStaleUsageDispatches', 'expireStaleUsageDispatches', 'sweepUsageDispatches',
  'reconcileStaleDispatches', 'expireUsageDispatches', 'settleStaleDispatches',
];
function sweepOf() {
  for (const mod of [ledger, billing]) {
    for (const name of SWEEP_NAMES) if (typeof mod[name] === 'function') return mod[name];
  }
  return null;
}

const LOCK_ENUM_NAMES = ['LOCK_REASONS', 'ACCOUNT_LOCK_REASONS', 'BILLING_LOCK_REASONS', 'SERVICE_LOCK_REASONS', 'LOCK_STATES'];
function lockReasonsOf() {
  for (const mod of [billing, ledger]) {
    for (const name of LOCK_ENUM_NAMES) {
      const value = mod[name];
      if (Array.isArray(value)) return [...value];
      if (value && typeof value === 'object') return Object.values(value);
    }
  }
  return null;
}

const LOCK_PREDICATE_NAMES = ['isLockReason', 'isLockedReason', 'isAccountLockReason'];
function lockPredicateOf() {
  for (const mod of [billing, ledger]) {
    for (const name of LOCK_PREDICATE_NAMES) if (typeof mod[name] === 'function') return mod[name];
  }
  return null;
}

const LOCK_RESOLVER_NAMES = ['resolveLockReason', 'lockReasonOf', 'lockDecisionOf', 'resolveBillingLock'];
function lockResolverOf() {
  for (const mod of [billing, ledger]) {
    for (const name of LOCK_RESOLVER_NAMES) if (typeof mod[name] === 'function') return mod[name];
  }
  return null;
}

// 判定函数兼容两种合理签名：谓词 isLockReason(value)→boolean；或解析器 resolveLockReason({serviceState})→{locked,reason}
function decideLocked(resolve, value) {
  for (const call of [() => resolve({ serviceState: value }), () => resolve(value)]) {
    let result;
    try { result = call(); } catch (_) { continue; }
    if (typeof result === 'boolean') return result;
    if (result && typeof result === 'object' && typeof result.locked === 'boolean') return result.locked;
    if (typeof result === 'string') return result === value;
    if (result === null) return false;
  }
  return undefined;
}

test('状态机底座（已具备，防回归）：预占入 reserved、confirmed 入 used、unknown 保留、not_sent 释放', (t) => {
  const { begin, settle, remaining } = fixture(t);
  must(begin('base-chat', 'chat_runs', 2));
  assert.deepEqual(dimensionOf(remaining(), 'chat_runs'), { limit: 4, used: 0, reserved: 2, remaining: 2 });
  must(settle('base-chat', 'confirmed', 1));
  assert.deepEqual(dimensionOf(remaining(), 'chat_runs'), { limit: 4, used: 1, reserved: 0, remaining: 3 });
  must(begin('base-tavily', 'tavily_credits', 3));
  must(settle('base-tavily', 'unknown'));
  assert.deepEqual(dimensionOf(remaining(), 'tavily_credits'), { limit: 5, used: 0, reserved: 3, remaining: 2 });
  must(settle('base-tavily', 'not_sent'));
  assert.deepEqual(dimensionOf(remaining(), 'tavily_credits'), { limit: 5, used: 0, reserved: 0, remaining: 5 });
});

test('延迟记账①（待接线）：预占后 usageSummary 暴露 used/reserved，预占不计入 used', (t) => {
  const { begin, summary } = fixture(t);
  must(begin('summary-chat', 'chat_runs', 2));
  must(begin('summary-tavily', 'tavily_credits', 3));
  const summaryResult = must(summary(), 'usageSummary');
  // 旧字段不回归：预占不是真实调用，金额与条数不动
  assert.equal(summaryResult.totalCost, 0, '无真实调用时 totalCost 应保持 0');
  assert.equal(summaryResult.events, 0, '预占不应写 usage 事件');
  assert.ok(summaryResult.byKind && summaryResult.byKind.chat, 'usageSummary 旧 byKind 结构不回归');

  const totals = quotaTotals(summaryResult);
  assert.ok(totals, '❌ 待接线：usageSummary 缺 used/reserved（基线只有 totalCost/events/byKind，未结算预占只能绕 billingRemaining 才看得到）。实际 keys=' + JSON.stringify(Object.keys(summaryResult)));
  assert.equal(totals.used, 0, '预占（reserved）不得计入 used');
  assert.equal(totals.reserved, 5, '2 chat_runs + 3 tavily_credits 应全部计入 reserved（实际=' + JSON.stringify(totals) + '）');
});

test('延迟记账②（待接线）：confirmed 按核实入账 used、not_sent 只释放不写 used', (t) => {
  const { begin, settle, summary, remaining } = fixture(t);
  must(begin('settle-confirm', 'chat_runs', 2));
  must(begin('settle-not-sent', 'tavily_credits', 3));
  let totals = quotaTotals(must(summary()));
  assert.ok(totals, '❌ 待接线：usageSummary 缺 used/reserved（同①，基线未接额度视图）');
  assert.deepEqual(totals, { used: 0, reserved: 5 }, '两笔预占合计 reserved=5');

  must(settle('settle-confirm', 'confirmed', 1));
  totals = quotaTotals(must(summary()));
  assert.deepEqual(totals, { used: 1, reserved: 3 }, 'confirmed 按核实用量 1 计入 used，其余维度预占保留');

  must(settle('settle-not-sent', 'not_sent'));
  totals = quotaTotals(must(summary()));
  assert.deepEqual(totals, { used: 1, reserved: 0 }, 'not_sent 只释放 reserved，不得写入 used');

  // 与额度账本口径交叉核对（底座已有）
  assert.deepEqual(dimensionOf(remaining(), 'chat_runs'), { limit: 4, used: 1, reserved: 0, remaining: 3 });
  assert.deepEqual(dimensionOf(remaining(), 'tavily_credits'), { limit: 5, used: 0, reserved: 0, remaining: 5 });
});

test('延迟记账③（待接线）：超时未确认转待核对并保留预占，未超时在途不受影响', (t) => {
  const sweep = sweepOf();
  assert.equal(typeof sweep, 'function', '❌ 待接线：usageLedger/billingLedger 无超时扫描函数（基线只有 begin/settle/billingRemaining；进程中断遗留的 dispatching 永远无人转待核对）。期望名：sweepStaleUsageDispatches 等');

  const { env, begin, settle, remaining } = fixture(t);
  const sweepNow = DAY + 2 * 3_600_000; // 2 小时后扫描（超过任何合理超时阈值）
  must(begin('crash-left-dispatching', 'chat_runs', 2, DAY));
  must(begin('recent-in-flight', 'chat_runs', 1, sweepNow - 60_000));
  const staleArgs = {
    actor: ACTOR, env, now: sweepNow,
    timeoutMs: 600_000, staleAfterMs: 600_000, maxAgeMs: 600_000, // 默认阈值 10 分钟（xagent 口径），兼容命名
  };

  const scanned = sweep(staleArgs);
  assert.ok(scanned == null || scanned.ok !== false, '超时扫描应成功（实际=' + JSON.stringify(scanned) + '）');

  const stale = must(begin('crash-left-dispatching', 'chat_runs', 2, sweepNow), '超时请求应按幂等重复返回');
  assert.equal(stale.shouldDispatch, false, '超时请求不得再次派发');
  assert.equal(stale.duplicate, true, '超时请求应标记为幂等重复');
  assert.equal(stale.usage.state, 'unknown', '超时仍无法确认 → 应转 unknown 待核对（实际=' + (stale.usage && stale.usage.state) + '）');

  const inFlight = must(begin('recent-in-flight', 'chat_runs', 1, sweepNow));
  assert.equal(inFlight.usage.state, 'dispatching', '未超时的在途预占不得被扫描收口');

  assert.deepEqual(dimensionOf(remaining(sweepNow), 'chat_runs'),
    { limit: 4, used: 0, reserved: 3, remaining: 1 },
    '超时保留预占（2 待核对 + 1 在途），不得自动释放');

  const scannedAgain = sweep({ ...staleArgs, now: sweepNow + 1000 });
  assert.ok(scannedAgain == null || scannedAgain.ok !== false, '重复扫描应成功（实际=' + JSON.stringify(scannedAgain) + '）');
  assert.deepEqual(dimensionOf(remaining(sweepNow), 'chat_runs'),
    { limit: 4, used: 0, reserved: 3, remaining: 1 },
    '重复扫描不得释放预占或重复入账');

  must(settle('crash-left-dispatching', 'confirmed', 1, sweepNow));
  assert.deepEqual(dimensionOf(remaining(sweepNow), 'chat_runs'),
    { limit: 4, used: 1, reserved: 1, remaining: 2 },
    '待核对预占核实后可确认入账，剩余在途预占保留');
});

test('8 锁定原因枚举（待接线）：4 基础 + 4 补充，取值来自 Today 原版锁定矩阵', () => {
  const reasons = lockReasonsOf();
  assert.ok(Array.isArray(reasons), '❌ 待接线：billingLedger 未导出锁定原因枚举（基线无锁定语义，payment_locked/... 均不存在）。期望名：LOCK_REASONS');
  assert.equal(reasons.length, 8, '锁定原因应为 8 种（实际=' + JSON.stringify(reasons) + '）');
  assert.equal(new Set(reasons).size, 8, '锁定原因不得重复（实际=' + JSON.stringify(reasons) + '）');
  for (const reason of reasons) {
    assert.equal(typeof reason, 'string', '锁定原因应为字符串');
    assert.match(reason, /^[a-z][a-z0-9_]*$/u, '锁定原因应为 snake_case 标识：' + reason);
  }
  for (const base of BASE_LOCK_REASONS) {
    assert.ok(reasons.includes(base), '缺 4 基础锁定原因：' + base);
  }
  const supplements = reasons.filter((reason) => !BASE_LOCK_REASONS.includes(reason));
  assert.equal(supplements.length, 4, '除 4 基础外应恰有 4 种补充（实际=' + JSON.stringify(supplements) + '）');
  for (const supplement of supplements) {
    assert.ok(SUPPLEMENT_LOCK_REASONS.includes(supplement),
      '补充锁定原因须来自 Today 原版锁定矩阵（usage_locked/version_blocked/account_paused/各档 usage_locked），实际=' + supplement);
  }
  for (const state of NON_LOCK_STATES) {
    assert.ok(!reasons.includes(state), state + ' 不是锁定原因，不得收进枚举（Today 原版 serviceState 非锁定态）');
  }
});

test('锁定原因判定（待接线）：每个枚举值可判定为锁定，非锁定态判否', () => {
  const reasons = lockReasonsOf();
  assert.ok(Array.isArray(reasons) && reasons.length === 8,
    '❌ 待接线：锁定原因枚举缺失或不是 8 种（先满足上一条）');
  const predicate = lockPredicateOf();
  const resolver = lockResolverOf();
  assert.ok(typeof predicate === 'function' || typeof resolver === 'function',
    '❌ 待接线：billingLedger 无锁定判定函数（期望 isLockReason(value)→boolean；或 resolveLockReason({serviceState})→{locked,reason}，供额度判断层复用）');

  for (const reason of reasons) {
    const locked = typeof predicate === 'function' ? predicate(reason) : decideLocked(resolver, reason);
    assert.equal(locked, true, '锁定态应判为锁定：' + reason);
  }
  for (const state of NON_LOCK_STATES) {
    const locked = typeof predicate === 'function' ? predicate(state) : decideLocked(resolver, state);
    assert.equal(!!locked, false, '非锁定态应判为未锁定：' + state);
  }
});
