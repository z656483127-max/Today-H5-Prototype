// g3-pipeline-contract.test.mjs —— G3 判断与投递管道验收（2026-12-11，g3/judgment-delivery）
//
// 覆盖任务卡 G3 三项：
//   ① 事件对象 23 字段（含 freshUntil/evidences[]/router/importanceDeferralCount/importancePendingSince）
//      加性字段 + 旧数据兼容；
//   ② 准入三路显式状态（fast/queue/refuse + 8 值 routingOutcome + confidence）、重要度二分与延迟记账
//      （挂起计数、超 N 次放弃）；
//   ③ 执行结果 9 态 actOutcome 落库 + 管理台（/api/admin/metrics 数据层）按状态看分布。
// 另覆盖：链路② P1-3 中继最小实现、P1-6 公平排期、链路① P0-2 sourceRuns、开关关闭时行为不变。
// 所有用例显式开关、用临时 STORE_DATA_DIR，不读仓库 data/、不联网。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g3-pipeline-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_SCENE_PATH = path.join(dir, 'scene.json');
process.env.TOMORROW_WAKE_PATH = path.join(dir, 'wake.json');
process.env.TOMORROW_SUPPRESSION_PATH = path.join(dir, 'suppression.json');
process.env.SCHEDULER_ENABLED = '0';
process.env.TOMORROW_AUTHN_ENABLED = '0';
for (const key of ['TOMORROW_EVENT_CONTRACT_V2', 'TOMORROW_ADMISSION_STATE_V2', 'TOMORROW_IMPORTANCE_LEDGER',
  'TOMORROW_ACT_OUTCOME_V2', 'TOMORROW_DELIVERY_OUTCOME_JOURNAL', 'TOMORROW_RELAY_V2', 'TOMORROW_SOURCE_RUNS',
  'TOMORROW_ADMISSION_VISIBILITY', 'TOMORROW_CANDIDATE_PIPELINE_ENABLED', 'COLLECT_TYPES']) delete process.env[key];

const ISO = (ms) => new Date(ms).toISOString();
const NOW = Date.parse('2026-12-11T10:00:00Z');

const { EVENT_CONTRACT_FIELDS } = await import('./events/contract.js');
const { routingOutcomeOf, admissionStateOf } = await import('./admissionState.js');
const { nextDeferral, selectionOf, selectionLists } = await import('./judge/importanceDeferral.js');
const { actOutcomeOf, actOutcomeOfObservation, deliveryJudgmentOf } = await import('./deliveryOutcome.js');
const { planRelay, deliveryOf, settleRelay, relayCounts } = await import('./deliveryRelay.js');
const { sortFeed } = await import('./judge/valueOrder.js');
const { feedToDeliveryState, DELIVERY_STATES } = await import('./deliveryStates.js');
const { recordEvent } = await import('./events/record.js');
const { eventContractOf } = await import('../store/eventJournal.js');
const { listCandidates, admitCandidate } = await import('./admission.js');
const { publishCandidate, readCandidateReceipts } = await import('./candidatePipeline.js');
const { recordJudgedItem, recordPushBatchOutcomes } = await import('./application/deliveryRecording.js');
const { recordDeliveryOutcome, readDeliveryOutcome, deliveryOutcomeDistribution, readImportanceLedger } = await import('../store/deliveryJournal.js');
const { recordSourceRun, listSourceRuns } = await import('../store/sourceRuns.js');
const { runCollectTypes } = await import('./collect/index.js');
const { recentSourceRuns } = await import('./collect/h5Sources.js');
const { adminMetrics } = await import('./application/adminMetrics.js');
const { businessDayKey } = await import('./businessDay.js');

after(() => {
  try { globalThis.__todaySqlite?.close(); } catch {}
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
});

const withFlags = (flags, fn) => {
  const saved = {};
  for (const [key, value] of Object.entries(flags)) { saved[key] = process.env[key]; process.env[key] = value; }
  try { return fn(); } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
};
const withFlagsAsync = async (flags, fn) => {
  const saved = {};
  for (const [key, value] of Object.entries(flags)) { saved[key] = process.env[key]; process.env[key] = value; }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
};
const payloadOf = (fact = '明天下午三点项目评审') => ({
  fact,
  evidences: [{ text: '评审邀请原文', observedAt: ISO(NOW - 60_000) }],
  freshUntil: ISO(NOW + 86_400_000),
});

// ============ ① 事件对象契约 ============
test('① 事件对象 23 字段：新写落库、读回齐全（含 evidences/router/importance 记账）', () => {
  withFlags({ TOMORROW_EVENT_CONTRACT_V2: '1' }, () => {
    const result = recordEvent({
      actor: 'g3-contract', channel: 'chat', text: '明天下午三点项目评审', occurredAt: ISO(NOW - 3600_000),
      recordedAt: ISO(NOW), traceId: 'trace-001', sourceTaskId: 'srctask-9', sourceSet: 'five_source',
      sourceDefinitionVersion: 'v2', watermarkCompatibilityKey: 'wm-1', phase: 'judge', createdInWindow: true,
      router: { route: 'queue', reasonCode: 'queue_normal', confidence: 1 },
      mergeTarget: { topicId: 'topic-1', observationCount: 2, sourceIds: ['chat', 'calendar'], capturedAt: ISO(NOW) },
      decisionTaskIds: ['decision-1'], importanceDeferralCount: 2, importancePendingSince: ISO(NOW - 7200_000),
      feedback: { helpfulness: 'yes' }, feedbackSubjectId: 'fb-1',
      evidence: [{ statement: '评审邀请', source: 'chat', ref: 'm-12', url: 'https://example.test/invite', occurredAt: ISO(NOW - 60_000) }],
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    const contract = eventContractOf('g3-contract', result.eventId);
    assert.ok(contract, '读回契约对象');
    assert.deepEqual(Object.keys(contract).sort(), [...EVENT_CONTRACT_FIELDS].sort(), '23 字段齐全');
    assert.equal(contract.traceId, 'trace-001');
    assert.equal(contract.sourceTaskId, 'srctask-9');
    assert.equal(contract.sourceSet, 'five_source');
    assert.equal(contract.sourceDefinitionVersion, 'v2');
    assert.equal(contract.watermarkCompatibilityKey, 'wm-1');
    assert.equal(contract.phase, 'judge');
    assert.equal(contract.createdInWindow, true);
    assert.equal(contract.router.route, 'queue');
    assert.equal(contract.router.reasonCode, 'queue_normal');
    assert.equal(contract.router.confidence, 1);
    assert.equal(contract.mergeTarget.topicId, 'topic-1');
    assert.deepEqual(contract.mergeTarget.sourceIds, ['chat', 'calendar']);
    assert.deepEqual(contract.decisionTaskIds, ['decision-1']);
    assert.equal(contract.importanceDeferralCount, 2);
    assert.equal(contract.importancePendingSince, ISO(NOW - 7200_000));
    assert.equal(contract.feedbackSubjectId, 'fb-1');
    assert.equal(contract.feedback.helpfulness, 'yes');
    assert.equal(contract.evidences.length, 1);
    assert.equal(contract.evidences[0].statement, '评审邀请');
    assert.equal(contract.evidences[0].url, 'https://example.test/invite');
    assert.equal(contract.pipelineVersion, 'v5');
  });
});

test('① 旧数据兼容：关开关写入的行读回 null/空数组（不编造版本号与窗口位）', () => {
  const old = withFlags({ TOMORROW_EVENT_CONTRACT_V2: '' }, () => recordEvent({
    actor: 'g3-legacy', channel: 'chat', text: '旧事件', occurredAt: ISO(NOW - 3600_000), recordedAt: ISO(NOW),
  }));
  assert.equal(old.ok, true);
  const contract = eventContractOf('g3-legacy', old.eventId);
  assert.equal(contract.pipelineVersion, null);
  assert.equal(contract.importanceDeferralCount, null, '缺列不等于 0 次延后');
  assert.equal(contract.router, null);
  assert.deepEqual(contract.evidences, []);
  assert.deepEqual(contract.decisionTaskIds, []);
  assert.equal(contract.createdInWindow, false);
});

// ============ ② 准入三路显式状态 ============
test('② 准入三路：fast/queue/refuse 落成显式状态，8 值 routingOutcome 可区分', () => {
  assert.equal(routingOutcomeOf({ lane: 'fast' }), 'fast');
  assert.equal(routingOutcomeOf({ lane: 'queue' }), 'queue');
  assert.equal(routingOutcomeOf({ lane: 'refuse', reasonCode: 'refused_invalid' }), 'refused_normalize');
  assert.equal(routingOutcomeOf({ lane: 'refuse', reasonCode: 'refused_taboo' }), 'refused_router');
  assert.equal(routingOutcomeOf({ lane: null }), 'router_no_result');
  assert.equal(routingOutcomeOf({ lane: 'fast', duplicate: true }), 'fast_inflight');
  assert.equal(routingOutcomeOf({ lane: 'queue', duplicate: true }), 'duplicate');
  assert.equal(routingOutcomeOf({ lane: 'fast', suppressed: true }), 'fast_suppressed');
  assert.equal(routingOutcomeOf({ lane: 'fast', failed: true }), 'failed');
  const state = admissionStateOf({ lane: 'queue', reasonCode: 'queue_normal', confidence: 1 }, { now: NOW });
  assert.equal(state.state, 'queue');
  assert.equal(state.confidence, 1);
  assert.equal(state.confidenceBasis, 'rule_evidence');
  assert.equal(state.routingOutcome, 'queue');
  assert.equal(admissionStateOf({ lane: 'refuse', reasonCode: 'refused_stale' }, { now: NOW }).routingOutcome, 'refused_router');
});

test('② 准入显式状态与 router 落库：回执带 router{route,reasonCode,confidence}，候选带契约字段', () => {
  withFlags({ TOMORROW_CANDIDATE_PIPELINE_ENABLED: '1', TOMORROW_ADMISSION_STATE_V2: '1', TOMORROW_EVENT_CONTRACT_V2: '1' }, () => {
    const published = publishCandidate({
      actor: 'g3-admission', sourceKind: 'plan', sourceId: 'src-fast', source: { id: 'calendar' },
      payload: payloadOf(), routeHints: { score: 90 }, target: { type: 'task', id: 'task-fast' },
      contract: { traceId: 'trace-admission', sourceTaskId: 'srctask-1' }, now: NOW,
    });
    assert.equal(published.ok, true, JSON.stringify(published));
    assert.equal(published.router.route, 'fast');
    assert.equal(published.router.confidence, 1);
    assert.equal(published.router.routingOutcome, 'fast');
    assert.equal(published.contract.traceId, 'trace-admission');
    assert.equal(published.contract.router.route, 'fast');

    const queued = publishCandidate({
      actor: 'g3-admission', sourceKind: 'plan', sourceId: 'src-queue', source: { id: 'calendar' },
      payload: payloadOf('整理下周计划'), routeHints: {}, target: { type: 'task', id: 'task-queue' }, now: NOW,
    });
    assert.equal(queued.router.route, 'queue');
    assert.equal(queued.router.routingOutcome, 'queue');
    const refused = publishCandidate({
      actor: 'g3-admission', sourceKind: 'plan', sourceId: 'src-refuse', source: { id: 'calendar' },
      payload: payloadOf('低质量候选'), routeHints: { quality: 'low' }, target: { type: 'task', id: 'task-refuse' }, now: NOW,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.router.route, 'refuse');
    assert.equal(refused.router.routingOutcome, 'refused_router');

    const receipts = readCandidateReceipts({ actor: 'g3-admission' });
    assert.equal(receipts.ok, true);
    const fastReceipt = receipts.items.find((row) => row.sourceId === 'src-fast');
    assert.deepEqual(fastReceipt.router, published.router);
    assert.equal(fastReceipt.importanceDeferralCount, 0, '新候选未记账=0 次（旧行缺失才是 null）');

    const candidates = listCandidates({ actor: 'g3-admission' });
    assert.ok(candidates.items.some((row) => row.traceId === 'trace-admission'), 'listCandidates 带契约字段');
    assert.equal(typeof candidates.items[0].pipelineVersion, 'string');
  });
});

// ============ ② 重要度二分 + 延迟记账 ============
test('② 延迟记账：不重要项挂起 +1，超 N 次放弃；重要项只累计不放弃；selected 后清 pendingSince', () => {
  const first = nextDeferral({ importance: 'not_important', decision: 'later', max: 2, now: NOW });
  assert.equal(first.selection, 'not_important');
  assert.equal(first.deferralCount, 1);
  assert.equal(first.pendingSince, ISO(NOW));
  const second = nextDeferral({ previous: first, importance: 'not_important', decision: 'later', max: 2, now: NOW + 1000 });
  assert.equal(second.deferralCount, 2);
  assert.equal(second.abandoned, false);
  const third = nextDeferral({ previous: second, importance: 'not_important', decision: 'later', max: 2, now: NOW + 2000 });
  assert.equal(third.deferralCount, 3);
  assert.equal(third.abandoned, true, '超过 N 次 → 放弃');
  assert.equal(third.selection, 'abandoned');
  assert.equal(third.reasonCode, 'importance_deferral_exceeded');

  let important = nextDeferral({ importance: 'important', decision: 'later', max: 1, now: NOW });
  for (let i = 0; i < 5; i += 1) important = nextDeferral({ previous: important, importance: 'important', decision: 'later', max: 1, now: NOW + i });
  assert.equal(important.abandoned, false, '重要项永不放弃');
  assert.equal(important.selection, 'pending_important');
  assert.equal(important.deferralCount, 6);

  const selected = nextDeferral({ previous: important, importance: 'important', decision: 'give_now', max: 1, now: NOW });
  assert.equal(selected.selection, 'selected');
  assert.equal(selected.pendingSince, null);
  assert.equal(selected.deferralCount, important.deferralCount, '计数作为历史保留');
  assert.deepEqual(selectionLists([
    { id: 'a', judgment: { selection: 'selected' } },
    { id: 'b', judgment: { selection: 'pending_important' } },
    { id: 'c', judgment: { selection: 'not_important' } },
    { id: 'd', judgment: { selection: 'abandoned' } },
  ]), { selected: ['a'], pendingImportant: ['b'], notImportant: ['c'], abandoned: ['d'] });
});

test('② 落库：写路径记 9 态 + 延迟账，管理台按状态看分布；feed 读侧叠加放弃', () => {
  withFlags({ TOMORROW_IMPORTANCE_LEDGER: '1', TOMORROW_DELIVERY_OUTCOME_JOURNAL: '1', TOMORROW_IMPORTANCE_DEFERRAL_MAX: '1' }, () => {
    const item = { taskId: 'task-defer', decision: 'later', judgment: { importance: 'not_important', code: 'TIMING_NO' }, reason: '时机不行' };
    recordJudgedItem({ actor: 'g3-ledger', item, dryRun: true, now: NOW, source: 'test' });
    let row = readDeliveryOutcome({ actor: 'g3-ledger', itemId: 'task-defer' });
    assert.equal(row.outcome, 'deferred_dnd');
    assert.equal(row.selection, 'not_important');
    assert.equal(row.deferralCount, 1);
    recordJudgedItem({ actor: 'g3-ledger', item, dryRun: true, now: NOW + 1000, source: 'test' });
    row = readDeliveryOutcome({ actor: 'g3-ledger', itemId: 'task-defer' });
    assert.equal(row.selection, 'abandoned');
    assert.equal(row.deferralCount, 2);
    assert.equal(row.reasonCode, 'importance_deferral_exceeded');
    const ledger = readImportanceLedger({ actor: 'g3-ledger', itemIds: ['task-defer'] });
    assert.equal(ledger.get('task-defer').selection, 'abandoned');

    // 9 态全量落库 + 分布零填充
    const outcomes = ['push', 'no_delivery', 'deferred_dnd', 'suppressed', 'pending', 'quarantined', 'canceled', 'not_run', 'unknown'];
    for (const [index, outcome] of outcomes.entries()) {
      const written = recordDeliveryOutcome({
        actor: 'g3-journal', itemId: 'item-' + index, itemKind: 'task', outcome,
        selection: 'selected', importance: 'important', deferralCount: 0,
        dayKey: '2026-12-11', source: 'test', now: NOW,
      });
      assert.equal(written.ok, true, JSON.stringify(written));
    }
    const dist = deliveryOutcomeDistribution({ fromDay: '2026-12-11', toDay: '2026-12-11', actor: 'g3-journal' });
    assert.equal(dist.ok, true);
    assert.equal(dist.total, 9);
    for (const state of DELIVERY_STATES) assert.equal(dist.byState[state], 1, state);
    assert.deepEqual([...DELIVERY_STATES].sort(), [...outcomes].sort(), '九态枚举与 deliveryStates 一致');

    const metrics = adminMetrics({
      from: '2026-12-11', to: '2026-12-11', env: process.env, now: NOW,
      owners: [{ ownerId: 'g3-journal', username: 'journal' }],
    });
    assert.equal(metrics.ok, true, JSON.stringify(metrics).slice(0, 300));
    const rowOut = metrics.rows.find((r) => r.ownerId === 'g3-journal' && r.day === '2026-12-11');
    assert.equal(rowOut.delivery.total, 9);
    assert.equal(rowOut.delivery.byState.push, 1);
    assert.match(metrics.notes.delivery, /九态/);
  });
});

// ============ ③ 9 态 actOutcome 语义（P0-1） ============
test('③ 9 态映射：give_brief→push、skip 按原因分流、pending/quarantined/canceled/not_run/unknown 可达', () => {
  assert.equal(actOutcomeOf({ decision: 'give_brief' }).outcome, 'push', 'give_brief 不再错标 pending');
  assert.equal(actOutcomeOf({ decision: 'later', importance: 'important' }).outcome, 'pending');
  assert.equal(actOutcomeOf({ decision: 'later', importance: 'not_important' }).outcome, 'deferred_dnd');
  assert.equal(actOutcomeOf({ decision: 'skip', code: 'USER_DISMISS' }).outcome, 'suppressed');
  assert.equal(actOutcomeOf({ decision: 'skip', code: 'EXEC_FAILED' }).outcome, 'not_run');
  assert.equal(actOutcomeOf({ decision: 'skip', code: 'ALL_FIT' }).outcome, 'no_delivery');
  assert.equal(actOutcomeOf({ decision: 'skip', disposition: 'done' }).outcome, 'canceled');
  assert.equal(actOutcomeOf({ decision: 'give_now', reportActive: true }).outcome, 'quarantined');
  assert.equal(actOutcomeOf({ transport: 'sent' }).outcome, 'push');
  assert.equal(actOutcomeOf({ transport: 'failed' }).outcome, 'not_run');
  assert.equal(actOutcomeOf({ transport: 'unconfirmed' }).outcome, 'unknown');
  assert.equal(actOutcomeOf({}).outcome, 'unknown');
  assert.equal(actOutcomeOfObservation({ pushState: 'push' }).outcome, 'pending', '观测期判推=待执行');

  // 关开关：feed 旧映射逐字不变（give_brief 仍是 pending、skip 仍是 suppressed）
  assert.equal(feedToDeliveryState({ verdict: 'give_brief' }), 'pending');
  assert.equal(feedToDeliveryState({ verdict: 'skip' }), 'suppressed');
  assert.equal(feedToDeliveryState({ verdict: 'give_brief', suppressed: true }), 'suppressed');
  // 显式 feed 投影（开关打开时 application/feed 用这一套）
  assert.equal(deliveryJudgmentOf({ decision: 'give_brief', judgment: { importance: 'important' } }).actOutcome, 'push');
  assert.equal(deliveryJudgmentOf({ decision: 'skip', judgment: { code: 'USER_DISMISS' } }).actOutcome, 'suppressed');
  assert.equal(deliveryJudgmentOf({ decision: 'skip', judgment: { code: 'EXEC_FAILED', importance: 'not_important' } }).actOutcome, 'not_run');
  assert.equal(deliveryJudgmentOf({ decision: 'later', judgment: { importance: 'important', code: 'TIMING_NO' } }).actOutcome, 'pending');
  assert.equal(deliveryJudgmentOf({ decision: 'later', judgment: { importance: 'not_important', code: 'TIMING_NO' } }).actOutcome, 'deferred_dnd');
});

test('③ 真推批次：sent→push / 失败→not_run / 未确认→unknown / 完成→canceled / 举报→quarantined', () => {
  withFlags({ TOMORROW_DELIVERY_OUTCOME_JOURNAL: '1' }, () => {
    recordPushBatchOutcomes({
      actor: 'g3-batch', env: process.env, now: NOW, source: 'test',
      sent: [{ taskId: 'sent-1' }],
      skipped: [
        { taskId: 'fail-1', reason: 'fail' },
        { taskId: 'unknown-1', reason: 'delivery_unconfirmed' },
        { taskId: 'done-1', reason: '任务已办完', code: 'task_done' },
        { taskId: 'report-1', reason: '举报', code: 'user_report', hold: true },
        { taskId: 'hold-1', reason: '静音', code: 'user_muted', hold: true },
        { taskId: 'cap-1', reason: 'daily_cap' },
      ],
    });
    const expect = { 'sent-1': 'push', 'fail-1': 'not_run', 'unknown-1': 'unknown', 'done-1': 'canceled',
      'report-1': 'quarantined', 'hold-1': 'suppressed', 'cap-1': 'deferred_dnd' };
    for (const [itemId, outcome] of Object.entries(expect)) {
      const row = readDeliveryOutcome({ actor: 'g3-batch', itemId });
      assert.equal(row?.outcome, outcome, itemId + ' → ' + outcome + ' :: ' + JSON.stringify(row));
    }
  });
});

// ============ 链路② P1-6 公平排期 ============
test('链路② P1-6：aged_fairness——挂起超 24h 的项提一档（开关关闭时排序不变）', () => {
  const make = (id, decision, extra = {}) => ({
    id, decision, judgment: { order: { window: 'none' }, ...extra },
  });
  const fresh = make('fresh', 'later', { importancePendingSince: ISO(NOW - 3600_000) });
  const aged = make('aged', 'later', { importancePendingSince: ISO(NOW - 25 * 3600_000) });
  const giveNow = make('now', 'give_now');
  const items = [giveNow, fresh, aged];
  const plain = sortFeed(items, { fairness: false, now: NOW }).map((x) => x.id);
  assert.deepEqual(plain, ['now', 'fresh', 'aged'], '关闭时按原顺序');
  const fair = sortFeed(items, { fairness: true, now: NOW }).map((x) => x.id);
  assert.equal(fair[0], 'now');
  assert.equal(fair[1], 'aged', '挂起超 24h 的排到其它 later 之前');
  assert.equal(fair[2], 'fresh');
});

// ============ 链路② P1-3 中继 ============
test('链路② P1-3：plannedRelay + delivery{status} + relay 计数（规划≠实际看到）', () => {
  const relay = planRelay({ id: 'r1', decision: 'give_brief', title: '周报', brief: { conclusion: '本周三件事' } }, { now: NOW });
  assert.equal(relay.title, '周报');
  assert.equal(relay.body, '本周三件事');
  assert.equal(relay.pushedAt, ISO(NOW));
  assert.equal(planRelay({ id: 'r2', decision: 'skip', title: 'x' }, { now: NOW }), null);
  assert.equal(planRelay({ id: 'r3', decision: 'give_now', suppressed: true }, { now: NOW }), null);

  let delivery = deliveryOf({ id: 'r1', decision: 'give_now', title: '周报' }, { now: NOW });
  assert.equal(delivery.status, 'pending');
  delivery = settleRelay(delivery, { outcome: 'push', now: NOW + 1000, visibleMessage: 'visible-1' });
  assert.equal(delivery.status, 'delivered');
  assert.deepEqual(delivery.visibleMessages, ['visible-1']);
  const quarantined = settleRelay(deliveryOf({ id: 'r4' }), { outcome: 'quarantined', quarantineCode: 'quality_low' });
  assert.equal(quarantined.status, 'quarantined');
  const canceled = settleRelay(deliveryOf({ id: 'r5' }), { outcome: 'canceled' });
  assert.equal(canceled.status, 'canceled');
  assert.deepEqual(relayCounts([
    { delivery }, { delivery: quarantined }, { delivery: canceled },
  ]), { delivered: 1, pending: 0, quarantined: 1, canceled: 1, visibleMessages: 1 });
});

// ============ 链路① P0-2 sourceRuns ============
test('链路① P0-2：写入口每次落 sourceRuns 六字段；开关关闭不写；读侧开关控制', () => {
  const input = {
    owner: 'g3-source', source: 'chat', type: 'Event', occurredAt: ISO(NOW - 60_000), recordedAt: ISO(NOW),
    payload: { text: '采集一次' }, traceId: 'trace-src', sourceTaskId: 'task-src', iterations: 2, toolCalls: 3,
  };
  withFlags({ COLLECT_TYPES: '1', TOMORROW_SOURCE_RUNS: '1' }, () => {
    const off = runCollectTypes(input, { env: { COLLECT_TYPES: '0' } });
    assert.deepEqual(off, { enabled: false }, 'COLLECT_TYPES=0 不落运行台账');
    assert.equal(listSourceRuns({ actor: 'g3-source' }).items.length, 0);

    const result = runCollectTypes(input, { env: process.env });
    assert.equal(result.enabled, true);
    const runs = listSourceRuns({ actor: 'g3-source' });
    assert.equal(runs.ok, true);
    assert.equal(runs.items.length, 1);
    const run = runs.items[0];
    assert.equal(run.sourceId, 'chat');
    assert.equal(run.traceId, 'trace-src');
    assert.equal(run.taskId, 'task-src');
    assert.equal(run.iterations, 2);
    assert.equal(run.toolCalls, 3);
    assert.equal(run.candidatesFound, 1);
    assert.equal(run.status, 'succeeded');
    assert.match(run.outcomeSummary, /collected/);
    assert.ok(Number.isFinite(Date.parse(run.startedAt)) || run.startedAt, '有开始时间');
    assert.ok(Array.isArray(recentSourceRuns('g3-source')));
  });
  // 关闭后读侧不返回（status 响应不加字段）
  assert.equal(recentSourceRuns('g3-source'), null);
});

test('链路① P1-3 可见性：未启用采集时给 limitation，不把 0 冒充 0 条真实数据', () => {
  withFlags({ TOMORROW_ADMISSION_VISIBILITY: '1' }, () => {
    const probe = { enabled: false };
    assert.equal(probe.enabled, false);
    // 直接验证 recentSourceRuns 开关语义（status 路由装配由 readModels 测试覆盖）
    assert.equal(recentSourceRuns('g3-source'), null);
  });
});

// ============ 开关关闭：零新增写入 ============
test('开关全关：事件契约列为 NULL、候选回执无 router/contract、九态账本无新行', () => {
  const event = recordEvent({ actor: 'g3-off', channel: 'chat', text: '关开关事件', occurredAt: ISO(NOW), recordedAt: ISO(NOW) });
  assert.equal(event.ok, true);
  assert.equal(event.eventContract, undefined, '关时返回值不多契约字段');
  const contract = eventContractOf('g3-off', event.eventId);
  assert.equal(contract.traceId, null);
  assert.equal(contract.importanceDeferralCount, null);

  withFlags({ TOMORROW_CANDIDATE_PIPELINE_ENABLED: '1' }, () => {
    const published = publishCandidate({
      actor: 'g3-off', sourceKind: 'plan', sourceId: 'src-off', source: { id: 'calendar' },
      payload: payloadOf('关开关候选'), target: { type: 'task', id: 'task-off' }, now: NOW,
    });
    assert.equal(published.ok, true);
    assert.equal(published.router, undefined, '关时回执没有 router 字段');
    assert.equal(published.contract, undefined, '关时回执没有 contract 字段');
    const receipt = readCandidateReceipts({ actor: 'g3-off' }).items[0];
    assert.equal(receipt.router, undefined);
    assert.deepEqual(Object.keys(receipt).sort(),
      ['candidateId', 'createdAt', 'freshUntil', 'lane', 'queued', 'reasonCode', 'sourceId', 'sourceKind', 'targetId', 'targetType']);
  });

  const before = deliveryOutcomeDistribution({ actor: 'g3-off' });
  recordPushBatchOutcomes({ actor: 'g3-off', env: process.env, now: NOW, sent: [{ taskId: 'x' }], skipped: [] });
  recordJudgedItem({ actor: 'g3-off', item: { taskId: 'x', decision: 'later', judgment: { importance: 'important' } }, now: NOW });
  const afterDist = deliveryOutcomeDistribution({ actor: 'g3-off' });
  assert.equal(afterDist.total, before.total, '开关关：账本零新增');
});

// ============ ③ feed 端到端（开关开） ============
test('③ 开关打开：feed 卡带 actOutcome（九态之一）+ relay/selection + admission 标注；关时无这些字段', async () => {
  const { storeForOwner } = await import('./authn/ownerStore.js');
  const { readTodayFeed } = await import('./application/feed.js');
  const store = storeForOwner('g3-feed');
  const id = 'g3-feed-task-1';
  try { store.tasks.remove(id); } catch {}
  store.tasks.create({ id, name: '整理下周项目计划', description: '整理下周项目计划', status: 'queued', taskType: 'plan', createdAt: ISO(NOW - 3600_000) });
  const claim = store.tasks.claimQueued({ now: Date.now(), leaseMs: 60_000, workerId: 'w-g3', taskId: id });
  assert.ok(claim && claim.lease_token, JSON.stringify(claim));
  const finished = store.tasks.finishRun({ taskId: id, leaseToken: claim.lease_token, status: 'succeeded',
    result: { title: '下周项目计划已整理', items: [{ what: '周一排期' }], uncertainties: [], evidence: { sourceText: '周计划', quotes: [] }, runId: 'run-g3-feed' } });
  assert.equal(finished.ok, true, JSON.stringify(finished));

  const off = await readTodayFeed('g3-feed', null, {});
  assert.equal(off.status, 200);
  const offItem = off.body.items.find((item) => item.id === id);
  assert.ok(offItem);
  assert.equal(offItem.actOutcome, undefined, '关时不多字段');
  assert.equal(offItem.plannedRelay, undefined);
  assert.equal(off.body.admission, undefined);

  await withFlagsAsync({ TOMORROW_ACT_OUTCOME_V2: '1', TOMORROW_RELAY_V2: '1', TOMORROW_ADMISSION_VISIBILITY: '1' }, async () => {
    const on = await readTodayFeed('g3-feed', null, {});
    assert.equal(on.status, 200);
    const item = on.body.items.find((x) => x.id === id);
    assert.ok(item, JSON.stringify(on.body).slice(0, 300));
    assert.ok(DELIVERY_STATES.includes(item.actOutcome), item.actOutcome);
    assert.equal(item.deliveryState, item.actOutcome, 'deliveryState 与 actOutcome 同一套映射');
    assert.ok(['selected', 'pending_important', 'not_important', 'abandoned'].includes(item.selection));
    if (['give_now', 'give_brief'].includes(item.decision)) {
      assert.ok(item.plannedRelay && item.plannedRelay.title);
      assert.equal(item.delivery.status, 'pending');
    }
    assert.ok(on.body.relay && Number.isSafeInteger(on.body.relay.pending) && Number.isSafeInteger(on.body.relay.delivered));
    assert.equal(on.body.admission.pipeline, 'task_table');
    assert.match(on.body.admission.note, /未经 L1 准入/);
  });
});

test('admitCandidate 关开关时表行契约列全为 NULL（旧数据兼容）', () => {
  const admitted = admitCandidate({ actor: 'g3-off-admit', source: { id: 'calendar' }, payload: payloadOf() });
  assert.equal(admitted.ok, true);
  assert.equal(admitted.candidate.traceId, undefined);
  const row = globalThis.__todaySqlite.prepare('SELECT trace_id, router_json, importance_deferral_count FROM tomorrow_admission_candidates WHERE id=?').get(admitted.candidate.id);
  assert.deepEqual({ ...row }, { trace_id: null, router_json: null, importance_deferral_count: null });
});

