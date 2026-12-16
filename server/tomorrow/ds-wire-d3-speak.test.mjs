// ds-wire-d3-speak.test.mjs —— D3 O14「该不该说」生产接线冻结反例（TDD 红）
// 基线：0ecfe72（全量 1954 绿；39 组反例全绿）。本文件只写断言，不改产品代码、不改 package.json。
//
// 用途：D3 的判定模块已经完成（server/tomorrow/brakePolicy.js 的 judgeSpeakWorth：规则快判 + 模糊才模型深判 +
//   模型不可用 fail-closed，见 ds-d3-o14-model.test.mjs 冻结契约），但**生产链路从未调用它**：
//     · 全仓（非测试）对 judgeSpeakWorth 的引用只有 brakePolicy.js 自身；
//     · 后台守护 server/tomorrow/pushGuardian.js 的 guardianTick 发送循环：recheck → 幂等 → claimGuardianDelivery
//       → pushService.deliver，中间没有任何「该不该说」判定；
//     · 手动推送 app/api/tomorrow/push/route.js 的 send 循环同样直接 deliver。
//   也就是说 D3 只是一个"死模块"：无论判定结果是 speak:false 还是模型不可用，推送都会照发。
//   本文件把「判定接入发送前」冻结为接线验收口径：Codex 按本文件头契约接线后，同一命令应变绿；
//   同时既有 1954 绿必须保持（默认无模型部署的既有发送行为不得被接线打破，见契约 6 的基线语义）。
//
// 运行（仓库根）：node --test server/tomorrow/ds-wire-d3-speak.test.mjs
//
// ============================== 冻结契约（Codex 按此接线） ==============================
// 【目标行为】推送/主动开口的「发送前判定」处调用已实现的 judgeSpeakWorth（规则/模型双轨）：
//   判定 speak:false → 不得发送（显式 blocked，原因可见）；模型不可用 → fail-closed（不静默发）；
//   规则明确 speak:true → 原有发送链路不变。判定被调用必须可观测（stats 计数 + 响应判定摘要）。
//
// 1) 判定门（只新增，不改既有导出语义）：server/tomorrow/brakePolicy.js 必须新增命名导出
//      · async judgeSpeakForSend({ actor, taskId, now = Date.now(), llm = null } = {})
//    门 = 生产发送前的统一判定入口；纯读（复用既有读模型，不写盘、不外呼网络、不抛异常），
//    判定本身一律委托给既有 async judgeSpeakWorth（不得复制/绕开/改写其规则格与 fail-closed 策略 b）。
//    · 非法输入（actor 非非空字符串 / taskId 非非空字符串 / now 非有限数字）→ { ok:false, code:'invalid_input' }，
//      零存储读取、零模型调用、不抛。
//    · 读取候选任务：readPushTasks({ actor, taskId, now, limit: 1 })（沿用该函数默认 routedMode 语义）；
//      读取当前约束语境：readPushContext(actor, now)（与 recheckPushCandidate 同口径）。
//      → 任一读取失败 → { ok:false, code:'brake.storage_error', message }；
//      → 任务不存在 → { ok:false, code:'candidate_ineligible', message }（显式，不得当成 speak:true）。
//    · 判定调用恰一次：judgeSpeakWorth({ actor, task, ctx, llm })。llm 原样透传（未提供即 null/undefined）。
//    · 返回成功格（ok:true）按判定结果映射：
//        a) judge.ok === true 且 decision.speak === true
//             → { ok:true, taskId, allowed:true, judged:true, blocked:false, decision,
//                 stats?（judge 返回的累计计数快照原样透传） }
//        b) judge.ok === true 且 decision.speak === false
//             → { ok:true, taskId, allowed:false, judged:true, blocked:true, reason:'speak_blocked',
//                 decision, stats? }
//        c) judge.ok === false 且「模型端口已提供」（形参 llm 非 null/undefined —— 表示部署已启用模型轨）
//             → { ok:true, taskId, allowed:false, judged:true, blocked:true, failClosed:true,
//                 reason:'speak_fail_closed', code:<judge 的失败 code> }（judge 统一 code='brake.judge_model_unavailable'）
//        d) judge.ok === false 且「未提供模型端口」（默认规则部署，见 6 的兼容红线）
//             → { ok:true, taskId, allowed:true, judged:false, blocked:false, baseline:true,
//                 reason:'speak_judge_unavailable', code:<judge 的失败 code> }
//     a/b 的 stats 形如 { rule:number, model:number, total:number, ruleRate:number }（若 judge 未携带则 null/缺省）。
//
// 2) 后台守护发送链路接线：server/tomorrow/pushGuardian.js 的 guardianTick
//    · 形参扩展：guardianTick({ actor, env = process.env, nowMs = Date.now(), llm = null } = {})（既有调用零改动）。
//    · 门的位置：候选循环内、recheckPushCandidate 的 hold 判定与幂等去重之后、claimGuardianDelivery / pushService.deliver
//      **之前**，每个进入发送的候选恰调用 judgeSpeakForSend({ actor, taskId: entry.taskId, now: nowMs, llm }) 一次。
//    · 门返回 ok:false（读失败/候选消失）→ 与本函数既有复验失败同待遇：return { ok:false, code:'storage_error', note, sent, skipped, removedSubscriptions }。
//    · 门返回 allowed:false → 不 claim、不 deliver，skipped 追加显式记录（字段冻结）：
//        { taskId, reason:'speak_blocked', hold:false, speak:false, judged:true, basis:<'rule'|'model'>,
//          judgeReason?:<decision.reason> }
//      fail-closed 时：{ taskId, reason:'speak_fail_closed', hold:false, speak:false, judged:true,
//        failClosed:true, code:'brake.judge_model_unavailable' }。
//      （hold:false 是显式区分：这是"开口判定"而不是既有刹车 hold；既有 held/dedup skipped 记录形状一字不改。）
//    · 门返回 allowed:true → 原发送链路不变；投递成功的 sent 条目追加 `.speak` 判定摘要（字段冻结）：
//        a/b → { speak:true, basis:<'rule'|'model'>, judged:true }
//        d   → { speak:true, judged:false, baseline:true, reason:'speak_judge_unavailable' }
//    · guardianTick 正常返回（ok:true）必须新增顶层 speak 摘要（无候选时为全 0；读失败这类显式失败分支不要求）：
//        { total:number（门调用次数）, allowed:number, blocked:number（speak:false）, baseline:number（d 类）,
//          failClosed:number（c 类）, stats:<最后一次 judge 携带的累计计数快照或 null> }
//      —— total/stats 是"判定被调用"的观测口径（stats.total 增加 = judgeSpeakWorth 真被调用）。
//
// 3) 手动推送链路接线：app/api/tomorrow/push/route.js 的 POST {action:'send'}
//    · 候选循环内、recheckPushCandidate hold 判定与幂等之后、pushService.deliver 之前，恰调用一次
//        await judgeSpeakForSend({ actor, taskId: entry.taskId, now: Date.now() })
//      （手动端默认不注入模型端口；llm 缺省=null → 6 的 d 类显式基线语义）。
//    · blocked / fail-closed 候选：不 deliver，skipped 追加与 2) 相同形状的显式记录；响应仍 200。
//    · 投递成功 sent 条目追加 .speak（同 2)）；响应新增顶层 speak 摘要（同 2) 形状）。
//    · 既有字段（object/mode/queue/sent/skipped/removedSubscriptions/note）与既有分支（意愿关闭/未配置/
//      候选读取失败/复验失败/dedup）语义一字不改。
//
// 4) 判定先于发送（可观测顺序）：模型轨场景下，llm.run 必须发生在传输（fetch）之前；规则明确命中时
//    llm.run 零调用（D3 既有规则格不变，成本边界不得被接线破坏）。
//
// 5) 零副作用：判定门/接线只能读既有读模型；本文件用 os.tmpdir() 隔离 + 传输替身/llm 替身，不联网、
//    不写仓库 data/、不启服务、不装依赖。
//
// 6) 兼容红线（1954 绿，最重要）：默认部署（模型未启用）时既有发送行为不得被接线打破：
//    规则模糊（无 llm 可深判）的候选按 d) 类「显式基线」放行（不静默：响应必须带 judged:false /
//    baseline:true / reason:'speak_judge_unavailable'），已经会在 0ecfe72 发出的候选继续发出；
//    既有 held/dedup/consent/no_subscriptions/fail-closed 分支与 skipped 记录形状不变。
//    即：**启用模型后模型失败=不发送；未启用模型=显式标记后保持现状**，两者都不得"静默照发"。
//
// 7) 架构归层：判定门放在既有 brakePolicy.js（L4）——guardianTick（L4）为同层调用、手动路由（L5）为差 1 级，
//    均不新增 archtest 跨级边；不得为接线新建未归层模块（fiveLayers 门禁会红）。
//    proactiveSpeak.js 是纯评估层（L2，无发送动作、无投递方），本反例不验收其"接线"；若将来新增开口派发入口，
//    必须复用同一 judgeSpeakForSend，不得复制判定逻辑。
//
// 8) 挂载（接线后）：把本文件加入 package.json 的 test:p5 列表（本文件不改 package.json）。
//
// ============================== 冻结反例清单（11 条 = 10 红 + 1 绿，基线 0ecfe72） ==============================
//   W-D3-0)  契约存在性（红）：brakePolicy.js 新增 judgeSpeakForSend 函数；judgeSpeakWorth/resetSpeakJudgeStats/
//            SPEAK_JUDGE_FAIL_CLOSED='b' 既有三件套保持不变
//   W-D3-1)  判定被调用 + 先于发送（红）：模糊候选 + llm 替身 speak:true → llm 恰 1 次、传输 1 次、
//            事件序 ['judge:model','deliver']；tick.speak.total=1/allowed=1；speak.stats.total≥1 且 stats.model≥1；
//            sent[0].speak={speak:true,basis:'model',judged:true}
//   W-D3-2)  speak:false 不发送（红）：llm 替身 speak:false → 传输 0 次、sent 0、dayState.deliveredToday=0；
//            skipped 含 {reason:'speak_blocked',hold:false,speak:false,basis:'model',judgeReason 含模型理由}
//   W-D3-3)  规则明确 speak:true → 正常发送（护栏/成本边界，红）：到期任务（dueAt≤now、无刹车）不注入 llm →
//            sent 1、传输 1；sent[0].speak.basis='rule'；speak.stats.rule=1 且 stats.model=0（规则命中零模型）
//   W-D3-4a) 模型不可用 ok:false → fail-closed（红）：llm 替身返回 ok:false → 传输 0、sent 0；
//            skipped {reason:'speak_fail_closed',code 含 judge_model_unavailable,speak:false}；speak.failClosed=1
//   W-D3-4b) 模型抛错 → fail-closed 且不抛（红）：llm.run 抛错 → 同上（判定门/守护不得把异常漏出，也不得照发）
//   W-D3-5)  默认无模型 = 显式基线（兼容红线，红）：模糊候选不注入 llm → 发送 1 条（现状兼容）且
//            sent[0].speak={judged:false,baseline:true,reason:'speak_judge_unavailable'}；speak.baseline=1；
//            即"不静默发"：每条放行都带判定状态
//   W-D3-6)  判定门输入守卫（红）：judgeSpeakForSend()/非法 actor/taskId → ok:false，code='invalid_input'；
//            任务不存在 → ok:false，code='candidate_ineligible'；全程不抛
//   W-D3-7)  手动推送端点静态接线（红）：route.js 在候选循环内、pushService.deliver 之前 await judgeSpeakForSend
//   W-D3-8)  手动推送端点动态响应（红）：真实路由 + 登录会话 + 隔离 SQLite；到期任务走规则轨（sent.speak.basis='rule'）、
//            模糊任务走显式基线（sent.speak.judged=false/baseline=true）；body.speak={total:2,allowed:2,blocked:0,baseline:1}
//   W-D3-9)  回归护栏（现在应绿）：无订阅 guardianTick 早退还 skipped='no_subscriptions'；
//            被刹车（muted）候选仍只进 held、不进 entries —— 接线不得改变既有刹车/候选语义
// =========================================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

// ---------------- 隔离环境（不写仓库 data/、不联网、不启服务） ----------------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-wire-d3-speak-'));
const ENV_KEYS = {
  STORE_DATA_DIR: 'store',
  LEGACY_STORE_DIR: 'legacy',
  P5_STORE_PATH: 'p5.sqlite',
  TOMORROW_STATE_PATH: 'feedback.json',
  TOMORROW_MEMORY_PATH: 'memory.json',
  TOMORROW_MESSAGES_PATH: 'messages.json',
  TOMORROW_SCENE_PATH: 'scene.json',
  TOMORROW_SUPPRESSION_PATH: 'suppression.json',
  TOMORROW_CALENDAR_PATH: 'calendar.json',
  TOMORROW_AUTHN_DB: 'authn.sqlite',
  PUSH_SUBSCRIPTIONS_PATH: 'push.json',
};
for (const [key, relative] of Object.entries(ENV_KEYS)) process.env[key] = path.join(dir, relative);
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  TOMORROW_PLANNER_MODE: 'rule',
  P5_SESSION_SECRET: 'ds-wire-d3-speak-fixture-secret-not-production',
  PUSH_VAPID_PRIVATE: Buffer.alloc(32, 7).toString('base64url'),
  SCHEDULER_ENABLED: '0',
});
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
delete process.env.TOMORROW_PUSH_SELECTION_STRATEGY;
for (const key of ['STORE_DATA_DIR', 'LEGACY_STORE_DIR']) fs.mkdirSync(process.env[key], { recursive: true });
// sqlite.js 的迁移/夹具目录按 process.cwd() 解析：本文件要求从仓库根执行 node --test
if (process.cwd() !== ROOT) process.chdir(ROOT);

// 冻结墙钟：守护/路由/去重共用同一 NOW，保证 dueAt 与"到期"判定可复现。
const wallClock = Date.now;
const frozenDate = new Date();
frozenDate.setHours(10, 0, 0, 0);
const NOW = frozenDate.getTime();
Date.now = () => NOW;

// Next 路由的 next/server 与 '@/...' 解析（真实处理器，不 mock 业务模块）。
if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') {
        return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      }
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        const resolved = [base, base + '.js', path.join(base, 'index.js')].find((candidate) =>
          fs.existsSync(candidate) && fs.statSync(candidate).isFile());
        if (resolved) return { url: pathToFileURL(resolved).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

// 传输替身：只替换最后一段 Web Push 传输（真实候选/刹车/意愿/幂等/加密全部走产品代码）。
const transport = { calls: [], impl: async () => new Response(null, { status: 201 }) };
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  transport.calls.push(String(url));
  return transport.impl(url, options);
};
const resetTransport = (impl) => {
  transport.calls.length = 0;
  transport.impl = typeof impl === 'function' ? impl : async () => new Response(null, { status: 201 });
};

// ---------------- 生产模块（判定门属于"待接线"：缺失时本文件必须以人话红，而不是导入崩溃） ----------------
const brakePolicy = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'brakePolicy.js')).href);
const { guardianTick } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'pushGuardian.js')).href);
const { createPushService, deriveVapidPublic } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'pushService.js')).href);
const { readPushCandidates } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'pushCandidates.js')).href);
const { defaultFeedbackStore } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'feedback.js')).href);
const { storeForOwner } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'authn', 'ownerStore.js')).href);
const { provisionAccount } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'authn', 'index.js')).href);
const { acceptRun, confirmRun } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'runService.js')).href);
const { ensureSqlite } = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'sqlite.js')).href);
process.env.PUSH_VAPID_PUBLIC = deriveVapidPublic(process.env.PUSH_VAPID_PRIVATE);
const loginRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'authn', 'login', 'route.js')).href);
const pushRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'push', 'route.js')).href);

test.after(() => {
  Date.now = wallClock;
  globalThis.fetch = originalFetch;
  try { globalThis.__todaySqlite?.close?.(); } catch (_) { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

// ---------------- 通用助手 ----------------
const preview = (value, max = 500) => {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > max ? text.slice(0, max) + '…' : text;
  } catch (_) {
    return String(value);
  }
};
const firstLine = (error) => String((error && error.message) || error).split('\n')[0].slice(0, 300);

let seq = 0;
// 夹具：用真实 Run 受理→确认链路造一条 succeeded/plan 任务；dueAt 走 store.tasks.update（既有 API）。
async function seedPlanTask(actor, { text = '整理本周计划材料', dueAt } = {}) {
  const store = storeForOwner(actor);
  const accepted = await acceptRun(store, { actor, operationId: `${actor}-wire-op-${++seq}`, text });
  assert.equal(accepted.ok, true, '夹具错误（非功能缺失）：acceptRun 失败 ' + preview(accepted));
  const confirmed = await confirmRun(store, { actor, runId: accepted.run.id, draftVersion: accepted.draftVersion });
  assert.equal(confirmed.ok, true, '夹具错误（非功能缺失）：confirmRun 失败 ' + preview(confirmed));
  const taskId = confirmed.taskId || confirmed.task?.id;
  assert.ok(typeof taskId === 'string' && taskId, '夹具错误：confirmRun 未产出 taskId ' + preview(confirmed));
  if (dueAt !== undefined) {
    const updated = store.tasks.update(taskId, { dueAt });
    assert.equal(updated.ok, true, '夹具错误：写 dueAt 失败 ' + preview(updated));
  }
  return taskId;
}

function subscribe(actor, tag = actor) {
  const key = crypto.createECDH('prime256v1');
  key.generateKeys();
  const endpoint = 'https://push.invalid/' + tag;
  const saved = createPushService({ env: process.env }).upsertSubscription({
    actor,
    subscription: { endpoint, keys: { p256dh: key.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') } },
  });
  assert.equal(saved.ok, true, '夹具错误：推送订阅失败 ' + preview(saved));
  return endpoint;
}

// llm 替身：记录每次 run 的调用参数；behavior 决定返回/抛错。
function llmStub(behavior) {
  const stub = { calls: [], run: async (args) => { stub.calls.push(args); return behavior(args); } };
  return stub;
}

// 依赖注入替身不改变"真判定"：模型替身返回合法 JSON 文本 → 真实 judgeSpeakWorth 解析决策。
const llmSpeaks = (speak, extra = {}) =>
  llmStub(() => ({ ok: true, text: JSON.stringify({ speak, confidence: 0.9, ...extra }) }));

function requireSpeakSummary(result, label) {
  const source = result && typeof result === 'object' ? result : {};
  assert.ok(
    source.speak && typeof source.speak === 'object',
    '❌ 待接线（D3 生产接线）：' + label + ' 响应缺少顶层 speak 判定摘要 —— 发送前未接 judgeSpeakForSend/judgeSpeakWorth。' +
      '契约要求 speak={total,allowed,blocked,baseline,failClosed,stats}；实际=' + preview(result),
  );
  for (const key of ['total', 'allowed', 'blocked', 'baseline', 'failClosed']) {
    assert.equal(typeof source.speak[key], 'number', '❌ 待接线：' + label + '.speak.' + key + ' 必须是 number；实际=' + preview(source.speak));
  }
  return source.speak;
}

function requireGate() {
  const gate = brakePolicy.judgeSpeakForSend;
  assert.equal(
    typeof gate,
    'function',
    '❌ 待接线（D3 生产接线）：server/tomorrow/brakePolicy.js 必须新增命名导出 async judgeSpeakForSend({actor,taskId,now,llm})' +
      '（判定门：读候选任务/约束 → 调 judgeSpeakWorth → 归一化 allowed/blocked/failClosed/baseline；详见文件头契约 1）。' +
      '当前导出键=' + Object.keys(brakePolicy).join(','),
  );
  return gate;
}

// ============================================================================
// W-D3-0 契约存在性
// ============================================================================
test('W-D3-0 契约存在性（红）：brakePolicy 新增判定门 judgeSpeakForSend，既有 D3 三件套不变', async () => {
  requireGate();
  assert.equal(typeof brakePolicy.judgeSpeakWorth, 'function', 'judgeSpeakWorth 必须保留（D3 判定本体，禁删禁改语义）');
  assert.equal(typeof brakePolicy.resetSpeakJudgeStats, 'function', 'resetSpeakJudgeStats 必须保留（stats 计数清零，供成本观测/测试隔离）');
  assert.equal(brakePolicy.SPEAK_JUDGE_FAIL_CLOSED, 'b', 'SPEAK_JUDGE_FAIL_CLOSED 必须保持既有策略 b（显式失败，不静默当说）');
});

// ============================================================================
// W-D3-1 判定被调用 + 判定先于发送 + stats 计数
// ============================================================================
test('W-D3-1 判定被调用（stats.total 增加）且先于发送（红）', async () => {
  requireGate();
  const label = '守护 tick';
  const actor = 'wire-d3-call';
  // 无 dueAt 的合格候选 → 规则轨模糊（无刹车但未到期）→ 必须进入模型轨深判。
  const taskId = await seedPlanTask(actor, { text: '整理本周计划材料' });
  subscribe(actor, 'call');
  brakePolicy.resetSpeakJudgeStats();

  const events = [];
  const llm = llmStub(() => {
    events.push('judge:model');
    return { ok: true, text: JSON.stringify({ speak: true, confidence: 0.77, reason: '这条值得现在说' }) };
  });
  resetTransport(async () => {
    events.push('deliver');
    return new Response(null, { status: 201 });
  });

  const result = await guardianTick({ actor, nowMs: NOW, llm });
  const speak = requireSpeakSummary(result, label);
  assert.equal(result.ok, true, '❌ 守护 tick 应成功；实际=' + preview(result));
  assert.equal(result.sent.length, 1, '❌ 模型判 speak:true 时应正常发送 1 条；实际=' + preview(result));
  assert.equal(transport.calls.length, 1, '❌ 传输应被调用 1 次；实际=' + preview(transport.calls));
  assert.equal(llm.calls.length, 1, '❌ 判定必须被调用：模型轨对每个候选恰调一次；实际 llm 调用=' + llm.calls.length);
  assert.deepEqual(events, ['judge:model', 'deliver'], '❌ 判定必须在发送（传输）之前发生；实际事件序=' + preview(events));
  assert.equal(speak.total, 1, '❌ tick.speak.total 应等于门调用次数 1；实际=' + preview(speak));
  assert.equal(speak.allowed, 1, '❌ speak:true 应计入 allowed；实际=' + preview(speak));
  assert.equal(speak.blocked, 0, '❌ 无 speak:false；实际=' + preview(speak));
  assert.ok(
    speak.stats && typeof speak.stats === 'object' && speak.stats.total >= 1,
    '❌ 待接线：speak.stats 必须是 judgeSpeakWorth 的累计计数快照 —— stats.total 增加 = 判定真被调用；实际=' + preview(speak.stats),
  );
  assert.ok(speak.stats.model >= 1, '❌ 模型轨必须计入 stats.model；实际=' + preview(speak.stats));
  assert.equal(result.sent[0].speak && result.sent[0].speak.basis, 'model', '❌ sent 条目必须带 .speak 判定摘要（basis=model）；实际=' + preview(result.sent));
  assert.equal(result.sent[0].speak.judged, true, '❌ sent.speak.judged 应为 true；实际=' + preview(result.sent[0].speak));
  assert.equal(result.dayState.deliveredToday, 1, '❌ 成功发送后当日计数应为 1；实际=' + preview(result.dayState));
});

// ============================================================================
// W-D3-2 speak:false → 不发送（显式 blocked）
// ============================================================================
test('W-D3-2 模型判 speak:false → 不发送 + 显式 skipped 原因（红）', async () => {
  requireGate();
  const label = '守护 tick';
  const actor = 'wire-d3-block';
  const taskId = await seedPlanTask(actor, { text: '整理本周计划材料' });
  subscribe(actor, 'block');
  brakePolicy.resetSpeakJudgeStats();

  const llm = llmSpeaks(false, { reason: '用户正在专注，不该打断' });
  resetTransport();
  const result = await guardianTick({ actor, nowMs: NOW, llm });
  const speak = requireSpeakSummary(result, label);
  assert.equal(result.ok, true, '❌ 被判定拦下不是系统故障：tick 仍应 ok:true；实际=' + preview(result));
  assert.equal(result.sent.length, 0, '❌ speak:false 时不得发送；实际=' + preview(result.sent));
  assert.equal(transport.calls.length, 0, '❌ speak:false 时不得调用传输；实际=' + preview(transport.calls));
  assert.equal(llm.calls.length, 1, '❌ 判定必须被调用一次；实际=' + llm.calls.length);
  assert.equal(speak.total, 1, '❌ speak.total 应为 1；实际=' + preview(speak));
  assert.equal(speak.blocked, 1, '❌ speak:false 应计入 blocked；实际=' + preview(speak));
  assert.equal(speak.allowed, 0, '❌ 不得计入 allowed；实际=' + preview(speak));

  const blocked = result.skipped.find((entry) => entry && entry.taskId === taskId);
  assert.ok(blocked, '❌ skipped 必须含该候选的显式判定记录（不得静默丢）；实际=' + preview(result.skipped));
  assert.equal(blocked.reason, 'speak_blocked', '❌ skipped.reason 必须为 speak_blocked；实际=' + preview(blocked));
  assert.equal(blocked.speak, false, '❌ skipped.speak 必须显式为 false；实际=' + preview(blocked));
  assert.equal(blocked.hold, false, '❌ 开口判定 blocked 与刹车 hold 是不同语义（必须显式 hold:false）；实际=' + preview(blocked));
  assert.equal(blocked.basis, 'model', '❌ 模型轨判定的 basis 必须为 model；实际=' + preview(blocked));
  assert.match(String(blocked.judgeReason || ''), /专注/, '❌ skipped.judgeReason 应透传判定理由（决策原因可见）；实际=' + preview(blocked));
  assert.equal(result.dayState.deliveredToday, 0, '❌ 未发送不得消耗当日额度；实际=' + preview(result.dayState));
});

// ============================================================================
// W-D3-3 规则路径明确 speak:true → 正常发送（护栏 + 零模型成本）
// ============================================================================
test('W-D3-3 规则明确 speak:true → 正常发送且零模型调用（护栏，红）', async () => {
  requireGate();
  const label = '守护 tick';
  const actor = 'wire-d3-rule';
  // 到期任务（dueAt ≤ now、无刹车）→ D3 规则格第 2 条：明确可说，规则轨直接判定。
  await seedPlanTask(actor, { text: '到点提醒整理会议纪要', dueAt: NOW - 60_000 });
  subscribe(actor, 'rule');
  brakePolicy.resetSpeakJudgeStats();

  resetTransport();
  const result = await guardianTick({ actor, nowMs: NOW }); // 不注入 llm：规则明确命中不该花模型
  const speak = requireSpeakSummary(result, label);
  assert.equal(result.ok, true, '❌ 守护 tick 应成功；实际=' + preview(result));
  assert.equal(result.sent.length, 1, '❌ 规则明确 speak:true 时应正常发送；实际=' + preview(result));
  assert.equal(transport.calls.length, 1, '❌ 传输应被调用 1 次；实际=' + preview(transport.calls));
  assert.equal(speak.total, 1, '❌ speak.total 应为 1；实际=' + preview(speak));
  assert.equal(speak.allowed, 1, '❌ 规则放行应计入 allowed；实际=' + preview(speak));
  assert.equal(speak.blocked, 0, '❌ 规则放行不得计入 blocked；实际=' + preview(speak));
  assert.equal(speak.failClosed, 0, '❌ 规则明确时不得走 fail-closed；实际=' + preview(speak));
  assert.equal(result.sent[0].speak && result.sent[0].speak.basis, 'rule', '❌ sent.speak.basis 必须为 rule；实际=' + preview(result.sent));
  assert.equal(result.sent[0].speak.judged, true, '❌ sent.speak.judged 应为 true；实际=' + preview(result.sent[0].speak));
  assert.ok(speak.stats && speak.stats.rule === 1, '❌ 规则命中应计入 stats.rule=1；实际=' + preview(speak.stats));
  assert.equal(speak.stats.model, 0, '❌ 规则明确命中时绝不进入模型轨（stats.model=0，成本边界）；实际=' + preview(speak.stats));
});

// ============================================================================
// W-D3-4a 模型不可用（ok:false）→ fail-closed
// ============================================================================
test('W-D3-4a 模型不可用（ok:false）→ fail-closed 不发送 + 显式 code（红）', async () => {
  requireGate();
  const label = '守护 tick';
  const actor = 'wire-d3-failclosed';
  const taskId = await seedPlanTask(actor, { text: '整理本周计划材料' });
  subscribe(actor, 'failclosed');
  brakePolicy.resetSpeakJudgeStats();

  const llm = llmStub(() => ({ ok: false, code: 'provider_error', message: '模型超时' }));
  resetTransport();
  const result = await guardianTick({ actor, nowMs: NOW, llm });
  const speak = requireSpeakSummary(result, label);
  assert.equal(result.ok, true, '❌ 模型失败不应让守护 tick 崩溃（显式跳过即可）；实际=' + preview(result));
  assert.equal(result.sent.length, 0, '❌ 模型不可用必须 fail-closed（不发送），不得静默照发；实际=' + preview(result.sent));
  assert.equal(transport.calls.length, 0, '❌ fail-closed 时不得调用传输；实际=' + preview(transport.calls));
  assert.equal(llm.calls.length, 1, '❌ 判定必须被调用一次；实际=' + llm.calls.length);
  assert.equal(speak.total, 1, '❌ speak.total 应为 1；实际=' + preview(speak));
  assert.equal(speak.failClosed, 1, '❌ 模型不可用应计入 failClosed；实际=' + preview(speak));
  assert.equal(speak.blocked, 1, '❌ fail-closed 也是"不发送"（计 blocked）；实际=' + preview(speak));

  const blocked = result.skipped.find((entry) => entry && entry.taskId === taskId);
  assert.ok(blocked, '❌ fail-closed 必须留显式 skipped 记录（不得静默丢）；实际=' + preview(result.skipped));
  assert.equal(blocked.reason, 'speak_fail_closed', '❌ skipped.reason 必须为 speak_fail_closed；实际=' + preview(blocked));
  assert.match(String(blocked.code || ''), /judge_model_unavailable/, '❌ skipped.code 应透传判定失败 code；实际=' + preview(blocked));
  assert.equal(blocked.speak, false, '❌ fail-closed 的 speak 必须显式为 false；实际=' + preview(blocked));
  assert.equal(result.dayState.deliveredToday, 0, '❌ 未发送不得消耗当日额度；实际=' + preview(result.dayState));
});

// ============================================================================
// W-D3-4b 模型抛错 → fail-closed 且不抛
// ============================================================================
test('W-D3-4b 模型抛错 → fail-closed 不发送且不把异常漏出（红）', async () => {
  requireGate();
  const label = '守护 tick';
  const actor = 'wire-d3-throw';
  const taskId = await seedPlanTask(actor, { text: '整理本周计划材料' });
  subscribe(actor, 'throw');
  brakePolicy.resetSpeakJudgeStats();

  let calls = 0;
  const llm = { run: async () => { calls += 1; throw new Error('transport down'); } };
  resetTransport();
  let result;
  try {
    result = await guardianTick({ actor, nowMs: NOW, llm });
  } catch (error) {
    assert.fail('❌ 判定/守护不得把模型异常漏出（必须 fail-closed 翻译为显式返回）；实际抛出：' + firstLine(error));
  }
  const speak = requireSpeakSummary(result, label);
  assert.equal(calls, 1, '❌ 判定必须被调用一次；实际=' + calls);
  assert.equal(result.sent.length, 0, '❌ 模型抛错必须 fail-closed（不发送）；实际=' + preview(result.sent));
  assert.equal(transport.calls.length, 0, '❌ fail-closed 时不得调用传输；实际=' + preview(transport.calls));
  assert.equal(speak.failClosed, 1, '❌ 模型抛错应计入 failClosed；实际=' + preview(speak));
  const blocked = result.skipped.find((entry) => entry && entry.taskId === taskId);
  assert.ok(blocked, '❌ 必须留显式 skipped 记录；实际=' + preview(result.skipped));
  assert.equal(blocked.reason, 'speak_fail_closed', '❌ skipped.reason 必须为 speak_fail_closed；实际=' + preview(blocked));
});

// ============================================================================
// W-D3-5 默认无模型 = 显式基线（兼容 1954 绿红线）
// ============================================================================
test('W-D3-5 默认无模型（兼容红线）：判定照调 + 显式基线放行，不静默发（红）', async () => {
  requireGate();
  const label = '守护 tick';
  const actor = 'wire-d3-baseline';
  const taskId = await seedPlanTask(actor, { text: '整理本周计划材料' }); // 无 dueAt → 规则模糊
  subscribe(actor, 'baseline');
  brakePolicy.resetSpeakJudgeStats();

  resetTransport();
  const result = await guardianTick({ actor, nowMs: NOW }); // 不注入 llm = 模型未启用（默认部署）
  const speak = requireSpeakSummary(result, label);
  assert.equal(result.ok, true, '❌ 守护 tick 应成功；实际=' + preview(result));
  assert.equal(
    result.sent.length,
    1,
    '❌ 兼容红线：模型未启用的默认部署必须保持既有发送行为（0ecfe72 会发这条；不得因接线改成一概不发）；实际=' + preview(result),
  );
  assert.equal(transport.calls.length, 1, '❌ 传输应被调用 1 次；实际=' + preview(transport.calls));
  assert.equal(speak.total, 1, '❌ 判定门仍必须被调用（规则轨免费，不得跳过判定）；实际=' + preview(speak));
  assert.equal(speak.baseline, 1, '❌ 模型未启用导致的规则模糊应计入 baseline（显式基线）；实际=' + preview(speak));
  assert.equal(speak.blocked, 0, '❌ 基线放行不得计入 blocked；实际=' + preview(speak));
  assert.equal(speak.failClosed, 0, '❌ 模型未启用 ≠ 模型失败（不得误计 failClosed）；实际=' + preview(speak));
  assert.equal(speak.allowed, 1, '❌ 基线放行计入 allowed；实际=' + preview(speak));

  const sent = result.sent[0];
  assert.ok(sent.speak && typeof sent.speak === 'object', '❌ 不静默发：基线放行的 sent 条目必须带显式判定状态；实际=' + preview(sent));
  assert.equal(sent.speak.judged, false, '❌ 基线放行时 judged 必须显式为 false（判定未形成决策）；实际=' + preview(sent.speak));
  assert.equal(sent.speak.baseline, true, '❌ 基线放行时必须显式 baseline:true；实际=' + preview(sent.speak));
  assert.equal(sent.speak.reason, 'speak_judge_unavailable', '❌ 基线原因必须显式为 speak_judge_unavailable；实际=' + preview(sent.speak));
});

// ============================================================================
// W-D3-6 判定门输入守卫
// ============================================================================
test('W-D3-6 判定门输入守卫（红）：非法输入/任务不存在 → 显式 ok:false，不抛', async () => {
  const gate = requireGate();
  const cases = [
    { label: '无参', args: undefined, code: 'invalid_input' },
    { label: '空 actor', args: { actor: '  ', taskId: 'x' }, code: 'invalid_input' },
    { label: '空 taskId', args: { actor: 'wire-d3-guard', taskId: '' }, code: 'invalid_input' },
    { label: '非字符串 taskId', args: { actor: 'wire-d3-guard', taskId: 123 }, code: 'invalid_input' },
  ];
  for (const scenario of cases) {
    let result;
    try {
      result = await gate(scenario.args);
    } catch (error) {
      assert.fail('❌ judgeSpeakForSend 不得抛异常（' + scenario.label + '）：' + firstLine(error));
    }
    assert.ok(result && typeof result === 'object', '❌ ' + scenario.label + '：必须返回显式结果对象；实际=' + preview(result));
    assert.equal(result.ok, false, '❌ ' + scenario.label + '：必须显式 ok:false；实际=' + preview(result));
    assert.equal(result.code, scenario.code, '❌ ' + scenario.label + '：code 应为 ' + scenario.code + '；实际=' + preview(result));
  }
  const missing = await gate({ actor: 'wire-d3-guard', taskId: 'task-not-exist' });
  assert.ok(missing && typeof missing === 'object', '❌ 任务不存在：必须返回显式结果；实际=' + preview(missing));
  assert.equal(missing.ok, false, '❌ 任务不存在：必须显式 ok:false（不得当成 speak:true）；实际=' + preview(missing));
  assert.equal(missing.code, 'candidate_ineligible', '❌ 任务不存在：code 应为 candidate_ineligible；实际=' + preview(missing));
});

// ============================================================================
// W-D3-7 手动推送端点：静态接线
// ============================================================================
test('W-D3-7 手动推送端点静态接线（红）：候选循环内、pushService.deliver 之前 await judgeSpeakForSend', async () => {
  const file = path.join(ROOT, 'app', 'api', 'tomorrow', 'push', 'route.js');
  const source = fs.readFileSync(file, 'utf8');
  assert.match(
    source,
    /judgeSpeakForSend/,
    '❌ 待接线（D3 生产接线）：app/api/tomorrow/push/route.js 的 send 分支必须在发送前调用判定门 judgeSpeakForSend' +
      '（契约 3：判定被调用 → speak:false/模型失败不得发送，响应带判定原因）。',
  );
  const loopStart = source.indexOf('for (const entry of candidates.entries)');
  // 手动推送里 dry-run 分支也可能先出现一次 deliver；只认候选循环内的发送点。
  const deliverIndex = source.indexOf('pushService.deliver(', loopStart);
  assert.ok(
    loopStart >= 0 && deliverIndex > loopStart,
    '夹具错误（非功能缺失）：手动推送候选循环结构变化，无法核对"发送前判定"位置，请人工复核契约 3。',
  );
  const gateIndex = source.indexOf('judgeSpeakForSend(', loopStart);
  assert.ok(
    gateIndex > loopStart && gateIndex < deliverIndex,
    '❌ 待接线：judgeSpeakForSend 必须在候选循环内、pushService.deliver 之前调用（发送前判定）；' +
      '位置 loop=' + loopStart + ' gate=' + gateIndex + ' deliver=' + deliverIndex,
  );
  assert.match(
    source.slice(loopStart, gateIndex),
    /await/,
    '❌ 待接线：判定门是异步的，手动推送循环必须在 deliver 前 await judgeSpeakForSend（否则并发下判定不生效）。',
  );
});

// ============================================================================
// W-D3-8 手动推送端点：动态响应（真实 Next handler + 登录会话 + 隔离 SQLite）
// ============================================================================
const ORIGIN = 'http://127.0.0.1:3912';
async function loginAccount(username, password) {
  const request = new Request(ORIGIN + '/api/tomorrow/authn/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch', origin: ORIGIN },
    body: JSON.stringify({ username, password }),
  });
  const response = await loginRoute.POST(request);
  const raw = await response.text();
  assert.equal(response.status, 200, '夹具错误：登录失败 ' + raw);
  const cookie = String(response.headers.get('set-cookie') || '').split(';', 1)[0];
  assert.ok(cookie.startsWith('tomorrow_session='), '夹具错误：登录未回会话 cookie ' + raw);
  return cookie;
}
async function sendPush(cookie) {
  const request = new Request(ORIGIN + '/api/tomorrow/push', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json', 'x-requested-with': 'fetch', origin: ORIGIN },
    body: JSON.stringify({ action: 'send' }),
  });
  const response = await pushRoute.POST(request);
  const raw = await response.text();
  let json = null;
  try { json = JSON.parse(raw); } catch (_) { /* 非 JSON */ }
  return { status: response.status, raw, body: json };
}

test('W-D3-8 手动推送响应（红）：到期任务规则放行 + 模糊任务显式基线，响应带判定摘要', async () => {
  requireGate();
  const created = await provisionAccount({ username: 'wire-d3-push', password: 'wire-d3-fixture-passphrase' });
  assert.equal(created.ok, true, '夹具错误：provisionAccount 失败 ' + preview(created));
  const actor = created.ownerId;
  const cookie = await loginAccount('wire-d3-push', 'wire-d3-fixture-passphrase');

  const dueTask = await seedPlanTask(actor, { text: '到点提醒整理会议纪要', dueAt: NOW - 60_000 });
  const fuzzyTask = await seedPlanTask(actor, { text: '整理本周计划材料' }); // 无 dueAt → 规则模糊
  subscribe(actor, 'manual');
  resetTransport();

  const send = await sendPush(cookie);
  assert.equal(send.status, 200, '❌ 手动推送应 200（判定 blocked 也是业务跳过而非 5xx）；实际=' + send.raw.slice(0, 500));
  const body = send.body;
  assert.ok(body && typeof body === 'object', '夹具错误：手动推送响应非 JSON ' + send.raw.slice(0, 500));
  const speak = requireSpeakSummary(body, '手动推送');
  assert.equal(Array.isArray(body.sent) ? body.sent.length : -1, 2, '❌ 两条合格候选都应放行发送；实际=' + preview(body.sent));
  assert.equal(transport.calls.length, 2, '❌ 传输应被调用 2 次；实际=' + preview(transport.calls));
  assert.equal(speak.total, 2, '❌ 手动推送也必须对每个候选调用判定门（speak.total=2）；实际=' + preview(speak));
  assert.equal(speak.allowed, 2, '❌ 两条都放行（allow）；实际=' + preview(speak));
  assert.equal(speak.blocked, 0, '❌ 不应有 blocked；实际=' + preview(speak));
  assert.equal(speak.baseline, 1, '❌ 模糊候选在默认无模型部署应显式基线放行（baseline=1）；实际=' + preview(speak));
  assert.equal(speak.failClosed, 0, '❌ 无模型失败；实际=' + preview(speak));

  const dueSent = body.sent.find((entry) => entry && entry.taskId === dueTask);
  assert.ok(dueSent, '❌ 到期任务应出现在 sent；实际=' + preview(body.sent));
  assert.equal(dueSent.speak && dueSent.speak.basis, 'rule', '❌ 到期任务应走规则轨 basis=rule；实际=' + preview(dueSent));
  assert.equal(dueSent.speak.judged, true, '❌ 规则轨 judged 应为 true；实际=' + preview(dueSent.speak));

  const fuzzySent = body.sent.find((entry) => entry && entry.taskId === fuzzyTask);
  assert.ok(fuzzySent, '❌ 模糊任务应显式基线放行（兼容现状）；实际=' + preview(body.sent));
  assert.ok(fuzzySent.speak && typeof fuzzySent.speak === 'object', '❌ 不静默发：基线放行条目必须带显式判定状态；实际=' + preview(fuzzySent));
  assert.equal(fuzzySent.speak.judged, false, '❌ 基线放行 judged 必须为 false；实际=' + preview(fuzzySent.speak));
  assert.equal(fuzzySent.speak.baseline, true, '❌ 基线放行必须显式 baseline:true；实际=' + preview(fuzzySent.speak));
  assert.equal(fuzzySent.speak.reason, 'speak_judge_unavailable', '❌ 基线原因必须显式为 speak_judge_unavailable；实际=' + preview(fuzzySent.speak));
});

// ============================================================================
// W-D3-9 回归护栏（现在应绿）：既有刹车/候选/无订阅分支不变
// ============================================================================
test('W-D3-9 回归护栏（现在应绿）：无订阅早退与被刹车候选只进 held，语义不变', async () => {
  const bare = 'wire-d3-regress-bare';
  const early = await guardianTick({ actor: bare, nowMs: NOW });
  assert.equal(early.ok, true, '❌ 无订阅应是成功早退，不是故障；实际=' + preview(early));
  assert.equal(early.skipped, 'no_subscriptions', '❌ 无订阅分支 skipped 语义不得改变；实际=' + preview(early));

  const muted = 'wire-d3-regress-muted';
  const taskId = await seedPlanTask(muted, { text: '整理不该被打扰的内容' });
  const saved = defaultFeedbackStore().setTaskState({ actor: muted, taskId, state: 'muted' });
  assert.equal(saved.ok, true, '夹具错误：写入 muted 任务状态失败 ' + preview(saved));
  const listed = readPushCandidates({ actor: muted, now: NOW });
  assert.equal(listed.ok, true, '❌ readPushCandidates 应成功；实际=' + preview(listed));
  assert.equal(listed.entries.length, 0, '❌ 被刹车候选不得进入发送候选（既有刹车语义）；实际=' + preview(listed.entries));
  assert.equal(listed.held.length, 1, '❌ 被刹车候选必须留在 held（可查可改，不静默丢）；实际=' + preview(listed.held));
  assert.equal(listed.held[0].hold, true, '❌ held 记录必须显式 hold:true；实际=' + preview(listed.held[0]));
  assert.equal(listed.held[0].code, 'user_muted', '❌ held 记录 code 必须为 user_muted；实际=' + preview(listed.held[0]));
  assert.equal(typeof listed.held[0].reason, 'string', '❌ held 记录必须带可读理由；实际=' + preview(listed.held[0]));
});
