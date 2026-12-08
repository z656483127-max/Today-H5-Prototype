// ds-batch3-timing.test.mjs —— 批次 3 反例（TDD 红灯）：T3.3 反馈 timing 轴（Today D7b 三维正交补全）
// 基线：2787d13（全量 1493 绿；批次 1/2 的 12 组冻结反例全绿）。
// 用途：TDD 红灯——现在应失败（反馈记录级 timing 轴未接线；属「缺功能/半实现」，不是夹具/语法错误）；
//       Codex 按本文件头契约接线后，同一命令应转绿。本文件只冻结验收口径，不改产品代码、不改 package.json。
//
// 【目标行为（Today D7b · 三维正交决策反馈）】
//   helpfulness（有没有用）/ factualAccuracy（事实对不对）/ timing（时机合不合）三轴正交：
//   每条反馈可独立表达任一轴，也可同时表达多轴，互不覆盖；三轴合起来才不被单一指标劫持。
//
// 【现状（只读确认 @2787d13）——为什么本文件现在应红/部分红】
//   · 统一反馈模型（FEEDBACK_KINDS = not_interested / dismiss / rating / reaction）的记录只有
//     rating（up/down 两档）+ reasons（原因）等字段——「两档 + 原因」；
//   · M07 已有「聚合计数」层：POST body.quality = {helpfulness, accuracy, timing} **三维齐全**时
//     qualityLogs 各桶 +1（feedback.js / feedback.test.mjs FB7/FB8：helpfulness yes/half/no、
//     accuracy ok/wrong、timing good/bad）。但它 a) 必须三维同时给（缺一维 → 400，无法只表达 timing）、
//     b) 只落聚合计数、不落反馈记录本身——读回拿不到「这条反馈的 timing」。记录级三轴（本文件验收对象）仍缺。
//   · 因此 POST body 的顶层 timing / helpfulness / factualAccuracy 目前被路由**静默忽略**：
//     200 仍成功、记录无该字段（a/b/e 组红），非法值同样被静默接受（c 组红）。
//   · 旧客户端兼容（d 组）与 M07 回归护栏（f 组）现在已是绿的——属「部分通过」，接线后必须保持绿。
//
// 【与既有 M07 的边界（本文件冻结；Codex 接线不得越界）】
//   · 本文件只冻结「反馈记录级」三轴：写入 / 读回 / 校验 / 与既有字段正交；
//   · M07 聚合计数层（body.quality 三维齐全 → qualityLogs 计数；validQuality 严格语义；
//     QUALITY_DIMENSIONS 词表）行为必须保持原样（f 组护栏）——不得为了新轴把它改成「部分接受」，
//     也不得删除/改名既有导出；
//   · 本文件不要求记录级轴与 M07 聚合计数互相映射（映射口径未定，留给后续批次；不得伪造）。
//
// 【冻结契约（Codex 按此接线；本文件是 T3.3 timing 轴的唯一验收口径）】
// 0) 常量 / 单一真源（缺任一 → 契约未接线）：
//    server/tomorrow/feedback.js 新增导出（ESM）：
//      FEEDBACK_AXES = Object.freeze({
//        helpfulness:     Object.freeze(['yes', 'partial', 'no']),               // D7b：helpfulness 3 档
//        factualAccuracy: Object.freeze(['correct', 'incorrect']),               // D7b：factualAccuracy 2 档
//        timing:          Object.freeze(['too_early', 'too_late', 'right_time']), // 时机合不合（3 位）
//      })
//    既有导出 FEEDBACK_KINDS / QUALITY_DIMENSIONS / validQuality 语义与词表保持不变（f 组）。
//    反馈记录 additive 扩展：可选字段 helpfulness / factualAccuracy / timing（仅在提供时出现，值原样落盘）。
//
// 1) 写入（POST /api/tomorrow/feedback，body 顶层可选项，三轴互相独立、任意子集）：
//      helpfulness     ∈ FEEDBACK_AXES.helpfulness       （'yes' | 'partial' | 'no'）
//      factualAccuracy ∈ FEEDBACK_AXES.factualAccuracy   （'correct' | 'incorrect'）
//      timing          ∈ FEEDBACK_AXES.timing            （'too_early' | 'too_late' | 'right_time'）
//    轴字段与既有字段正交：可与 kind / rating / reasons / reasonCode / qualityTags / quality 等同时出现，互不覆盖；
//    轴校验与 kind 解耦（任何合法 kind 都可带轴）；既有锚点/校验规则不变（taskId / theme / msgId 至少一个；
//    taskId 必须真实存在；kind=rating 必须 rating up/down；reasonCode 仍只允许 dismiss/not_interested + 12 码）。
//
// 2) 成功读回（三处一致，任一不一致即契约未接线）：
//    · POST 200 → { object:'feedback', feedback:{ ...既有字段, 仅提供的轴字段 }, created:true }；
//    · 磁盘 TOMORROW_STATE_PATH JSON → feedbacks[] 对应记录含同样轴字段（原样，不守 label、不写 null）；
//    · GET /api/tomorrow/feed 卡片 feedbackItems[]（卡片反馈读口）→ 对应条目 additive 给出轴字段，
//      既有 { id, kind, reasonCode?, reasonLabel? } 形状不变（轴字段仅在存在时出现）。
//
// 3) 校验 fail-closed：任一所提供轴值非法（未知值 / 大小写变体 / 首尾空白 / 空串 / 非字符串 / 显式 null /
//    数组 / 对象）→ 400 { ok:false, object:'error', code:'demo.invalid_input', message } 且无 feedbackId；
//    整条请求原子拒绝：不落反馈记录、不留 pendingFeedbacks、Feed 不新增条目、不写 qualityLogs；
//    同一请求里合法的其他轴也不得半存（不得只存「除非法轴外」的轴）。
//
// 4) 正交（三轴互不覆盖）：同一条反馈可同时表达任意组合；每轴独立保留；
//    写一个轴绝不覆盖 / 默认填充 / 删除另一个轴；不同反馈各存各的，互不串写。
//
// 5) 兼容（旧客户端）：完全不带轴字段 → 200，且读回**不含** helpfulness / factualAccuracy / timing 键
//    （不得写成 null / 空串）；既有 rating / reasons / reasonCode / reaction 与 M07 quality 反馈行为全部不变。
//
// 6) 撤回：带轴字段的反馈与既有反馈一样可按 feedbackId DELETE 撤回（撤回后磁盘 / Feed 均不再出现）。
//
// 【反例断言（≥4；本文件冻结 0 + a–f 共 7 组）】
//   0) 契约存在性：FEEDBACK_AXES 三轴枚举冻结、顺序/取值与 D7b 冻结口径一致；既有导出未被改写。
//   a) 带 timing 的反馈 → 200 且三处读回含 timing（POST 响应 / 磁盘 / Feed feedbackItems；
//      卡片反馈 kind=dismiss 与消息反馈 kind=rating 都可带；与 reasonCode 共存不覆盖）。
//   b) 同一反馈可同时表达 helpfulness + timing（不互相覆盖；只写一轴时其他轴不得被默认填充/覆盖；
//      另一条反馈写另一轴不得回写改到本条记录）。
//   c) 非法 timing 值 → 400 且原子不落库（不静默接受；与其他轴同时给也整条拒绝、不半存）。
//   d) 不带轴字段的旧客户端仍 200，读回不含三轴键（不写成 null/空串；Feed feedbackItems 旧形状不变）。
//   e) 三轴正交补全：helpfulness + factualAccuracy + timing 同一条可共存、各轴独立；
//      非法任一轴整条拒绝；轴与 rating / reasons / reasonCode 共存不覆盖。
//   f) 回归护栏（现在应为绿）：M07 qualityLogs 三维计数与 validQuality / QUALITY_DIMENSIONS 词表不变；
//      body.quality 缺维不得计分（M07 严格计数语义不变；其状态码沿用既有实现，本轮不冻结/不改）；
//      cardFeedbackItem 对无轴记录仍返回旧形状；带轴反馈可按条撤回。
//
// 现状预测（2787d13）：0/a/b/c/e 红（缺记录级轴与校验），d/f 绿（兼容与 M07 未变）→ 部分红。
// 运行（仓库根）：node --test server/tomorrow/ds-batch3-timing.test.mjs
// 接绿要求（Codex）：实现后把本文件挂进 package.json 的 test:p5 列表（本文件不改 package.json）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-b3-timing-'));

// ---- 隔离环境：必须在动态 import 产品模块之前设置（store/sqlite 在模块加载期读环境）----
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_SCENE_PATH = path.join(dir, 'scene-state.json');
process.env.P5_SESSION_SECRET = 'ds-b3-timing-session-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_AUTHN_ENABLED = '0'; // 演示单 owner 边界（非账号模式）；显式覆盖宿主环境
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.RATE_LIMIT_MAX; // 默认 120/分钟；本文件写次数远低于阈值
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
// server/store/sqlite.js 的迁移/夹具目录按 process.cwd() 解析：要求从仓库根执行 node --test
if (process.cwd() !== ROOT) process.chdir(ROOT);

// 产品代码用 Next 别名/裸包名 import：测试侧注册解析钩子，直调 route handler（同 routes-core / ds-batch1 夹具）
if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') {
        return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      }
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) {
          if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        }
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

// ---- 触发迁移（tomorrow_events / tomorrow_projections 等；POST 反馈的投影需要）----
const { ensureSqlite } = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'sqlite.js')).href);
ensureSqlite();

const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const store = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'index.js')).href);
const F = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'feedback.js')).href);
const { CARD_FEEDBACK_REASONS, cardFeedbackItem } = await import('./cardFeedbackReasons.js');
const route = async (p) => import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', ...p.split('/'), 'route.js')).href);
const feedRoute = await route('feed');
const feedbackRoute = await route('feedback');
const feedbackIdRoute = await route('feedback/[id]');

const ACTOR = 'demo-operator';
const TOKEN = auth.issueSession(ACTOR);
assert.ok(TOKEN, '夹具：P5_SESSION_SECRET 已配置，应能签发会话');
const stateFile = path.join(dir, 'tomorrow-state.json');

// ---------------- 夹具 helpers ----------------
const preview = (value) => {
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > 300 ? text.slice(0, 300) + '…' : text;
  } catch (_) {
    return String(value);
  }
};

const mk = (method, url, { body, token = TOKEN } = {}) => new Request('http://local' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
  body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
});
const call = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });

const postFeedback = async (body, token = TOKEN) =>
  call(await feedbackRoute.POST(mk('POST', '/api/tomorrow/feedback', { body, token })));
const revokeFeedback = async (feedbackId, token = TOKEN) => {
  const id = String(feedbackId);
  return call(await feedbackIdRoute.DELETE(
    mk('DELETE', '/api/tomorrow/feedback/' + encodeURIComponent(id), { token }),
    { params: Promise.resolve({ id }) },
  ));
};
const readState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const readRecord = (feedbackId) => (readState().feedbacks || []).find((f) => f.feedbackId === feedbackId) || null;

const getFeed = async (token = TOKEN) => {
  const r = await call(await feedRoute.GET(mk('GET', '/api/tomorrow/feed', { token })));
  assert.equal(r.status, 200, '夹具：GET /api/tomorrow/feed 应 200，实际=' + preview(r.body));
  return r.body;
};
const getCard = async (taskId) => {
  const feed = await getFeed();
  const card = (Array.isArray(feed.items) ? feed.items : []).find((it) => it.id === taskId);
  assert.ok(card, '夹具：Feed 应包含卡片 ' + taskId + '（实际 cards=' + (feed.items || []).map((i) => i.id).join(',') + '）');
  return card;
};

// 建一张最小可进 Feed 的已完成计划卡（只造数据、不测计划执行链；同 routes-core / ds-batch1 夹具）
let taskSeq = 0;
const seedTask = (text) => {
  const id = 'plan-ds-b3-timing-' + (++taskSeq);
  store.store.tasks.create({
    id, name: text, description: text, status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'],
  });
  const claimed = store.store.tasks.claimQueued({ taskId: id, now: Date.now(), leaseMs: 60_000, workerId: 'ds-b3-timing' });
  assert.ok(claimed, '夹具：任务应可被领取（' + id + '）');
  const finished = store.store.tasks.finishRun({
    taskId: id,
    leaseToken: claimed.lease_token,
    status: 'succeeded',
    result: {
      title: text, items: [{ what: text }], uncertainties: [],
      evidence: { sourceText: text, quotes: [text], refs: ['item:0'] },
      runId: 'run-ds-b3-timing', sourceText: text,
    },
    now: Date.now(),
  });
  assert.ok(finished.ok, '夹具：任务应落成 succeeded（' + id + '）');
  return id;
};

const AXES = ['helpfulness', 'factualAccuracy', 'timing'];
const ZERO_COUNTS = {
  helpfulness: { yes: 0, half: 0, no: 0 },
  accuracy: { ok: 0, wrong: 0 },
  timing: { good: 0, bad: 0 },
};
const qualityCounts = () => {
  const logs = readState().qualityLogs?.[ACTOR];
  if (!logs || typeof logs !== 'object') return JSON.parse(JSON.stringify(ZERO_COUNTS));
  return {
    helpfulness: { ...ZERO_COUNTS.helpfulness, ...(logs.helpfulness || {}) },
    accuracy: { ...ZERO_COUNTS.accuracy, ...(logs.accuracy || {}) },
    timing: { ...ZERO_COUNTS.timing, ...(logs.timing || {}) },
  };
};
// 断言读回对象不含任一轴键（旧客户端兼容：不得写成 null/空串）
const assertNoAxisKeys = (obj, label) => {
  for (const axis of AXES) {
    assert.equal(Object.hasOwn(obj, axis), false,
      label + '：不得出现轴字段 ' + axis + '（旧客户端省略 = 不写 null/空串）。实际=' + preview(obj[axis]));
  }
};
// 只取轴字段，便于精确比较（值必须原样，不得归一/改写）
const pickedAxes = (obj) => {
  const out = {};
  for (const axis of AXES) if (Object.hasOwn(obj, axis)) out[axis] = obj[axis];
  return out;
};

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch (_) { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

// ==================================================================================
// 0) 契约存在性：三轴枚举单一真源（FEEDBACK_AXES）冻结，既有导出未被改写
// ==================================================================================
test('T3.3-0 契约存在性：FEEDBACK_AXES 三轴枚举冻结（D7b 冻结口径），既有导出不变', () => {
  assert.ok(F.FEEDBACK_AXES !== undefined,
    '❌ 待接线：server/tomorrow/feedback.js 缺少导出 FEEDBACK_AXES（三轴枚举单一真源，契约见本文件头 0)。' +
    ' 实际导出=' + JSON.stringify(Object.keys(F)));
  const axes = F.FEEDBACK_AXES;
  assert.deepEqual(pickedAxes(axes), {
    helpfulness: ['yes', 'partial', 'no'],
    factualAccuracy: ['correct', 'incorrect'],
    timing: ['too_early', 'too_late', 'right_time'],
  }, 'FEEDBACK_AXES 三轴枚举/顺序必须与 D7b 冻结口径一致（helpfulness 3 档 / factualAccuracy 2 档 / timing 3 位），实际=' + preview(axes));
  assert.ok(Object.isFrozen(axes), 'FEEDBACK_AXES 必须冻结（运行时不得被聚合写入污染）');
  for (const axis of AXES) {
    assert.ok(Array.isArray(axes[axis]), 'FEEDBACK_AXES.' + axis + ' 必须是数组，实际=' + preview(axes[axis]));
    assert.ok(Object.isFrozen(axes[axis]), 'FEEDBACK_AXES.' + axis + ' 必须冻结（枚举是验收口径，不是可变数据）');
    assert.equal(new Set(axes[axis]).size, axes[axis].length, 'FEEDBACK_AXES.' + axis + ' 取值不得重复');
  }
  // 既有导出不得被本轴改写（f 组回归护栏的静态部分；只锁取值，不新增冻结要求）
  assert.deepEqual(Object.keys(axes).sort(), ['factualAccuracy', 'helpfulness', 'timing'],
    'FEEDBACK_AXES 必须恰好三轴（不得塞入第四轴/别名），实际=' + preview(Object.keys(axes)));
  assert.deepEqual([...F.FEEDBACK_KINDS], ['not_interested', 'dismiss', 'rating', 'reaction'], '既有 FEEDBACK_KINDS 不得被改动（统一反馈模型契约）');
  assert.deepEqual(F.QUALITY_DIMENSIONS, {
    helpfulness: ['yes', 'half', 'no'],
    accuracy: ['ok', 'wrong'],
    timing: ['good', 'bad'],
  }, 'M07 QUALITY_DIMENSIONS 词表不得被记录级轴改写（两个词表：记录级 D7b 轴 vs 聚合计数词表，见文件头边界）');
  assert.equal(typeof F.validQuality, 'function', '既有 validQuality 必须仍导出（M07 严格校验语义不变）');
});

// ==================================================================================
// a) 带 timing 的反馈 → 200 且三处读回含 timing（POST 响应 / 磁盘 / Feed feedbackItems）
// ==================================================================================
test('T3.3-a 带 timing 的反馈 → 200，且读回记录含 timing（三处一致、与 reasonCode 共存）', async () => {
  const taskId = seedTask('核对反馈时机轴');

  // 卡片反馈（dismiss）+ 原因码 + timing：三轴与原因轴正交，互不覆盖
  const card = await postFeedback({ taskId, kind: 'dismiss', reasonCode: 'incorrect', timing: 'too_late' });
  assert.equal(card.status, 200, '带 timing 的合法反馈应 200，实际=' + preview(card.body));
  assert.equal(card.body.object, 'feedback');
  assert.equal(card.body.created, true);
  assert.equal(card.body.feedback.timing, 'too_late',
    '❌ 待接线：POST 响应 feedback.timing 必须原样读回（当前被静默忽略），实际=' + preview(card.body.feedback));
  assert.equal(card.body.feedback.reasonCode, 'incorrect', 'timing 与既有原因码必须共存（正交，不互相覆盖）');

  const cardId = card.body.feedback.feedbackId;
  const cardRecord = readRecord(cardId);
  assert.ok(cardRecord, '夹具：反馈记录应已落盘');
  assert.equal(cardRecord.timing, 'too_late', '磁盘反馈记录必须持久化 timing（原样，不写 null/空串）');
  assert.equal(cardRecord.reasonCode, 'incorrect', '磁盘记录必须同时保留原因码（不互相覆盖）');

  // Feed 卡片反馈读口：feedbackItems additive 给出 timing，旧字段形状不破坏
  const feedCard = await getCard(taskId);
  const feedItem = (feedCard.feedbackItems || []).find((it) => it.id === cardId);
  assert.ok(feedItem, '夹具：Feed 卡片 feedbackItems 应含该条反馈，实际=' + preview(feedCard.feedbackItems));
  assert.equal(feedItem.timing, 'too_late',
    '❌ 待接线：Feed 卡片 feedbackItems 必须 additive 读回 timing（当前读回=' + preview(feedItem) + '）');
  assert.equal(feedItem.kind, 'dismiss', 'Feed 条目既有 kind 字段不变');
  assert.equal(feedItem.reasonCode, 'incorrect', 'Feed 条目既有 reasonCode 字段不变');
  assert.equal(feedItem.reasonLabel, CARD_FEEDBACK_REASONS.incorrect, 'Feed 条目既有 reasonLabel 字段不变');

  // 消息反馈（rating）+ timing：与两档 rating / reasons 共存
  const message = await postFeedback({ taskId, kind: 'rating', rating: 'up', reasons: ['bug'], timing: 'too_early' });
  assert.equal(message.status, 200, 'rating 反馈带 timing 应 200，实际=' + preview(message.body));
  assert.equal(message.body.feedback.timing, 'too_early', 'rating 反馈同样必须读回 timing');
  assert.equal(message.body.feedback.rating, 'up', 'rating 两档语义不变（timing 不覆盖 rating）');
  assert.deepEqual(message.body.feedback.reasons, ['bug'], 'reasons 语义不变（timing 不覆盖原因）');
  assert.equal(readRecord(message.body.feedback.feedbackId).timing, 'too_early', 'rating 反馈的 timing 同样持久化');

  // 主题锚点（无 taskId）同样可带 timing：轴不改变既有锚点规则
  const themed = await postFeedback({ theme: 'ds-b3-timing-topic', kind: 'dismiss', timing: 'right_time' });
  assert.equal(themed.status, 200, '主题锚点反馈带 timing 应 200，实际=' + preview(themed.body));
  assert.equal(themed.body.feedback.timing, 'right_time', '主题锚点反馈同样必须读回 timing');
  assert.equal(readRecord(themed.body.feedback.feedbackId).timing, 'right_time', '主题锚点记录的 timing 必须持久化');
});

// ==================================================================================
// b) 同一反馈可同时表达 helpfulness + timing（不互相覆盖；单轴不填充其他轴）
// ==================================================================================
test('T3.3-b 同一反馈同时表达 helpfulness + timing（互不覆盖、不默认填充、不串写）', async () => {
  const taskId = seedTask('双轴共存');

  // 同一条反馈：rating（既有两档）+ reasons + helpfulness + timing 全部共存
  const both = await postFeedback({
    taskId, kind: 'rating', rating: 'down', reasons: ['unsupported_fact'],
    helpfulness: 'no', timing: 'too_early',
  });
  assert.equal(both.status, 200, '双轴反馈应 200，实际=' + preview(both.body));
  const bothFb = both.body.feedback;
  assert.equal(bothFb.helpfulness, 'no',
    '❌ 待接线：同一条反馈必须可表达 helpfulness（当前被静默忽略），实际=' + preview(bothFb));
  assert.equal(bothFb.timing, 'too_early', '❌ 待接线：同一条反馈必须可同时表达 timing，实际=' + preview(bothFb));
  assert.equal(bothFb.rating, 'down', '既有 rating 两档必须保留（轴不覆盖既有字段）');
  assert.deepEqual(bothFb.reasons, ['unsupported_fact'], '既有 reasons 必须保留（轴不覆盖原因）');
  const bothRec = readRecord(bothFb.feedbackId);
  assert.deepEqual(pickedAxes(bothRec), { helpfulness: 'no', timing: 'too_early' },
    '磁盘记录必须同时保留两轴且值原样（不互相覆盖），实际=' + preview(pickedAxes(bothRec)));

  // 只写 helpfulness：不得默认填充 timing / factualAccuracy
  const onlyHelpfulness = await postFeedback({ taskId, kind: 'rating', rating: 'up', helpfulness: 'partial' });
  assert.equal(onlyHelpfulness.status, 200);
  assert.equal(onlyHelpfulness.body.feedback.helpfulness, 'partial', '只写 helpfulness 时该轴必须读回');
  assert.equal(Object.hasOwn(onlyHelpfulness.body.feedback, 'timing'), false, '只写 helpfulness 不得默认填充 timing（正交）');
  assert.equal(Object.hasOwn(onlyHelpfulness.body.feedback, 'factualAccuracy'), false, '只写 helpfulness 不得默认填充 factualAccuracy（正交）');

  // 只写 timing：不得默认填充 helpfulness / factualAccuracy
  const onlyTiming = await postFeedback({ taskId, kind: 'rating', rating: 'up', timing: 'right_time' });
  assert.equal(onlyTiming.status, 200);
  assert.equal(onlyTiming.body.feedback.timing, 'right_time', '只写 timing 时该轴必须读回');
  assert.equal(Object.hasOwn(onlyTiming.body.feedback, 'helpfulness'), false, '只写 timing 不得默认填充 helpfulness（正交）');
  assert.equal(Object.hasOwn(onlyTiming.body.feedback, 'factualAccuracy'), false, '只写 timing 不得默认填充 factualAccuracy（正交）');

  // 后写的另一条反馈不得回写/删除前面那条记录的轴（记录间不串写）
  const bothAgain = readRecord(bothFb.feedbackId);
  assert.deepEqual(pickedAxes(bothAgain), { helpfulness: 'no', timing: 'too_early' },
    '写入其他反馈后，先前记录的两轴必须原样保留（互不覆盖、互不串写）');
});

// ==================================================================================
// c) 非法 timing 值 → 400 且原子不落库（不静默接受、不半存）
// ==================================================================================
test('T3.3-c 非法 timing 值 → 400（demo.invalid_input），原子拒绝：不落记录/不留 pending/不新增 Feed', async () => {
  const taskId = seedTask('非法时机值');

  // 基线：先落一条合法反馈，证明写入路径正常（也用于对比「拒绝不得新增」）
  const baseline = await postFeedback({ taskId, kind: 'dismiss', timing: 'too_late' });
  assert.equal(baseline.status, 200, '夹具：基线合法 timing 应 200（若此处红 = a 组未接线，先修 a），实际=' + preview(baseline.body));
  const baselineState = readState();
  const baselineFeedItems = (await getCard(taskId)).feedbackItems.length;

  const invalidCases = [
    ['未知值', 'maybe'],
    ['大小写变体', 'TOO_LATE'],
    ['首尾空白', 'too_late '],
    ['空串', ''],
    ['非字符串（数字）', 42],
    ['显式 null', null],
    ['数组', ['too_late']],
    ['对象', { value: 'too_late' }],
    ['相邻枚举拼写', 'too_lateish'],
  ];
  for (const [label, timing] of invalidCases) {
    const r = await postFeedback({ taskId, kind: 'dismiss', timing });
    assert.equal(r.status, 400,
      '❌ 待接线：非法 timing（' + label + '=' + preview(timing) + '）必须 400，不得静默接受；实际=' + preview(r.body));
    assert.equal(r.body?.ok, false, '非法 timing（' + label + '）响应必须 ok:false');
    assert.equal(r.body?.object, 'error', '非法 timing（' + label + '）响应必须是错误对象');
    assert.equal(r.body?.code, 'demo.invalid_input', '非法 timing（' + label + '）错误码应为 demo.invalid_input');
    assert.equal(r.body?.feedbackId, undefined, '非法 timing（' + label + '）不得留下 feedbackId 回执');
  }

  // 与其他合法轴同时出现时也必须整条拒绝（不得只存合法轴 = 半存）
  const mixed = await postFeedback({ taskId, kind: 'rating', rating: 'up', helpfulness: 'yes', timing: 'maybe' });
  assert.equal(mixed.status, 400, '合法的 helpfulness + 非法 timing 必须整条 400（不得半存），实际=' + preview(mixed.body));
  assert.equal(mixed.body?.code, 'demo.invalid_input');

  // 与既有 M07 quality 投票同时出现时同样整条拒绝：非法 timing 不得顺带写聚合计数（原子拒绝跨轴生效）
  const qualityBefore = qualityCounts();
  const mixedQuality = await postFeedback({
    taskId, kind: 'dismiss',
    quality: { helpfulness: 'yes', accuracy: 'ok', timing: 'good' },
    timing: 'maybe',
  });
  assert.equal(mixedQuality.status, 400, '非法 timing + 合法 quality 投票必须整条 400（不得先计分再拒绝），实际=' + preview(mixedQuality.body));
  assert.deepEqual(qualityCounts(), qualityBefore, '非法 timing 不得写 qualityLogs（跨轴原子拒绝）');

  // 原子性：记录数、pending、Feed 条目、qualityLogs 均不得因被拒写入变化
  const afterState = readState();
  assert.equal(afterState.feedbacks.length, baselineState.feedbacks.length, '非法 timing 不得新增反馈记录');
  assert.deepEqual(afterState.pendingFeedbacks ?? [], [], '非法 timing 不得留下 pending 反馈');
  assert.deepEqual(afterState.qualityLogs ?? {}, baselineState.qualityLogs ?? {}, '非法 timing 不得写 qualityLogs（聚合计数）');
  const afterFeedItems = (await getCard(taskId)).feedbackItems.length;
  assert.equal(afterFeedItems, baselineFeedItems, '非法 timing 不得让 Feed 新增反馈条目');
});

// ==================================================================================
// d) 兼容：不带轴字段的旧客户端仍 200，读回不含轴键（不写 null/空串）
// ==================================================================================
test('T3.3-d 旧客户端不带轴字段 → 200，读回不含三轴键（不写 null/空串、Feed 旧形状不变）', async () => {
  const taskId = seedTask('旧客户端兼容');

  // 旧客户端消息反馈：只有 rating + reasons
  const legacy = await postFeedback({ taskId, kind: 'rating', rating: 'up', reasons: ['bug'] });
  assert.equal(legacy.status, 200, '旧客户端（无轴字段）应 200，实际=' + preview(legacy.body));
  assert.equal(legacy.body.object, 'feedback');
  assert.equal(legacy.body.created, true);
  assertNoAxisKeys(legacy.body.feedback, '旧客户端 POST 响应 feedback');
  assert.equal(legacy.body.feedback.rating, 'up', '旧字段 rating 不变');
  assert.deepEqual(legacy.body.feedback.reasons, ['bug'], '旧字段 reasons 不变');
  const legacyRecord = readRecord(legacy.body.feedback.feedbackId);
  assert.ok(legacyRecord, '旧客户端反馈应落盘');
  assertNoAxisKeys(legacyRecord, '旧客户端磁盘记录');

  // 旧客户端卡片反馈：只有 kind + reasonCode → Feed feedbackItems 严格旧形状（不得新增轴键）
  const legacyCard = await postFeedback({ taskId, kind: 'dismiss', reasonCode: 'bug' });
  assert.equal(legacyCard.status, 200, '旧客户端卡片反馈应 200');
  const feedItem = (await getCard(taskId)).feedbackItems.find((it) => it.id === legacyCard.body.feedback.feedbackId);
  assert.ok(feedItem, 'Feed 应含旧客户端反馈条目');
  assert.deepEqual(feedItem, {
    id: legacyCard.body.feedback.feedbackId,
    kind: 'dismiss',
    reasonCode: 'bug',
    reasonLabel: CARD_FEEDBACK_REASONS.bug,
  }, '旧客户端读回必须保持既有 feedbackItems 形状（不新增 timing/helpfulness/factualAccuracy 键），实际=' + preview(feedItem));
});

// ==================================================================================
// e) 三轴正交补全：helpfulness + factualAccuracy + timing 同存、各轴独立、非法任一轴整条拒绝
// ==================================================================================
test('T3.3-e 三轴正交：helpfulness + factualAccuracy + timing 可共存，各轴独立且非法任一轴整条拒绝', async () => {
  const taskId = seedTask('三轴正交');

  const all = await postFeedback({
    taskId, kind: 'rating', rating: 'down', reasons: ['unsupported_fact'],
    helpfulness: 'partial', factualAccuracy: 'incorrect', timing: 'too_late',
  });
  assert.equal(all.status, 200, '三轴反馈应 200，实际=' + preview(all.body));
  assert.deepEqual(pickedAxes(all.body.feedback), {
    helpfulness: 'partial', factualAccuracy: 'incorrect', timing: 'too_late',
  }, '❌ 待接线：同一条反馈必须能同时表达三轴且值原样（当前被静默忽略），实际=' + preview(pickedAxes(all.body.feedback)));
  const allId = all.body.feedback.feedbackId;
  assert.deepEqual(pickedAxes(readRecord(allId)), {
    helpfulness: 'partial', factualAccuracy: 'incorrect', timing: 'too_late',
  }, '磁盘记录必须同时保留三轴且互不覆盖');

  // 各轴独立：只写 factualAccuracy 的另一条反馈，不得影响上一条记录的三轴
  const onlyFact = await postFeedback({ taskId, kind: 'dismiss', factualAccuracy: 'correct' });
  assert.equal(onlyFact.status, 200, '单轴 factualAccuracy 反馈应 200，实际=' + preview(onlyFact.body));
  assert.equal(onlyFact.body.feedback.factualAccuracy, 'correct', 'factualAccuracy 轴必须可独立表达');
  assert.equal(Object.hasOwn(onlyFact.body.feedback, 'timing'), false, '只写 factualAccuracy 不得填充 timing');
  assert.equal(Object.hasOwn(onlyFact.body.feedback, 'helpfulness'), false, '只写 factualAccuracy 不得填充 helpfulness');
  assert.deepEqual(pickedAxes(readRecord(allId)), {
    helpfulness: 'partial', factualAccuracy: 'incorrect', timing: 'too_late',
  }, '后续反馈写入不得改动先前记录的三轴（正交、不串写）');

  // 非法任一轴（这里 factualAccuracy）必须整条 400，合法轴不得半存
  const before = readState();
  const badFact = await postFeedback({ taskId, kind: 'rating', rating: 'up', helpfulness: 'yes', factualAccuracy: 'maybe' });
  assert.equal(badFact.status, 400,
    '❌ 待接线：非法 factualAccuracy 必须整条 400（不得静默接受/半存），实际=' + preview(badFact.body));
  assert.equal(badFact.body?.code, 'demo.invalid_input');
  assert.equal(readState().feedbacks.length, before.feedbacks.length, '非法轴不得新增反馈记录（原子拒绝）');
  assert.deepEqual(readState().pendingFeedbacks ?? [], [], '非法轴不得留下 pending 反馈');

  // 非法 helpfulness 同样 400（三轴同一校验口径）
  const badHelp = await postFeedback({ taskId, kind: 'rating', rating: 'up', helpfulness: 'half', timing: 'right_time' });
  assert.equal(badHelp.status, 400,
    '❌ 待接线：helpfulness 只接受 D7b 三档 yes/partial/no，half 属非法值必须 400；实际=' + preview(badHelp.body));
  assert.equal(badHelp.body?.code, 'demo.invalid_input');
});

// ==================================================================================
// f) 回归护栏（现在应为绿）：M07 三维聚合计数与既有严格校验/读回形状不被本轮改写
// ==================================================================================
test('T3.3-f 回归护栏：M07 qualityLogs 三维计数、validQuality 严格语义、旧反馈读回形状不变（应绿）', async () => {
  // 1) 既有 validQuality 严格语义（缺维/未知字段 → null）不得因「正交」被放松
  assert.equal(F.validQuality({ helpfulness: 'yes' }), null, 'validQuality 缺维仍必须 null（M07 严格语义不变）');
  assert.equal(F.validQuality({ helpfulness: 'yes', accuracy: 'ok' }), null, 'validQuality 缺 timing 仍必须 null');
  assert.equal(F.validQuality({ helpfulness: 'yes', accuracy: 'ok', timing: 'good', extra: 1 }), null, 'validQuality 未知字段仍 null');
  assert.deepEqual(F.validQuality({ helpfulness: 'yes', accuracy: 'ok', timing: 'good' }),
    { helpfulness: 'yes', accuracy: 'ok', timing: 'good' }, 'validQuality 合法三维仍返回归一对象');

  // 2) 既有 body.quality 全三维投票：200 + qualityLogs 三维各 +1（记录级轴不得改动这条链路）
  const taskId = seedTask('M07 回归');
  const before = qualityCounts();
  const voted = await postFeedback({ taskId, kind: 'dismiss', quality: { helpfulness: 'yes', accuracy: 'ok', timing: 'good' } });
  assert.equal(voted.status, 200, '既有 body.quality 全三维投票应 200，实际=' + preview(voted.body));
  assert.deepEqual(pickedAxes(voted.body.feedback), {}, '既有 quality 投票不得把聚合词表写进记录级轴字段（两个词表分离）');
  const after = qualityCounts();
  assert.equal(after.helpfulness.yes - before.helpfulness.yes, 1, 'helpfulness.yes 计数应 +1');
  assert.equal(after.accuracy.ok - before.accuracy.ok, 1, 'accuracy.ok 计数应 +1');
  assert.equal(after.timing.good - before.timing.good, 1, 'timing.good 计数应 +1');
  assert.deepEqual(after, voted.body.qualityCounts, 'POST 响应 qualityCounts 必须与磁盘聚合计数一致');

  // 3) 既有 body.quality 缺维不得计分（M07 严格计数语义不变；其状态码沿用既有实现，
  //    当前实现为「静默忽略 → 200 不计数」，本文件不冻结其状态码、也不要求把它改成部分接受）
  const partialBefore = qualityCounts();
  const partialQuality = await postFeedback({ taskId, kind: 'dismiss', quality: { helpfulness: 'yes' } });
  assert.ok([200, 400].includes(partialQuality.status), 'body.quality 缺维走既有实现（200 或 400），实际=' + preview(partialQuality.body));
  assert.deepEqual(qualityCounts(), partialBefore, 'body.quality 缺维不得让任何维计数变化（M07 严格计数语义不变）');

  // 4) cardFeedbackItem 对无轴记录仍返回旧形状（读侧 additive 不得给旧记录补默认轴）
  assert.deepEqual(cardFeedbackItem({ feedbackId: 'fb-ds-b3-x', kind: 'dismiss' }), { id: 'fb-ds-b3-x', kind: 'dismiss' },
    'cardFeedbackItem 无轴记录必须仍返回 {id, kind}（旧形状不破坏）');
  assert.deepEqual(cardFeedbackItem({ feedbackId: 'fb-ds-b3-y', kind: 'dismiss', reasonCode: 'bug' }),
    { id: 'fb-ds-b3-y', kind: 'dismiss', reasonCode: 'bug', reasonLabel: CARD_FEEDBACK_REASONS.bug },
    'cardFeedbackItem 带原因码记录必须仍返回 {id, kind, reasonCode, reasonLabel}（旧形状不破坏）');

  // 5) 撤回：带轴字段的反馈可按 feedbackId 撤回（撤回后磁盘与 Feed 均不再出现）
  const timed = await postFeedback({ taskId, kind: 'dismiss', timing: 'too_late' });
  assert.equal(timed.status, 200, '带轴反馈应 200（撤回前置）');
  const removed = await revokeFeedback(timed.body.feedback.feedbackId);
  assert.equal(removed.status, 200, '带轴反馈应可按条撤回，实际=' + preview(removed.body));
  assert.equal(removed.body.removed, true);
  assert.equal(readRecord(timed.body.feedback.feedbackId), null, '撤回后磁盘不再保留该带轴反馈');
  const feedItems = (await getCard(taskId)).feedbackItems || [];
  assert.equal(feedItems.some((it) => it.id === timed.body.feedback.feedbackId), false, '撤回后 Feed 不再出现该带轴反馈');
});
