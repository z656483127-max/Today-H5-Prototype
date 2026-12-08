// ds-wire-d2-feed.test.mjs —— D2 文案生产接线冻结反例（TDD 红灯）
// 基线：0ecfe72（全量 1954 绿；39 组冻结反例全绿）。本文件只写断言，不改产品代码、不改 package.json。
// 运行（仓库根）：node --test server/tomorrow/ds-wire-d2-feed.test.mjs
//
// 【目标】把已实现的 rewriteSlotText（server/tomorrow/recipeRewrite.js）接进 Feed 卡片文案生成链路：
//   readTodayFeed 组装卡片文案时逐张调用它（模板默认 / 模型可选重写），并把文案来源 basis（template|model）
//   与降级原因输出到 feed 响应，供前端与观测使用。ds-d2-a6-model.test.mjs 已冻结模块级契约（全绿）；
//   本文件冻结的是「生产链路真的接上了它」——模块实现存在不等于生产生效。
//
// 【现状（为什么现在应红）】
//   · rewriteSlotText / SLOT_TEXT_MAX 已实现且模块级契约 ds-d2-a6-model.test.mjs 全绿；
//   · 但 server/ 与 app/ 生产代码零引用 rewriteSlotText（application/feed.js 只调用 rewriteRecipe，
//     recipe.slots[].text 仍是候选 fact 原样；feed items 没有 text / textBasis 可观测字段）；
//   · 模型轨在生产链路不可达、模板/模型来源不可观测 → 本文件 0/1/2/3/4/6 组红，5 组（护栏）绿。
//   实现按下面冻结契约接线后，同一命令应转绿。
//
// ============================== 冻结契约（实现按此接线） ==============================
// 1) 接线入口与签名（唯一入口；不得把文案生成外移到路由）：
//    server/tomorrow/application/feed.js 的 readTodayFeed(actor, stateHeader, options)：
//      · 函数名不变、仍由 application/feed.js 负责 feed 卡片文案组装；
//      · options 可选，options.llm 是可注入的模型端口，形状与 rewriteSlotText 的 llm 完全一致：
//          { run: async ({ prompt, input }) => ({ ok:true, text:string }) | ({ ok:false, code? } | null) }
//      · 调用形态分两种（保护既有基线，见 2）：
//          - 不传 options（2 参旧调用）：保持既有同步只读行为；
//          - 传 options（即使 options 为空对象 {}）：返回 Promise，进入文案接线管线；
//      · 文案管线内必须调用既有 rewriteSlotText（从 ../recipeRewrite.js 导入），
//        模板轨（options.llm 缺省）与模型轨（注入 llm）都经它产出，不得另写一套重写/降级逻辑；
//        即模板文案、60 字上限、三类降级码全部复用 rewriteSlotText 的既有语义（ds-d2-a6-model 已冻结）。
//
// 2) 兼容约束（保护既有 1954 绿基线，必须满足）：
//    · 不传 options 时 readTodayFeed 必须仍「同步返回」{ status, body }：
//      既有调用方 server/tomorrow/ds-post-p6-truncate.test.mjs 直接 result.status / result.body，不 await；
//    · 传 options 时允许且要求返回 Promise（路由 await 后拿结果）；测试统一 await，但会断言两种形态。
//    · 路由 app/api/tomorrow/feed/route.js 必须仍以 readTodayFeed(v.actor, ...) 为唯一读入口（judge.test /
//      wire-audit 静态审计不破），并 await 且传第三个 options 参数（可为 {}），使 HTTP feed 响应同样带文案
//      basis（前端/观测口径，见 3）。
//    · application/feed.js 内既有 readJudgedFeed(input, brakeReviews) / feedResponse( 调用必须保留。
//
// 3) 卡片文案可观测字段（body.items[]，每张卡都必须有）：
//    · items[].text: string（该卡最终卡片文案；presented 卡 = rewriteSlotText 结果，其它卡 = 模板文案）
//    · items[].textBasis: 'template' | 'model'（本次文案来源，供前端/观测区分模板轨与模型轨）
//    · items[].textFallbackReason?: 'model_unavailable' | 'model_output_invalid' | 'model_output_too_long'
//      （仅模型轨降级时出现；正常模板轨 / 正常模型轨不得出现）
//    presented 卡口径与既有 application/feed.js 的 eligible 完全一致：
//      decision ∈ {give_now, give_brief} 且 item.suppressed !== true；其余卡不调模型。
//
// 4) 模板轨（传 options、不注入 llm）：
//    · 对每张 presented 卡调用 rewriteSlotText({ actor, scene, candidate:{id, fact}, llm: undefined })；
//    · items[].text = 模板文案（有 fact 时 = brief.conclusion.trim()；无 fact 时 = 场景默认句，语义由
//      rewriteSlotText 提供）、items[].textBasis = 'template'、items[].textFallbackReason 不得出现；
//    · 零模型调用（不得隐式默认联网/调模型）；非 presented 卡 items[].text = 模板文案、basis = 'template'；
//    · recipe.slots[] 对应槽位 slot.text = 最终文案、slot.basis = 'template'。
//
// 5) 模型轨（传 options 且注入 llm）：
//    · 对每张 presented 卡恰好调用 llm.run 1 次（总调用数 = presented 卡数；非 presented 卡 0 次）；
//    · 调用由 rewriteSlotText 发起：llm.run 入参为单对象 { prompt, input }；prompt 为非空字符串；
//      input 携带该卡的 { actor, scene, candidate:{id, fact} }（fact = 该卡 brief.conclusion）；
//    · 成功 → items[].text = 模型 text.trim()、items[].textBasis = 'model'、无 textFallbackReason；
//      recipe.slots[] 对应槽位 slot.text = 同一最终文案、slot.basis = 'model'；
//    · 逐卡对应：不同卡必须用各自候选调用，模型输出不得串卡（本文件用「文案含候选 id」验证）。
//
// 6) 模型失败降级（fail-soft，不炸 feed）：
//    · run 返回 ok:false / 返回 null / 抛错 → 该卡 text 回模板、basis = 'template'、
//      textFallbackReason = 'model_unavailable'；
//    · 输出非法（text 非字符串 / 空 / 纯空白）→ textFallbackReason = 'model_output_invalid'；
//    · 输出 trim 后长度 > SLOT_TEXT_MAX(=60) → textFallbackReason = 'model_output_too_long'；
//    · 降级时 readTodayFeed 仍 { status:200 }，items 的数量/顺序/decision/brief.conclusion 与模板轨一致。
//
// 7) 呈现与事实分离：模型重写只影响呈现文案（items[].text / recipe.slots[].text），
//    不得改写事实字段（brief.conclusion、title、judgment、decision、排序）；
//    模型结果不得持久化（随后模板轨再读仍是模板文案）。
//
// 8) 零副作用/隔离：本文件只读生产模块 + 注入替身；不写产品代码、不启服务、不联网、
//    不写仓库 data/（os.tmpdir() 隔离并在 after 清理）；不启调度器/真实模型。
// 9) 挂载（接线后由实现方完成）：把本文件加入 package.json 的 test:p5（本文件不改 package.json）。
//
// ============================== 冻结反例清单（7 组 = 6 红 + 1 绿，基线 0ecfe72） ==============================
//   0) 接线存在性（红）：HTTP feed 暴露 items[].text/textBasis；application/feed.js 引用 rewriteSlotText；
//      路由仍以 readTodayFeed(v.actor, ...) 为读入口、await 且传第三个 options 参数
//   1) 模板轨（红）：传 options 无 llm → Promise；每卡 text/textBasis='template'、文案=模板、槽位一致、
//      无 textFallbackReason
//   2) 模型轨（红）：注入 llm → presented 卡恰 1 次/卡、逐卡对应（input 携带该卡 actor/scene/candidate fact）；
//      text/basis/槽位全跟随模型；无 presented 卡（timing=no）时 0 调用、全模板轨
//   3) 模型不可用降级（红）：ok:false / 抛错 / null → 模板轨 + 'model_unavailable'；feed 不炸、结构不变
//   4) 输出非法/超长降级（红）：空白/非字符串 → 'model_output_invalid'；>60 → 'model_output_too_long'
//      （逐字复用 rewriteSlotText 既有语义，证明不是另写一份）
//   5) 护栏（现在应绿）：既有 feed 结构/排序/recipe 槽位/路由与服务静态审计/2 参同步返回 不变
//   6) 呈现与事实分离（红）：模型只改文案不改事实；模型结果不落库（再读回模板轨）
// =========================================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-wire-d2-feed-'));

// ---- 隔离环境：必须在动态 import 产品模块之前设置（本文件不写仓库 data/、不启定时器、不联网）----
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(dir, 'store'),
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  P5_SESSION_SECRET: 'ds-wire-d2-feed-isolated-session-secret',
  TOMORROW_STATE_PATH: path.join(dir, 'feedback.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_SCENE_PATH: path.join(dir, 'scene.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(dir, 'suppression.json'),
  TOMORROW_CALENDAR_PATH: path.join(dir, 'calendar.json'),
  TOMORROW_BRAKE_PATH: path.join(dir, 'brake.json'),
  TOMORROW_WAKE_PATH: path.join(dir, 'wake.json'),
  SCHEDULER_ENABLED: '0',
  TOMORROW_AUTHN_ENABLED: '0',
  REAL_MODEL_ENABLED: '0',
});
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.LEGACY_STORE_DIR, { recursive: true });
// 真实 Next 路由 import 需要 next/server 与 @/ 别名（与 judge.test / batch3 集成测试同法解析）。
if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'next/server') {
        return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      }
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const candidate of [base + '.js', path.join(base, 'index.js')]) {
          if (fs.existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
      return next(specifier, context);
    },
  });
}
// store/sqlite 的迁移/夹具目录按 process.cwd() 解析：统一从仓库根执行。
if (process.cwd() !== ROOT) process.chdir(ROOT);

test.after(() => {
  try {
    globalThis.__todaySqlite?.close?.();
  } catch (_) {
    /* ignore */
  }
  delete globalThis.__todaySqlite;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {
    /* ignore */
  }
});

const toUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const { readTodayFeed } = await import(toUrl('server/tomorrow/application/feed.js'));
const { store } = await import(toUrl('server/store/index.js'));
const { createSceneStore } = await import(toUrl('server/tomorrow/sceneContext.js'));
const { rewriteSlotText, SLOT_TEXT_MAX } = await import(toUrl('server/tomorrow/recipeRewrite.js'));
const { issueSession } = await import(toUrl('server/p5/auth.js'));
const feedRoute = await import(toUrl('app/api/tomorrow/feed/route.js'));

// ---------------- 冻结坐标（契约的一部分） ----------------
const ACTOR = 'demo-operator';
// 显式状态头：工作场景 + 时机合适 → 两张卡稳定进入 presented（give_now）；timing=no 时全不 presented。
const HEADER_OK = 'capacity=ok;context=work;relation=core;timing=yes';
const HEADER_DEFER = 'capacity=ok;context=work;relation=core;timing=no';
const PRESENT_DECISIONS = new Set(['give_now', 'give_brief']);
const ALL_DECISIONS = ['give_now', 'give_brief', 'later', 'skip'];
const TASK_A = 'task-d2-wire-a';
const TASK_B = 'task-d2-wire-b';
const TITLE_A = '周五交周报';
const TITLE_B = '整理会议纪要';

// ---------------- 夹具：真实 store 写入 plan 成果（与 worker 落库路径一致） ----------------
const preview = (value, max = 320) => {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > max ? text.slice(0, max) + '…' : text;
  } catch (_) {
    return String(value);
  }
};
const firstLine = (error) => String((error && error.message) || error).split('\n')[0].slice(0, 300);

function seedPlanTask(id, title) {
  store.tasks.remove(id);
  const created = store.tasks.create({ id, name: title, description: title + ' 的来源描述', status: 'queued', taskType: 'plan' });
  assert.equal(created.ok, true, '夹具：创建任务失败 ' + preview(created));
  const claimed = store.tasks.claimQueued({ now: Date.now(), leaseMs: 60000, workerId: 'ds-wire-d2', taskId: id });
  assert.ok(claimed && claimed.lease_token, '夹具：任务应可被认领 ' + preview(claimed));
  const finished = store.tasks.finishRun({
    taskId: id,
    leaseToken: claimed.lease_token,
    status: 'succeeded',
    result: {
      title,
      items: [{ what: title }],
      uncertainties: [],
      evidence: { sourceText: '来源原文：' + title, quotes: ['来源原文：' + title] },
      runId: 'run-' + id,
    },
  });
  assert.equal(finished.ok, true, '夹具：写入成果失败 ' + preview(finished));
  return id;
}

const sceneSet = createSceneStore().set(ACTOR, 'work');
assert.equal(sceneSet.ok, true, '夹具：工作场景落库失败 ' + preview(sceneSet));
seedPlanTask(TASK_A, TITLE_A);
seedPlanTask(TASK_B, TITLE_B);

// ---------------- 通用助手 ----------------
// presented 口径与 application/feed.js 的 eligible 完全一致（decision give_now/give_brief 且未 suppressed）。
function presentedIds(body) {
  const items = Array.isArray(body?.items) ? body.items : [];
  return new Set(items
    .filter((item) => item && PRESENT_DECISIONS.has(item.decision) && item.suppressed !== true)
    .map((item) => item.id));
}
function assertPresented(body, label) {
  const ids = presentedIds(body);
  assert.ok(
    ids.size >= 1,
    '夹具：' + label + ' 应至少有 1 张进入呈现配方的卡（decision give_now/give_brief 且未 suppressed）；实际 items=' +
      preview((body?.items || []).map((item) => ({ id: item.id, decision: item.decision, suppressed: item.suppressed }))),
  );
  return ids;
}

function templateTextOf(item) {
  const conclusion = item && item.brief && typeof item.brief.conclusion === 'string' ? item.brief.conclusion : '';
  return conclusion.trim();
}

// items[] 可观测文案字段（契约 3）：缺失/类型不对 → 直接给出「待接线」人话，不让测试红得不明不白。
function readItemText(item, label) {
  assert.ok(item && typeof item === 'object' && !Array.isArray(item), label + '：feed 卡片必须是对象');
  assert.equal(
    typeof item.text,
    'string',
    '❌ 待接线（D2-feed 文案接线）：' + label + ' 缺少可观测文案字段 items[].text（应为该卡最终卡片文案，string）；现有键=' +
      Object.keys(item).join(','),
  );
  assert.ok(item.text.trim().length > 0, '❌ ' + label + '：items[].text 不得为空白');
  assert.ok(
    item.textBasis === 'template' || item.textBasis === 'model',
    '❌ 待接线（D2-feed 文案接线）：' + label + ' 的 items[].textBasis 必须为 "template"|"model"（文案来源供前端/观测）；实际=' +
      preview(item.textBasis),
  );
  return { text: item.text, basis: item.textBasis, fallbackReason: item.textFallbackReason };
}

// recipe.slots[] 对应槽位（契约 4/5/7）：前端用 slot.text 做卡片一句话概述。
function requireSlotFor(body, id, label) {
  const slots = Array.isArray(body?.recipe?.slots) ? body.recipe.slots : [];
  const slot = slots.find((entry) => entry && entry.candidateId === id);
  assert.ok(
    slot,
    '❌ 待接线（D2-feed 文案接线）/' + label + '：presented 卡 ' + id +
      ' 必须在 body.recipe.slots[] 有对应槽位；实际槽位=' + preview(slots.map((entry) => entry && entry.candidateId)),
  );
  assert.equal(
    typeof slot.text,
    'string',
    '❌ 待接线（D2-feed 文案接线）：recipe.slots[].text 必须为最终文案（' + label + ' / 槽位 ' + id + '）；实际=' + preview(slot.text),
  );
  assert.ok(
    slot.basis === 'template' || slot.basis === 'model',
    '❌ 待接线（D2-feed 文案接线）：recipe.slots[].basis 必须为 "template"|"model"（' + label + ' / 槽位 ' + id + '）；实际=' +
      preview(slot.basis),
  );
  return slot;
}

// 结构快照：items 顺序/决策/事实结论 + recipe 槽位顺序/形态（不含文案，用于降级不炸的护栏对拍）。
function structureOf(body) {
  return {
    items: (body?.items || []).map((item) => [item.id, item.decision, item.brief?.conclusion]),
    slots: (body?.recipe?.slots || []).map((slot) => [slot.candidateId, slot.order, slot.form]),
  };
}

function fakeLlm(handler) {
  const calls = [];
  return {
    calls,
    async run(args) {
      calls.push(args);
      return handler(args, calls.length);
    },
  };
}

// 统一调用入口：2 参 = 既有旧调用（应同步）；3 参 = 文案接线管线（契约 1/2，应为 Promise）。
async function readFeed({ llm, header = HEADER_OK, legacy = false } = {}) {
  let raw;
  try {
    if (legacy) raw = readTodayFeed(ACTOR, header);
    else if (llm === undefined) raw = readTodayFeed(ACTOR, header, {});
    else raw = readTodayFeed(ACTOR, header, { llm });
  } catch (error) {
    assert.fail('❌ 待接线（D2-feed）：readTodayFeed 不得抛异常；异常=' + firstLine(error));
  }
  const promiseLike = !!raw && typeof raw.then === 'function';
  let result = raw;
  if (promiseLike) {
    try {
      result = await raw;
    } catch (error) {
      assert.fail('❌ 待接线（D2-feed）：readTodayFeed 的 Promise 不应 reject；异常=' + firstLine(error));
    }
  }
  assert.ok(result && typeof result === 'object', '❌ readTodayFeed 必须返回对象，实际=' + preview(result));
  assert.equal(result.status, 200, '❌ 夹具/契约：feed 读取应 200，实际=' + preview(result.status) + '；body=' + preview(result.body));
  assert.ok(result.body && Array.isArray(result.body.items), '❌ 夹具：feed body.items 必须是数组，实际=' + preview(result.body?.items));
  return { result, body: result.body, sync: !promiseLike };
}

// 真实 HTTP 路由读（与生产前端同链：route → verifyOwnerRequest → readTodayFeed）。
const TOKEN = issueSession(ACTOR);
async function readFeedHttp(header = HEADER_OK) {
  const headers = { 'x-p5-session': TOKEN, 'x-tomorrow-state': header };
  const request = {
    method: 'GET',
    url: 'http://127.0.0.1:3000/api/tomorrow/feed',
    headers: { get: (key) => { const name = String(key).toLowerCase(); return headers[name] ?? null; } },
  };
  const response = await feedRoute.GET(request);
  const body = await response.json();
  return { status: response.status, body };
}

// ==================================================================================
// 0) 接线存在性（红）：生产 HTTP 链路暴露文案来源；服务引用既有 rewriteSlotText；路由入口不破
// ==================================================================================
test('D2F-0 生产接线存在性：HTTP feed 带 items[].textBasis；application/feed.js 引用 rewriteSlotText；路由 await 传入口', async () => {
  // 0a) 静态：生产服务必须引用既有 rewriteSlotText（从 recipeRewrite.js 导入），不得另写一份。
  const service = fs.readFileSync(path.join(ROOT, 'server', 'tomorrow', 'application', 'feed.js'), 'utf8');
  assert.match(
    service,
    /rewriteSlotText/,
    '❌ 待接线（D2-feed）：server/tomorrow/application/feed.js 生产代码未引用 rewriteSlotText——' +
      '模块实现存在但没有接进 Feed 卡片文案链路。需导入并逐卡调用它（模板轨/模型轨都经它）。',
  );
  assert.match(
    service,
    /recipeRewrite\.js/,
    '❌ 待接线（D2-feed）：application/feed.js 必须从既有 recipeRewrite.js 导入 rewriteSlotText（不得另写一套重写/降级逻辑）。',
  );

  // 0b) 静态：路由仍是瘦读入口，但必须 await 并传 options 以启用文案接线（契约 1/2）。
  const route = fs.readFileSync(path.join(ROOT, 'app', 'api', 'tomorrow', 'feed', 'route.js'), 'utf8');
  assert.match(
    route,
    /readTodayFeed\(v\.actor,/,
    '❌ 路由必须仍以 readTodayFeed(v.actor, ...) 为唯一读入口（judge.test / wire-audit 静态审计基线）。',
  );
  assert.match(
    route,
    /await\s+readTodayFeed\(/,
    '❌ 待接线（D2-feed）：feed 路由必须 await readTodayFeed（传 options 后返回 Promise，不能把 Promise 当 result 直接取 status）。',
  );
  assert.match(
    route,
    /readTodayFeed\(\s*v\.actor\s*,[^,]*,[^)]+\)/,
    '❌ 待接线（D2-feed）：feed 路由必须给 readTodayFeed 传第三个 options 参数（可为 {}；模型端口经 options.llm 注入），' +
      '否则生产 HTTP feed 永远只有旧同步轨、没有文案 basis。',
  );

  // 0c) 行为：HTTP feed 响应（与前端同链）必须带文案来源可观测字段。
  const { status, body } = await readFeedHttp();
  assert.equal(status, 200, '❌ HTTP feed 应 200，实际=' + status + '；body=' + preview(body));
  assert.ok(Array.isArray(body.items) && body.items.length >= 2, '❌ HTTP feed items 夹具异常：' + preview(body.items));
  const items = body.items;
  for (const item of items) {
    const view = readItemText(item, 'HTTP feed 卡 ' + preview(item.id));
    assert.equal(view.basis, 'template', '❌ HTTP feed（无模型注入）必须走模板轨 textBasis="template"，实际=' + preview(view.basis));
    assert.equal(view.text, templateTextOf(item), '❌ HTTP feed 模板轨文案应等于模板文案（brief.conclusion.trim()），实际=' + preview(view.text));
  }
  assertPresented(body, 'HTTP feed');
});

// ==================================================================================
// 1) 模板轨（红）：传 options 无 llm → Promise；每卡 textBasis='template'、文案=模板、槽位一致
// ==================================================================================
test('D2F-1 模板轨：无 llm → 每卡 textBasis="template"、文案=模板轨结果、槽位一致、0 降级', async () => {
  const { body, sync } = await readFeed(); // 传第三个 options 参数（{}），不注入 llm
  assert.equal(
    sync,
    false,
    '❌ 待接线（D2-feed）：传入 options 时必须走异步文案管线并返回 Promise（模板轨也要 await rewriteSlotText）；实际为同步值。',
  );
  assert.equal(body.object, 'feed', '❌ 夹具：HTTP feed body.object 应为 "feed"');
  const ids = assertPresented(body, '模板轨');

  for (const item of body.items) {
    const view = readItemText(item, '模板轨卡 ' + preview(item.id));
    assert.equal(view.basis, 'template', '❌ 模板轨（无 llm）items[].textBasis 必须为 "template"，实际=' + preview(view.basis));
    assert.equal(
      view.text,
      templateTextOf(item),
      '❌ 模板轨（无 llm）items[].text 必须等于模板文案（brief.conclusion.trim()），实际=' + preview(view.text),
    );
    assert.equal(
      view.fallbackReason,
      undefined,
      '❌ 模板轨（无 llm）是正常路径不是降级，不得出现 textFallbackReason，实际=' + preview(view.fallbackReason),
    );
  }

  for (const id of ids) {
    const item = body.items.find((entry) => entry && entry.id === id);
    const slot = requireSlotFor(body, id, '模板轨');
    assert.equal(slot.text, item.text, '❌ 模板轨 recipe.slots[].text 必须与 items[].text 一致（前端读槽位文案），实际=' + preview([slot.text, item.text]));
    assert.equal(slot.basis, 'template', '❌ 模板轨 recipe.slots[].basis 必须为 "template"，实际=' + preview(slot.basis));
  }
});

// ==================================================================================
// 2) 模型轨（红）：注入 llm → presented 卡恰 1 次/卡、逐卡对应、text/basis/槽位跟随模型
// ==================================================================================
test('D2F-2 模型轨：注入 llm → presented 卡恰 1 次/卡、逐卡对应、text/basis/槽位跟随模型', async () => {
  const llm = fakeLlm(({ input }) => ({ ok: true, text: '模型·' + input.candidate.id }));
  const { body } = await readFeed({ llm });
  const ids = assertPresented(body, '模型轨');

  // 2a) 调用次数：presented 卡每张恰 1 次（非 presented 卡 0 次）→ 总数 = presented 卡数。
  assert.equal(
    llm.calls.length,
    ids.size,
    '❌ 模型轨：llm.run 调用数必须等于 presented 卡数（每张呈现卡恰 1 次），实际=' + llm.calls.length +
      '，presented=' + ids.size + '；调用入参=' + preview(llm.calls.map((call) => call?.input?.candidate?.id)),
  );
  const idCounts = new Map();
  for (const call of llm.calls) {
    const id = call?.input?.candidate?.id;
    idCounts.set(id, (idCounts.get(id) || 0) + 1);
  }
  for (const id of ids) {
    assert.equal(idCounts.get(id), 1, '❌ 模型轨：presented 卡 ' + id + ' 必须恰好调用模型 1 次，实际=' + preview(idCounts.get(id)));
  }

  // 2b) 调用入参：单对象 { prompt, input }，input 携带该卡 actor/scene/candidate{id,fact}（契约 5）。
  for (const call of llm.calls) {
    assert.ok(call && typeof call === 'object' && !Array.isArray(call), '❌ 模型轨：llm.run 必须以单对象调用，实际=' + preview(call));
    assert.equal(typeof call.prompt, 'string', '❌ 模型轨：llm.run 入参必须含 prompt 字符串，实际=' + preview(call.prompt));
    assert.ok(call.prompt.trim().length > 0, '❌ 模型轨：llm.run 的 prompt 不得为空');
    assert.ok(call.input && typeof call.input === 'object' && !Array.isArray(call.input), '❌ 模型轨：llm.run 入参必须含 input 对象');
    const candidate = call.input.candidate;
    assert.ok(
      candidate && typeof candidate === 'object' && !Array.isArray(candidate),
      '❌ 模型轨：llm.run 的 input 必须携带 candidate（{id, fact}），实际 input=' + preview(call.input),
    );
    const item = body.items.find((entry) => entry && entry.id === candidate.id);
    assert.ok(item, '❌ 模型轨：模型调用携带的候选 id 必须是 body.items 中的卡，实际 candidate.id=' + preview(candidate.id));
    assert.equal(
      candidate.fact,
      item.brief.conclusion,
      '❌ 模型轨：llm.run 的 input.candidate.fact 必须等于该卡 brief.conclusion（原文作为 data），实际=' + preview(candidate.fact),
    );
    assert.equal(call.input.actor, ACTOR, '❌ 模型轨：llm.run 的 input.actor 必须为该 feed 的 owner，实际=' + preview(call.input.actor));
    assert.equal(call.input.scene, 'work', '❌ 模型轨：llm.run 的 input.scene 必须为该 feed 的已选场景 "work"，实际=' + preview(call.input.scene));
  }

  // 2c) 产出：text 跟随模型逐卡对应、basis='model'、槽位一致、无降级原因。
  for (const id of ids) {
    const item = body.items.find((entry) => entry && entry.id === id);
    const view = readItemText(item, '模型轨卡 ' + id);
    assert.equal(view.basis, 'model', '❌ 模型轨成功时 items[].textBasis 必须为 "model"，实际=' + preview(view.basis));
    assert.equal(view.text, '模型·' + id, '❌ 模型轨 items[].text 必须逐卡跟随模型输出（不得串卡/回落模板），实际=' + preview(view.text));
    assert.equal(view.fallbackReason, undefined, '❌ 模型轨成功路径不得出现 textFallbackReason，实际=' + preview(view.fallbackReason));
    const slot = requireSlotFor(body, id, '模型轨');
    assert.equal(slot.text, view.text, '❌ 模型轨 recipe.slots[].text 必须为同一最终模型文案，实际=' + preview([slot.text, view.text]));
    assert.equal(slot.basis, 'model', '❌ 模型轨 recipe.slots[].basis 必须为 "model"，实际=' + preview(slot.basis));
  }
  for (const item of body.items.filter((entry) => !ids.has(entry.id))) {
    const view = readItemText(item, '模型轨-非 presented 卡 ' + preview(item.id));
    assert.equal(view.basis, 'template', '❌ 模型轨：非 presented 卡不得调模型，basis 必须为 "template"，实际=' + preview(view.basis));
    assert.equal(view.fallbackReason, undefined, '❌ 模型轨：非 presented 卡不得出现降级原因');
  }

  // 2d) 无 presented 卡（timing=no）→ 0 次模型调用、全部模板轨（模型只给呈现配方内的卡用）。
  const llmDefer = fakeLlm(() => ({ ok: true, text: '不该被调用' }));
  const deferred = await readFeed({ llm: llmDefer, header: HEADER_DEFER });
  const deferredIds = presentedIds(deferred.body);
  assert.equal(deferredIds.size, 0, '夹具：timing=no 时不应有 presented 卡，实际=' + preview([...deferredIds]));
  assert.equal(
    llmDefer.calls.length,
    0,
    '❌ 模型轨：无 presented 卡时不得调用模型（presented 之外不重写），实际调用=' + llmDefer.calls.length,
  );
  assert.equal((deferred.body.recipe?.slots || []).length, 0, '夹具：timing=no 时 recipe.slots 应为空');
  for (const item of deferred.body.items) {
    const view = readItemText(item, '延后卡 ' + preview(item.id));
    assert.equal(view.basis, 'template', '❌ 非 presented 卡 basis 必须为 "template"，实际=' + preview(view.basis));
    assert.equal(view.text, templateTextOf(item), '❌ 非 presented 卡 text 必须为模板文案，实际=' + preview(view.text));
    assert.equal(view.fallbackReason, undefined, '❌ 非 presented 卡不得出现降级原因');
  }
});

// ==================================================================================
// 3) 模型不可用降级（红）：ok:false / 抛错 / null → 模板轨 + 'model_unavailable'，feed 不炸、结构不变
// ==================================================================================
test('D2F-3 模型不可用：ok:false / 抛错 / null → 模板轨 + "model_unavailable"，不炸 feed、结构不变', async () => {
  const baseline = (await readFeed()).body;
  const baselineShape = structureOf(baseline);
  const FAILURES = Object.freeze([
    ['端口返回 ok:false', () => ({ ok: false, code: 'model_unavailable', message: '模型不可用' })],
    ['端口抛错', () => { throw new Error('boom'); }],
    ['端口返回 null', () => null],
  ]);

  for (const [label, handler] of FAILURES) {
    const llm = fakeLlm(handler);
    const { body } = await readFeed({ llm });
    const ids = assertPresented(body, '不可用降级-' + label);
    assert.equal(llm.calls.length, ids.size, '❌ 不可用降级（' + label + '）：每张 presented 卡都应尝试模型 1 次，实际=' + llm.calls.length);

    for (const item of body.items) {
      const view = readItemText(item, '不可用降级卡 ' + preview(item.id));
      assert.equal(view.basis, 'template', '❌ 不可用降级（' + label + '）：必须降级模板轨 basis="template"，实际=' + preview(view.basis));
      assert.equal(
        view.text,
        templateTextOf(item),
        '❌ 不可用降级（' + label + '）：text 必须回模板文案，实际=' + preview(view.text),
      );
      if (ids.has(item.id)) {
        assert.equal(
          view.fallbackReason,
          'model_unavailable',
          '❌ 不可用降级（' + label + '）：presented 卡 textFallbackReason 必须为 "model_unavailable"（显式降级），实际=' +
            preview(view.fallbackReason),
        );
      } else {
        assert.equal(view.fallbackReason, undefined, '❌ 不可用降级（' + label + '）：非 presented 卡不得出现降级原因');
      }
    }
    for (const id of ids) {
      const slot = requireSlotFor(body, id, '不可用降级-' + label);
      const item = body.items.find((entry) => entry && entry.id === id);
      assert.equal(slot.basis, 'template', '❌ 不可用降级（' + label + '）：recipe.slots[].basis 必须为 "template"');
      assert.equal(slot.text, item.text, '❌ 不可用降级（' + label + '）：槽位文案必须回模板文案');
    }
    assert.deepEqual(
      structureOf(body),
      baselineShape,
      '❌ 不可用降级（' + label + '）：不得改变 items 顺序/决策/事实结论或 recipe 槽位顺序/形态（feed 不炸）。',
    );
  }
});

// ==================================================================================
// 4) 输出非法/超长降级（红）：逐字复用 rewriteSlotText 的降级码
// ==================================================================================
test('D2F-4 输出非法/超长：空白/非字符串 → "model_output_invalid"；>60 → "model_output_too_long"', async () => {
  const CASES = Object.freeze([
    ['空白输出', () => ({ ok: true, text: '   ' }), 'model_output_invalid'],
    ['非字符串输出', () => ({ ok: true, text: 42 }), 'model_output_invalid'],
    ['超长输出（61 字符）', () => ({ ok: true, text: 'x'.repeat(SLOT_TEXT_MAX + 1) }), 'model_output_too_long'],
  ]);

  for (const [label, handler, expectedReason] of CASES) {
    const llm = fakeLlm(handler);
    const { body } = await readFeed({ llm });
    const ids = assertPresented(body, '输出降级-' + label);
    assert.equal(llm.calls.length, ids.size, '❌ 输出降级（' + label + '）：每张 presented 卡都应尝试模型 1 次，实际=' + llm.calls.length);

    for (const id of ids) {
      const item = body.items.find((entry) => entry && entry.id === id);
      const view = readItemText(item, '输出降级卡 ' + id);
      assert.equal(view.basis, 'template', '❌ 输出降级（' + label + '）：必须降级模板轨，实际=' + preview(view.basis));
      assert.equal(view.text, templateTextOf(item), '❌ 输出降级（' + label + '）：text 必须回模板文案，实际=' + preview(view.text));
      assert.equal(
        view.fallbackReason,
        expectedReason,
        '❌ 输出降级（' + label + '）：textFallbackReason 必须逐字复用 rewriteSlotText 的 "' + expectedReason +
          '"（证明真的走既有实现，不是另写一套上限/校验），实际=' + preview(view.fallbackReason),
      );
      const slot = requireSlotFor(body, id, '输出降级-' + label);
      assert.equal(slot.basis, 'template', '❌ 输出降级（' + label + '）：recipe.slots[].basis 必须为 "template"');
      assert.equal(slot.text, view.text, '❌ 输出降级（' + label + '）：槽位文案必须回模板文案');
    }
  }
});

// ==================================================================================
// 5) 护栏（现在应绿）：既有 feed 结构/排序/槽位/静态审计/2 参同步返回不变
// ==================================================================================
test('D2F-5 护栏（现在应绿）：feed 既有结构/排序/槽位/静态审计与 2 参同步返回不变', async () => {
  // 5z) 被接线的既有模块契约仍完整（ds-d2-a6-model 已冻结；接线不得删改实现）。
  assert.equal(typeof rewriteSlotText, 'function', '❌ 护栏：rewriteSlotText 必须仍为可调用的 async 函数（既有实现不得被接线改坏）');
  assert.equal(SLOT_TEXT_MAX, 60, '❌ 护栏：SLOT_TEXT_MAX 必须仍为 60（ds-d2-a6-model 冻结的模型文案上限）');

  // 5a) 2 参旧调用必须仍同步返回 {status, body}（既有 ds-post-p6-truncate 直接 result.status，不能改成 Promise）。
  const legacy = readTodayFeed(ACTOR, HEADER_OK);
  assert.equal(
    typeof legacy?.then,
    'undefined',
    '❌ 兼容护栏：不传 options 的旧调用 readTodayFeed(actor, stateHeader) 必须同步返回 {status, body}；' +
      '改成 Promise 会破坏既有冻结反例（ds-post-p6-truncate 等）与 1954 绿基线。',
  );
  assert.ok(legacy && typeof legacy === 'object', '❌ 兼容护栏：readTodayFeed 2 参调用必须返回对象');
  assert.equal(legacy.status, 200, '❌ 兼容护栏：readTodayFeed 2 参调用应 200，实际=' + preview(legacy.status));
  assert.ok(legacy.body && Array.isArray(legacy.body.items), '❌ 兼容护栏：feed body.items 必须是数组');

  const body = legacy.body;
  assert.equal(body.object, 'feed', '❌ 护栏：body.object 必须仍为 "feed"');
  const items = body.items;
  assert.ok(items.length >= 2, '❌ 护栏：夹具至少 2 张卡，实际=' + items.length);

  // 5b) items 既有字段/取值不变。
  for (const item of items) {
    assert.equal(typeof item.id, 'string', '❌ 护栏：items[].id 必须为字符串');
    assert.ok(item.id.trim().length > 0, '❌ 护栏：items[].id 不得为空');
    assert.ok(ALL_DECISIONS.includes(item.decision), '❌ 护栏：items[].decision 必须仍为四态之一，实际=' + preview(item.decision));
    assert.equal(typeof item.brief?.conclusion, 'string', '❌ 护栏：items[].brief.conclusion 必须仍为字符串');
    assert.equal(typeof item.title, 'string', '❌ 护栏：items[].title 必须仍为字符串');
    assert.ok(item.judgment && typeof item.judgment === 'object', '❌ 护栏：items[].judgment 必须仍存在');
  }
  const itemIds = items.map((item) => item.id);
  assert.equal(new Set(itemIds).size, itemIds.length, '❌ 护栏：items[].id 必须唯一');

  // 5c) presented 卡与 recipe 槽位一一对应、order 连续（既有呈现语义）。
  const presented = assertPresented(body, '护栏');
  assert.equal(body.recipeStatus.ok, true, '❌ 护栏：recipeStatus.ok 必须仍为 true');
  assert.equal(body.recipe.scene, 'work', '❌ 护栏：recipe.scene 必须仍为已选场景 "work"');
  assert.deepEqual(
    body.recipe.slots.map((slot) => slot.candidateId).sort(),
    [...presented].sort(),
    '❌ 护栏：recipe.slots 的 candidateId 集合必须仍等于 presented 卡集合',
  );
  body.recipe.slots.forEach((slot, index) => {
    assert.equal(slot.order, index, '❌ 护栏：recipe.slots[].order 必须仍从 0 连续递增，第 ' + index + ' 槽实际=' + preview(slot.order));
  });

  // 5d) 连续两次读取稳定：文案接线不得引入随机/状态漂移（排序/决策/结论/槽位）。
  const again = readTodayFeed(ACTOR, HEADER_OK).body;
  assert.deepEqual(
    again.items.map((item) => [item.id, item.decision, item.brief?.conclusion]),
    items.map((item) => [item.id, item.decision, item.brief?.conclusion]),
    '❌ 护栏：连续两次 feed 读取的 items 顺序/决策/事实结论必须一致（确定性）',
  );
  assert.deepEqual(
    again.recipe.slots.map((slot) => [slot.candidateId, slot.order]),
    body.recipe.slots.map((slot) => [slot.candidateId, slot.order]),
    '❌ 护栏：连续两次读取的 recipe 槽位顺序必须一致（确定性）',
  );

  // 5e) 既有静态审计不破（judge.test / wire-audit 基线）。
  const route = fs.readFileSync(path.join(ROOT, 'app', 'api', 'tomorrow', 'feed', 'route.js'), 'utf8');
  assert.match(route, /readTodayFeed\(v\.actor,/, '❌ 护栏：feed 路由必须以 readTodayFeed(v.actor, ...) 为唯一读入口');
  const service = fs.readFileSync(path.join(ROOT, 'server', 'tomorrow', 'application', 'feed.js'), 'utf8');
  assert.match(service, /readJudgedFeed\(input, brakeReviews\)/, '❌ 护栏：application/feed.js 必须保留既有 readJudgedFeed(input, brakeReviews) 调用');
  assert.match(service, /feedResponse\(/, '❌ 护栏：application/feed.js 必须保留既有 feedResponse( 组装调用');
  const handler = route.slice(route.indexOf('export async function GET'));
  assert.ok(
    handler.trim().split('\n').length <= 15,
    '❌ 护栏：judge.test 静态审计要求 feed 路由 GET 处理器保持瘦入口（≤15 行），实际=' + handler.trim().split('\n').length + ' 行',
  );
});

// ==================================================================================
// 6) 呈现与事实分离（红）：模型只改文案不改事实；模型结果不落库（再读回模板轨）
// ==================================================================================
test('D2F-6 呈现与事实分离：模型只改呈现文案；brief.conclusion/标题/决策/排序不变；模型结果不落库', async () => {
  const before = (await readFeed()).body;
  const facts = new Map(before.items.map((item) => [item.id, {
    decision: item.decision,
    conclusion: item.brief.conclusion,
    title: item.title,
  }]));
  const beforeIds = before.items.map((item) => item.id);
  const beforePresented = presentedIds(before);

  const llm = fakeLlm(({ input }) => ({ ok: true, text: '模型·' + input.candidate.id }));
  const after = (await readFeed({ llm })).body;
  assert.deepEqual(after.items.map((item) => item.id), beforeIds, '❌ 呈现分离：模型重写不得改变 items 顺序（排序是事实/决策口径）。');

  for (const item of after.items) {
    const fact = facts.get(item.id);
    assert.ok(fact, '❌ 呈现分离：模型重写不得新增/丢失卡片，未找到 ' + preview(item.id));
    assert.equal(item.decision, fact.decision, '❌ 呈现分离：模型重写不得改 items[].decision');
    assert.equal(
      item.brief.conclusion,
      fact.conclusion,
      '❌ 呈现分离：模型重写只影响呈现文案，不得改写事实字段 items[].brief.conclusion（原文事实必须保留）。',
    );
    assert.equal(item.title, fact.title, '❌ 呈现分离：模型重写不得改 items[].title');
    const view = readItemText(item, '呈现分离卡 ' + preview(item.id));
    assert.equal(
      view.basis,
      beforePresented.has(item.id) ? 'model' : 'template',
      '❌ 呈现分离：presented 卡 basis 应为 "model"、其余应为 "template"，实际=' + preview(view.basis),
    );
  }

  // 模型结果不得持久化：随后模板轨再读必须回到 template（呈现文案不是存储状态）。
  const again = (await readFeed()).body;
  for (const item of again.items) {
    const view = readItemText(item, '落库检查卡 ' + preview(item.id));
    assert.equal(view.basis, 'template', '❌ 呈现分离：模型重写结果不得持久化——随后无 llm 读取必须回模板轨，实际 basis=' + preview(view.basis));
    assert.equal(view.fallbackReason, undefined, '❌ 呈现分离：模板轨正常路径不得出现降级原因');
    assert.equal(view.text, templateTextOf(item), '❌ 呈现分离：模板轨再读 text 必须等于模板文案，实际=' + preview(view.text));
  }
  for (const slot of again.recipe.slots) {
    assert.equal(slot.basis, 'template', '❌ 呈现分离：模型结果不得持久化——recipe.slots[].basis 必须回 "template"');
  }
});
