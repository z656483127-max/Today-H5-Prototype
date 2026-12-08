// info-candidates-surface.test.mjs —— P0-2：feed/push「该不该给」候选面扩容
//
// 断点（infoflow 审计 2026-12-08，主仓 c03c958）：readModels/feed.js 的候选面只有 plan 任务
// （taskType='plan' && result.title），记忆/关系/日历/情绪只做上下文/修正，从不进入判断。
// 本文件冻结修复后的行为：
//   ① 四类信息候选（memory/relation/calendar/emotion）都能被采集，候选带原文锚点；
//   ② 候选走与任务同一 judge4 参数链（judgeWithState/canFilter）出四态 decision；显式状态头会改变结论
//      （context=work/home、relation=core/low），即它们真的在「该不该给」判断里，而不是固定展示；
//   ③ feed 读取模型输出 infoCandidates/infoCandidateCounts，且不混入 items/recipe（卡片契约不变）；
//   ④ push 观察期（PUSH_JUDGE_DRYRUN）把非任务候选写进独立 kind 的影子日志，推/不推与任务同口径；
//   ⑤ 采集只读：重复读取结果稳定，不写候选/任务/记忆。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'info-candidates-'));
const ACTOR = 'info-candidate-owner';
const DAY = 86400e3;
const NOW = Date.parse('2026-06-10T02:00:00.000Z'); // 北京时间 2026-06-10 10:00

Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(dir, 'store'),
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  P5_SESSION_SECRET: 'info-candidates-isolated-secret',
  TOMORROW_STATE_PATH: path.join(dir, 'state.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_CALENDAR_PATH: path.join(dir, 'calendar.json'),
  TOMORROW_RELATIONS_PATH: path.join(dir, 'relations.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(dir, 'suppression.json'),
  TOMORROW_SCENE_PATH: path.join(dir, 'scene.json'),
  PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'push-subscriptions.json'),
  PUSH_VAPID_PRIVATE: Buffer.alloc(32, 7).toString('base64url'),
  TOMORROW_DEMO_SESSION: '1',
  TOMORROW_DEMO_ACTOR: ACTOR,
  SCHEDULER_ENABLED: '0',
  REAL_MODEL_ENABLED: '0',
  TOMORROW_EXTRACT_MODEL: '0',
  TOMORROW_AUTHN_ENABLED: '0',
});
delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
delete process.env.PUSH_JUDGE_DRYRUN;
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.LEGACY_STORE_DIR, { recursive: true });

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const candidate of [base + '.js', path.join(base, 'index.js')]) {
          if (fs.existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}
if (process.cwd() !== ROOT) process.chdir(ROOT);

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// 先触发 store 打开与迁移
const { storeForOwner } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'authn', 'ownerStore.js')).href);
const { createMemoryStore } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'memory.js')).href);
const { createCalendarStore } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'calendarStore.js')).href);
const { createRelationStore } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'relationGraph.js')).href);
const { createSceneStore } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'sceneContext.js')).href);
const { bumpDayState, readDayState } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'events', 'state.js')).href);
const { collectInfoCandidates, judgeInfoCandidates, judgeInfoCandidate, readInfoCandidates, INFO_SOURCES } = await import(
  pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'readModels', 'infoCandidates.js')).href);
const { buildDecideContext } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'judge', 'decide.js')).href);
const { defaultFeedbackStore } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'feedback.js')).href);
const { createSuppressionStore } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'suppression.js')).href);
const { readTodayFeed } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'application', 'feed.js')).href);
const { localDayKey } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'events', 'identity.js')).href);
const {
  judgeInfoPushCandidates, buildPushInfoDryRunRecord, readPushDryRunSeen, appendPushDryRunRecord, PUSH_INFO_DRYRUN_KIND,
} = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'readModels', 'pushJudge.js')).href);
const { createPushService } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'pushService.js')).href);
const { guardianTick } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'pushGuardian.js')).href);

const HEADER_WORK = 'capacity=ok;context=work;relation=core;timing=yes';
const HEADER_HOME = 'capacity=ok;context=home;relation=core;timing=yes';
const HEADER_HOME_LOW = 'capacity=ok;context=home;relation=low;timing=yes';
const DECISIONS = new Set(['give_now', 'give_brief', 'later', 'skip']);

// ---------------- 夹具：四类信息各一条 ----------------
createMemoryStore().save(ACTOR, { text: '我妈生日是6月12日', scope: 'global', certainty: 'stated', domain: 'family' });
createCalendarStore().create({ actor: ACTOR, title: '项目周会', startAt: new Date(NOW + DAY).toISOString() });
createSceneStore().set(ACTOR, 'work');
const staleAt = NOW - 10 * DAY;
createRelationStore({ now: () => staleAt }).upsert(ACTOR, { from: '我', to: '老张', kind: 'fact', depth: 'core' });
createRelationStore({ now: () => staleAt }).upsert(ACTOR, { from: '我', to: '小李', kind: 'fact', depth: 'peripheral' });
bumpDayState({ actor: ACTOR, field: 'bodyState', value: { value: '好累', at: new Date(NOW - 2 * 3600e3).toISOString() }, now: NOW });

// 与 readModels/feed 同口径：先用 parseStateHeader 解析显式头
const { parseStateHeader } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'judge', 'decide.js')).href);
function ctxOf(header = HEADER_WORK, now = NOW) {
  return buildDecideContext({
    actor: ACTOR, tasks: [], prefs: [], fbSnapshot: defaultFeedbackStore().fresh(),
    suppressionRules: createSuppressionStore().list(ACTOR, { includeRevoked: false }).rules,
    scene: null, header: parseStateHeader(header), stateHints: {}, calendarEntries: [], now,
  });
}

// ==================================================================================
// ① 采集：四类信息都进候选面，带锚点，只读且逐源降级
// ==================================================================================
test('采集候选面：memory/relation/calendar/emotion 四源都有候选，且各带原文锚点', () => {
  const collected = collectInfoCandidates({ actor: ACTOR, now: NOW });
  assert.equal(collected.ok, true);
  const sources = new Set(collected.candidates.map((candidate) => candidate.source));
  for (const source of INFO_SOURCES) assert.ok(sources.has(source), '缺少 ' + source + ' 候选；实际=' + JSON.stringify(collected.sources));
  const bySource = Object.fromEntries(collected.candidates.map((candidate) => [candidate.source, candidate]));
  assert.equal(bySource.memory.anchor.factId != null, true);
  assert.equal(bySource.memory.anchor.days, 2, '6月10日看6月12日 = 还有2天');
  assert.equal(bySource.calendar.anchor.entryId != null, true);
  assert.equal(bySource.relation.anchor.edgeId != null, true);
  assert.deepEqual([bySource.relation.anchor.other, bySource.relation.anchor.depth].sort(), ['小李', 'peripheral'].sort());
  assert.equal(bySource.emotion.anchor.field, 'bodyState');
  assert.equal(bySource.emotion.anchor.value, '好累');
  // 与 judge4 输入同形的标签（与任务 itemTags 同一规则源）
  for (const candidate of collected.candidates) {
    assert.ok(candidate.tags && ['high', 'mid', 'low'].includes(candidate.tags.imp), '候选缺少 imp 标签：' + candidate.id);
    assert.ok(Array.isArray(candidate.tags.ctx) && candidate.tags.ctx.length > 0);
    assert.ok(['core', 'mid', 'low'].includes(candidate.tags.rel));
    assert.ok(candidate.salience && typeof candidate.salience.weight === 'number');
  }
  // 只读：重复采集结果稳定（GET 零写入）
  const again = collectInfoCandidates({ actor: ACTOR, now: NOW });
  assert.deepEqual(again.candidates.map((candidate) => candidate.id), collected.candidates.map((candidate) => candidate.id));
});

// ==================================================================================
// ② 判断：同一 judge4 参数链；显式状态头改变结论（不是固定展示）
// ==================================================================================
test('判断：候选走 judge4 四态，context=work/home 与 relation 显式头真实改变结论', () => {
  const candidates = collectInfoCandidates({ actor: ACTOR, now: NOW }).candidates;
  const work = judgeInfoCandidates({ candidates, ctx: ctxOf(HEADER_WORK) });
  assert.equal(work.ok, true);
  for (const item of work.items) {
    assert.ok(DECISIONS.has(item.decision), 'decision 必须是四态之一：' + item.decision);
    assert.equal(item.judgment.kind, 'info');
    assert.equal(item.judgment.engine, 'judge4');
    assert.equal(item.judgment.params.context, 'work');
  }
  const byId = (result, source) => result.items.filter((item) => item.source === source);
  // 居家类自述在 work 情境下 → 延后（judge4 CTX_MISMATCH，非高重要度）；在家 → 呈现。
  const emotionWork = byId(work, 'emotion')[0];
  const emotionHome = judgeInfoCandidates({ candidates, ctx: ctxOf(HEADER_HOME) }).items.filter((item) => item.source === 'emotion')[0];
  assert.ok(['later', 'give_brief'].includes(emotionWork.decision), 'work 情境下居家自述不应直接给：' + emotionWork.decision);
  assert.ok(['give_now', 'give_brief'].includes(emotionHome.decision), 'home 情境下自述应给：' + emotionHome.decision);
  // 关系层显式过滤：relation=core 时外围关系候选被压后（REL_TOO_FAR → 产品层延后），relation=low 时放行。
  const peripheralCore = judgeInfoCandidates({ candidates, ctx: ctxOf(HEADER_WORK) }).items.find((item) => item.anchor && item.anchor.other === '小李');
  assert.ok(peripheralCore, '应有外围关系候选');
  assert.equal(peripheralCore.judgment.verdict === 'defer' || peripheralCore.judgment.verdict === 'drop', true,
    'relation=core 时外围关系不得直接呈现，实际 verdict=' + peripheralCore.judgment.verdict);
  assert.equal(peripheralCore.decision, 'later', 'REL_TOO_FAR 产品层口径 = 延后（不是永不给）');
  const peripheralLow = judgeInfoCandidates({ candidates, ctx: ctxOf(HEADER_HOME_LOW) }).items.find((item) => item.anchor && item.anchor.other === '小李');
  assert.ok(['give_now', 'give_brief'].includes(peripheralLow.decision), 'relation=low 时外围关系应呈现：' + peripheralLow.decision);

  // 单条判断 API 与批量口径一致
  const single = judgeInfoCandidate(candidates[0], ctxOf(HEADER_WORK));
  assert.ok(DECISIONS.has(single.decision));
  // 汇总计数与 entries 一致
  assert.equal(work.counts.give_now + work.counts.give_brief + work.counts.later + work.counts.skip, work.items.length);
});

// ==================================================================================
// ③ feed 读取模型：候选进响应（additive），不混入 items/recipe（任务卡契约不变）
// ==================================================================================
test('feed：infoCandidates 进响应且不混入任务 items/recipe', async () => {
  const taskId = 'task-info-surface-1';
  const taskStore = storeForOwner(ACTOR);
  taskStore.tasks.remove(taskId);
  assert.equal(taskStore.tasks.create({ id: taskId, name: '周五交周报', status: 'queued', taskType: 'plan' }).ok, true);
  const claimed = taskStore.tasks.claimQueued({ now: Date.now(), leaseMs: 60000, workerId: 'info-surface', taskId });
  assert.ok(claimed && claimed.lease_token);
  const finished = taskStore.tasks.finishRun({
    taskId, leaseToken: claimed.lease_token, status: 'succeeded',
    result: { title: '周五交周报', items: [{ what: '周五交周报' }], runId: 'run-info-surface-1' },
  });
  assert.equal(finished.ok, true);

  const result = await readTodayFeed(ACTOR, HEADER_WORK, { now: NOW });
  assert.equal(result.status, 200);
  const body = result.body;
  // 任务卡契约不变：items 只有任务；recipe 槽位只对应任务条目。
  assert.equal(body.items.length, 1, '任务 items 不得混入 info 候选');
  assert.equal(body.items[0].id, taskId);
  assert.ok(body.recipe, 'debug items=' + JSON.stringify(body.items.map((i) => [i.id, i.decision, i.reason])) + ' itemsLen=' + body.items.length);
  assert.ok(Array.isArray(body.recipe.slots));
  assert.equal(body.recipe.slots.every((slot) => slot.candidateId === taskId), true, 'recipe 不得含 info 候选');
  // 候选面 additive 字段
  assert.ok(Array.isArray(body.infoCandidates) && body.infoCandidates.length >= 4, 'feed 应带 infoCandidates；实际=' + JSON.stringify(Object.keys(body)));
  assert.ok(body.infoCandidateCounts, 'feed 应带 infoCandidateCounts');
  assert.equal(body.infoCandidateCounts.give_now + body.infoCandidateCounts.give_brief + body.infoCandidateCounts.later + body.infoCandidateCounts.skip, body.infoCandidates.length);
  assert.ok(body.infoCandidateBySource);
  const sources = new Set(body.infoCandidates.map((item) => item.source));
  for (const source of INFO_SOURCES) assert.ok(sources.has(source), 'feed 候选缺少 ' + source);
  for (const item of body.infoCandidates) assert.ok(DECISIONS.has(item.decision));
});

// ==================================================================================
// ④ push 观察期：非任务候选进「该不该推」判断（独立 kind，不混任务报表）
// ==================================================================================
test('push：非任务候选进观察期判断（独立 kind；推/不推与任务同口径）', () => {
  const ctx = ctxOf(HEADER_WORK);
  const judged = judgeInfoPushCandidates({ actor: ACTOR, ctx, now: NOW });
  assert.equal(judged.ok, true);
  assert.ok(judged.items.length >= 4);
  for (const item of judged.items) {
    assert.ok(DECISIONS.has(item.decision));
    const record = buildPushInfoDryRunRecord({ actor: ACTOR, nowMs: NOW, candidate: item });
    assert.equal(record.kind, PUSH_INFO_DRYRUN_KIND);
    assert.equal(record.mode, 'judge_dryrun');
    assert.equal(record.actor, ACTOR);
    assert.ok(record.candidateId.startsWith('info-'));
    assert.ok(INFO_SOURCES.includes(record.source));
    assert.ok(['push', 'no_delivery', 'deferred_dnd', 'suppressed', 'unknown'].includes(record.pushState));
    assert.equal(record.wouldPush, record.pushState === 'push');
    assert.ok(record.judge && typeof record.judge.verdict === 'string');
  }
  // 影子日志去重读取：info 记录按 actor+candidateId 去重，不污染任务 taskId 键。
  const dryDir = path.join(dir, 'dryrun-info');
  const env = { ...process.env, PUSH_JUDGE_DRYRUN: '1', PUSH_JUDGE_DRYRUN_DIR: dryDir };
  const first = judged.items[0];
  const appended = appendPushDryRunRecord({ env, nowMs: NOW, record: buildPushInfoDryRunRecord({ actor: ACTOR, nowMs: NOW, candidate: first }) });
  assert.equal(appended.ok, true);
  const seen = readPushDryRunSeen({ env, nowMs: NOW, actor: ACTOR });
  assert.equal(seen.ok, true);
  assert.ok(seen.keys.has('info\u0000' + ACTOR + '\u0000' + first.id), '读取模型应识别 info 候选去重键');
});

test('push 守护观察期：guardianTick 写出 push_info_dry_run 记录，任务 observed 契约不变', async () => {
  const { createECDH } = await import('node:crypto');
  const key = createECDH('prime256v1');
  key.generateKeys();
  const subscribed = createPushService().upsertSubscription({ actor: ACTOR, subscription: {
    endpoint: 'https://push.example/' + ACTOR,
    keys: { auth: Buffer.alloc(16, 5).toString('base64url'), p256dh: key.getPublicKey('base64url') },
  } });
  assert.equal(subscribed.ok, true, '夹具：订阅失败 ' + JSON.stringify(subscribed));
  const dryDir = path.join(dir, 'dryrun-tick');
  const env = { ...process.env, PUSH_JUDGE_DRYRUN: '1', PUSH_JUDGE_DRYRUN_DIR: dryDir };
  const tick = await guardianTick({ actor: ACTOR, env, nowMs: NOW });
  assert.equal(tick.ok, true);
  assert.equal(tick.dryRun, true);
  assert.ok(Array.isArray(tick.infoObserved), '观察期应输出 infoObserved');
  assert.ok(tick.infoObserved.length >= 4, '非任务候选应进入推/不推判断；实际=' + JSON.stringify(tick.infoObserved));
  for (const item of tick.infoObserved) {
    assert.ok(['push', 'no_delivery', 'deferred_dnd', 'suppressed', 'unknown'].includes(item.pushState));
    assert.equal(item.wouldPush, item.pushState === 'push');
  }
  const logFile = path.join(dryDir, localDayKey(NOW) + '.jsonl');
  const logRows = fs.existsSync(logFile)
    ? fs.readFileSync(logFile, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean).map((line) => JSON.parse(line))
    : [];
  const infoRows = logRows.filter((row) => row.kind === PUSH_INFO_DRYRUN_KIND && row.actor === ACTOR);
  assert.ok(infoRows.length >= 4, '影子日志应有 push_info_dry_run 记录');
  const tickRow = logRows.find((row) => row.kind === 'push_dry_run_tick' && row.actor === ACTOR);
  assert.ok(tickRow && tickRow.info && tickRow.info.total >= 4, 'tick 汇总应带 info 观察计数');
  // 任务面的既有观察字段不受影响（同一次 tick 里 tasks 目录可能为空：本文件该 actor 的任务已闭环或为空）
  assert.ok(Array.isArray(tick.observed));
});
