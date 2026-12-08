// ds-batch3-recipe.test.mjs —— T3.1 今日页两阶段 Stage B recipeRewrite（M-07 第二段）DSH 冻结反例
// 基线：2787d13（全量 1493 绿 + 12 组冻结反例全绿）。
// 用途：TDD 红灯——当前只有 Stage A（sceneSelection：server/tomorrow/sceneContext.js 四场景），
//       Stage B recipeRewrite 未实现 → 本文件除「T3.1-i A 现状基线」外应全红；
//       Codex 按本文件契约接线后，同一命令应转绿。本文件只冻结验收口径，不改产品代码。
//
// 【目标行为（Today M-07 第二段）】今日页生成两阶段：
//   Stage A sceneSelection：选场景（work / commute / home / rest，唯一真源 sceneContext.SCENES）
//   Stage B recipeRewrite ：按场景把候选重写成「呈现配方」——卡片序列 / 顺序 / 形态 / 一句话文案
//
// 【冻结契约（Codex 按此接线）】
//  1) 模块与导出：优先新建 server/tomorrow/recipeRewrite.js；也允许在 server/tomorrow/briefs.js
//     或 server/tomorrow/judge/decide.js 内扩展。导出函数名必须是 rewriteRecipe（三选一即可）。
//     测试按 recipeRewrite.js → briefs.js → judge/decide.js 顺序探测。
//  2) 签名：rewriteRecipe({ actor, scene, candidates, now })；同步/异步均可（测试统一 await）。
//     纯函数：不读时钟/随机/网络（now 由调用方给），不改写输入，同输入两次调用输出深相等。
//  3) 成功返回：
//     { ok:true, recipe:{ scene, slots:[{ candidateId, form, order, text? }], fallback?:{ code, reason? } } }
//  4) 无候选返回（[] / null / undefined 一律视为无候选，可预期降级、不得抛异常）：
//     { ok:true, recipe:{ scene, slots:[], fallback:{ code:'no_candidates' } } }
//  5) scene 必须来自 sceneContext.SCENES；非法/缺失 scene 显式失败（不静默降级默认场景、不抛异常）：
//     { ok:false, code:'recipe.invalid_scene', message:非空可读原因 }
//  6) candidates 为候选数组（M-01 准入形状：id / source / fact / evidences / freshUntil）。
//     最小必需字段 id（非空字符串）；实现可用 fact 等生成 text，但不得要求额外字段才产出 slots。
//  7) slots 语义：
//     - candidateId：必须来自输入候选集合的 id（不得编造、不得自造新 id）；
//     - form：形态取值沿用 briefForm.js 的 FORMS（one/conclusion/full/card/voice，唯一真源）；
//     - order：非负整数，表示呈现顺序；slots 按 order 严格升序，order 在 slots 内唯一；
//     - text：可选；出现时必须是非空字符串（一句话文案，允许由候选 fact 改写）；
//     - 3 个合法候选 → 3 槽，每个 candidateId 恰好出现一次，且不降级（fallback 为 null/undefined）。
//  8) 场景必须影响配方：同一组候选下，scene='commute' 与 scene='work' 的配方签名
//     （按 order 升序的 [{candidateId, form}] 序列）必须不同（形态或顺序至少一项不同；
//     briefForm.js 既有形态规则为 通勤→conclusion、默认→full，Stage B 至少要把该差异落到配方）。
//  9) 降级显式（不静默）：
//     - 非空输入但混有非法条目（缺 id / 空 id / null 条目）→ 合法条目照常出槽（不得整批吞掉），
//       其余降级为 fallback（code 非空 snake_case、reason 非空字符串），不得编造 id；
//     - 重复 id 冲突（同一 id 不同 fact）→ 同一 candidateId 在 slots 内至多出现一次，
//       且必须给 fallback（code+reason 非空），不得静默丢弃或复制槽位；
//     - 全部条目非法 → slots:[] + fallback（code+reason 非空）；
//     - fallback.code 为非空 snake_case；no_candidates 只强制 code，其余降级场景 reason 必填非空。
// 10) 不写仓库 data/、不启服务、不联网（本文件已把场景/存储路径指向临时目录）。
//
// 【反例断言（0–i 十组；a–d 为任务书要求，其余为本文件追加的降级/纯度/两阶段冻结项）】
//  0) 契约存在性：recipeRewrite 模块可加载且导出 rewriteRecipe 函数；
//  a) 3 候选 → 3 槽，每条含 candidateId/form/order，字段合法且按 order 升序；
//  b) 场景不同 → 配方不同（commute vs work 的 [{candidateId, form}] 签名必须不同）；
//  c) 无候选 → slots=[] + fallback.code==='no_candidates'（不抛错、不静默返回空配方）；
//  d) 不编造：slots 的 candidateId 全部来自输入候选集合（混入非法条目也不编造、不吞掉合法候选）；
//  e) 降级显式：非法/重复候选 → fallback 带 code+reason，不静默；
//  f) 纯函数：同输入同输出、输入不被修改；
//  g) 非法 scene → 显式 ok:false code='recipe.invalid_scene'（不静默降级到默认场景）；
//  h) 两阶段串联：Stage A（sceneContext 选场景落库）→ Stage B（rewriteRecipe 按该场景出配方）；
//  i) A 现状基线（应恒绿，证明「当前只有 A」）：sceneContext 四场景枚举与状态读写可用。
//
// 现状（2787d13）：未找到任何 rewriteRecipe 导出 → 0/a–h 应全红（缺功能，不是夹具/语法错误）；
//                 i 应绿（Stage A 已实现）。
// 运行（仓库根）：node --test server/tomorrow/ds-batch3-recipe.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-b3-recipe-'));

// ---- 隔离环境：必须在动态 import 产品模块之前设置（测试不得写主仓 data/）----
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_SCENE_PATH = path.join(dir, 'scene-state.json');
process.env.TOMORROW_WAKE_PATH = path.join(dir, 'judge-wake.json');
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
// store 路径按 process.cwd() 解析：要求从仓库根执行 node --test（与既有反例一致）
if (process.cwd() !== ROOT) process.chdir(ROOT);

test.after(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

const firstLine = (error) => String((error && error.message) || error).split('\n')[0].slice(0, 300);

// ---------------- 模块探测（惰性）：B 未实现时每个用例给「❌ 待接线」红字，而不是文件级崩溃 ----------------
const CANDIDATE_MODULES = [
  'server/tomorrow/recipeRewrite.js', // 首选：新模块
  'server/tomorrow/briefs.js',        // 备选：briefs 内扩展
  'server/tomorrow/judge/decide.js',  // 备选：decide 内扩展
];
const loadAttempts = [];
let rewriteRecipe = null;
let recipeSource = null;
let loadDone = false;

async function loadRecipe() {
  if (loadDone) return;
  loadDone = true;
  for (const rel of CANDIDATE_MODULES) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) { loadAttempts.push(rel + '（文件不存在）'); continue; }
    let source = '';
    try {
      source = fs.readFileSync(abs, 'utf8');
    } catch (error) {
      loadAttempts.push(rel + '（不可读：' + firstLine(error) + '）');
      continue;
    }
    if (!/\brewriteRecipe\b/.test(source)) {
      loadAttempts.push(rel + '（未出现 rewriteRecipe）');
      continue;
    }
    try {
      const mod = await import(pathToFileURL(abs).href);
      if (typeof mod.rewriteRecipe === 'function') {
        rewriteRecipe = mod.rewriteRecipe;
        recipeSource = rel;
        return;
      }
      loadAttempts.push(rel + '（未导出函数 rewriteRecipe；导出=' + Object.keys(mod).join(',') + '）');
    } catch (error) {
      loadAttempts.push(rel + '（加载失败：' + firstLine(error) + '）');
    }
  }
}

function requireRewrite() {
  assert.ok(
    rewriteRecipe,
    '❌ 待接线：未找到 rewriteRecipe（T3.1 Stage B 未实现）。探测结果：' + loadAttempts.join('；') +
      '。契约：新建 server/tomorrow/recipeRewrite.js（或在 briefs.js / judge/decide.js 内扩展）并导出 ' +
      'rewriteRecipe({ actor, scene, candidates, now }) → { ok:true, recipe:{ scene, slots:[{candidateId,form,order,text?}], fallback? } }。',
  );
  return rewriteRecipe;
}

async function callRecipe(args) {
  const fn = requireRewrite();
  try {
    return await fn(args);
  } catch (error) {
    assert.fail('❌ rewriteRecipe 不得抛异常，必须显式返回结果；实际抛出：' + firstLine(error));
  }
}

// 形态枚举唯一真源：briefForm.js 的 FORMS（不在本文件另造第二套枚举）
let FORMS_CACHE = null;
async function formsList() {
  if (FORMS_CACHE) return FORMS_CACHE;
  const mod = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'briefForm.js')).href);
  FORMS_CACHE = Array.isArray(mod.FORMS) && mod.FORMS.length ? mod.FORMS : ['one', 'conclusion', 'full', 'card', 'voice'];
  return FORMS_CACHE;
}

// ---------------- 夹具 helpers ----------------
const ACTOR = 'freeze-actor';
const NOW = Date.parse('2026-12-01T18:00:00.000Z');
const FRESH_UNTIL = new Date(NOW + 6 * 3600 * 1000).toISOString();
const clone = (value) => JSON.parse(JSON.stringify(value));

// M-01 准入形状（admission.js：id / source / fact / evidences / freshUntil / reasonCode=null）
const mkCandidate = (id, fact) => ({
  id,
  source: { id: 'fixture-source', kind: 'manual', name: '冻结反例夹具' },
  fact,
  evidences: [{ text: fact, observedAt: '2026-12-01T08:00:00.000Z' }],
  freshUntil: FRESH_UNTIL,
  reasonCode: null,
});

const CANDIDATES_3 = [
  mkCandidate('cand-1', '明天上午九点面试，需提前打印材料并确认路线'),
  mkCandidate('cand-2', '下午三点和产品对齐今日页两阶段方案'),
  mkCandidate('cand-3', '晚上给家里回电话，聊周末安排'),
];
const IDS_3 = new Set(CANDIDATES_3.map((c) => c.id));

// 校验配方形状与 slot 字段（成功返回统一走这里）
async function assertRecipeShape(result, { scene, allowedIds = null, expectSlots = undefined, label = '' } = {}) {
  const where = label ? label + '：' : '';
  assert.ok(
    result && typeof result === 'object' && !Array.isArray(result),
    where + 'rewriteRecipe 必须返回结果对象，实际=' + JSON.stringify(result),
  );
  assert.equal(result.ok, true, where + '期望 ok:true，实际=' + JSON.stringify(result));
  const recipe = result.recipe;
  assert.ok(
    recipe && typeof recipe === 'object' && !Array.isArray(recipe),
    where + 'recipe 必须是对象，实际=' + JSON.stringify(recipe),
  );
  assert.equal(recipe.scene, scene, where + 'recipe.scene 必须原样回传输入场景，实际=' + JSON.stringify(recipe.scene));
  assert.ok(Array.isArray(recipe.slots), where + 'recipe.slots 必须是数组，实际=' + JSON.stringify(recipe.slots));
  const forms = await formsList();
  const seen = new Set();
  let lastOrder = -1;
  for (let i = 0; i < recipe.slots.length; i += 1) {
    const slot = recipe.slots[i];
    const at = where + 'slots[' + i + ']';
    assert.ok(slot && typeof slot === 'object' && !Array.isArray(slot), at + ' 必须是对象，实际=' + JSON.stringify(slot));
    assert.equal(typeof slot.candidateId, 'string', at + '.candidateId 必须是字符串，实际=' + JSON.stringify(slot.candidateId));
    assert.ok(slot.candidateId.trim().length > 0, at + '.candidateId 必须非空');
    if (allowedIds) {
      assert.ok(
        allowedIds.has(slot.candidateId),
        at + '.candidateId 必须来自输入候选集合（不编造）：' + JSON.stringify(slot.candidateId) +
          '；允许集合=' + JSON.stringify([...allowedIds]),
      );
    }
    assert.ok(!seen.has(slot.candidateId), at + '.candidateId 在 slots 内不得重复：' + slot.candidateId);
    seen.add(slot.candidateId);
    assert.ok(
      forms.includes(slot.form),
      at + '.form 必须来自 briefForm.FORMS（' + forms.join('/') + '），实际=' + JSON.stringify(slot.form),
    );
    assert.ok(
      Number.isInteger(slot.order) && slot.order >= 0,
      at + '.order 必须是非负整数，实际=' + JSON.stringify(slot.order),
    );
    assert.ok(
      slot.order > lastOrder,
      at + '.order 必须严格升序（呈现顺序唯一），前一个=' + lastOrder + '，当前=' + slot.order,
    );
    lastOrder = slot.order;
    if (slot.text !== undefined) {
      assert.equal(typeof slot.text, 'string', at + '.text 若存在必须是字符串，实际=' + JSON.stringify(slot.text));
      assert.ok(slot.text.trim().length > 0, at + '.text 若存在必须非空（一句话文案）');
    }
  }
  if (expectSlots !== undefined) {
    assert.equal(recipe.slots.length, expectSlots, where + 'slots 数量应为 ' + expectSlots + '，实际=' + recipe.slots.length);
  }
  return recipe;
}

// 校验降级字段显式（不静默）
function assertFallbackExplicit(result, { code = null, reasonRequired = true, label = '' } = {}) {
  const where = label ? label + '：' : '';
  const fb = result && result.recipe ? result.recipe.fallback : undefined;
  assert.ok(fb && typeof fb === 'object' && !Array.isArray(fb), where + '降级时必须显式给 recipe.fallback（不静默）');
  assert.equal(typeof fb.code, 'string', where + 'fallback.code 必须是字符串，实际=' + JSON.stringify(fb.code));
  assert.match(fb.code, /^[a-z][a-z0-9_]*$/, where + 'fallback.code 必须是非空 snake_case，实际=' + JSON.stringify(fb.code));
  if (code) assert.equal(fb.code, code, where + 'fallback.code 应为 ' + code + '，实际=' + JSON.stringify(fb.code));
  if (reasonRequired) {
    assert.equal(typeof fb.reason, 'string', where + 'fallback.reason 必须是非空字符串（显式说明降级原因）');
    assert.ok(fb.reason.trim().length > 0, where + 'fallback.reason 必须非空');
  }
  return fb;
}

async function loadSceneContext() {
  return import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'sceneContext.js')).href);
}

// ---------------- 0) 契约存在性 ----------------
test('T3.1-0 契约存在性：recipeRewrite 可加载且导出 rewriteRecipe', async () => {
  await loadRecipe();
  requireRewrite();
  assert.equal(typeof rewriteRecipe, 'function', 'rewriteRecipe 必须导出为函数；来源=' + String(recipeSource));
});

// ---------------- a) 3 候选 → 3 槽 ----------------
test('T3.1-a 3 候选 → 3 槽位，每条含 candidateId/form/order', async () => {
  await loadRecipe();
  const result = await callRecipe({ actor: ACTOR, scene: 'work', candidates: clone(CANDIDATES_3), now: NOW });
  const recipe = await assertRecipeShape(result, { scene: 'work', allowedIds: IDS_3, expectSlots: 3 });
  assert.deepEqual(
    recipe.slots.map((s) => s.candidateId).sort(),
    [...IDS_3].sort(),
    '3 个合法候选应各出现一次（不丢、不重、不编造）',
  );
  assert.ok(
    recipe.fallback == null,
    '全部候选合法时不应降级（fallback 应为 null/undefined），实际=' + JSON.stringify(recipe.fallback),
  );
});

// ---------------- b) 场景不同 → 配方不同 ----------------
test('T3.1-b 场景不同 → 配方不同（形态或顺序至少一项不同）', async () => {
  await loadRecipe();
  const signature = (recipe) => recipe.slots.map((s) => s.candidateId + ':' + s.form).join('|');
  const commute = await callRecipe({ actor: ACTOR, scene: 'commute', candidates: clone(CANDIDATES_3), now: NOW });
  const work = await callRecipe({ actor: ACTOR, scene: 'work', candidates: clone(CANDIDATES_3), now: NOW });
  const commuteRecipe = await assertRecipeShape(commute, { scene: 'commute', allowedIds: IDS_3, expectSlots: 3, label: 'commute' });
  const workRecipe = await assertRecipeShape(work, { scene: 'work', allowedIds: IDS_3, expectSlots: 3, label: 'work' });
  assert.notEqual(
    signature(commuteRecipe),
    signature(workRecipe),
    '场景必须影响配方：commute 与 work 的 [{candidateId, form}] 序列不得完全相同（形态或顺序至少一项不同）；实际=' +
      signature(commuteRecipe),
  );
});

// ---------------- c) 无候选 → 显式 fallback ----------------
test("T3.1-c 无候选 → slots=[] + fallback.code='no_candidates'（不静默、不抛错）", async () => {
  await loadRecipe();
  const emptyCases = [
    ['空数组', []],
    ['null', null],
    ['undefined', undefined],
  ];
  for (const [label, candidates] of emptyCases) {
    const result = await callRecipe({ actor: ACTOR, scene: 'work', candidates, now: NOW });
    await assertRecipeShape(result, { scene: 'work', expectSlots: 0, label });
    const fb = assertFallbackExplicit(result, { code: 'no_candidates', reasonRequired: false, label });
    assert.equal(fb.code, 'no_candidates', label + "：无候选 fallback.code 必须为 'no_candidates'");
  }
});

// ---------------- d) 不编造 ----------------
test('T3.1-d 不编造：slots.candidateId 全部来自输入候选集合', async () => {
  await loadRecipe();
  // 混入非法条目（无 id / 只有 candidateId 字段 / null），3 个合法候选仍应出槽
  const input = [
    CANDIDATES_3[0],
    { candidateId: 'cand-fake', fact: '只有 candidateId 字段、没有 id 的非法候选（不得被当成 id）' },
    null,
    CANDIDATES_3[1],
    CANDIDATES_3[2],
  ];
  const result = await callRecipe({ actor: ACTOR, scene: 'work', candidates: input, now: NOW });
  const recipe = await assertRecipeShape(result, { scene: 'work', allowedIds: IDS_3, expectSlots: 3 });
  assert.ok(
    !recipe.slots.some((s) => s.candidateId === 'cand-fake'),
    '不得把非法条目的 candidateId 字段当成候选 id 编造进 slots',
  );
  assertFallbackExplicit(result, { reasonRequired: true });
});

// ---------------- e) 降级显式 ----------------
test('T3.1-e 降级显式：非法/重复候选 → fallback 带 code+reason，不静默', async () => {
  await loadRecipe();
  // 重复 id 冲突：同一 id 两条不同 fact
  const conflict = [
    mkCandidate('cand-dup', '第一次出现的候选事实'),
    mkCandidate('cand-other', '另一条候选事实'),
    mkCandidate('cand-dup', '同一 id 但事实冲突的第二条（不得静默复制槽位）'),
  ];
  const conflictResult = await callRecipe({ actor: ACTOR, scene: 'work', candidates: conflict, now: NOW });
  const conflictRecipe = await assertRecipeShape(conflictResult, {
    scene: 'work',
    allowedIds: new Set(['cand-dup', 'cand-other']),
    label: '重复 id',
  });
  assert.ok(
    conflictRecipe.slots.length <= 2,
    '重复 id 冲突后 slots 至多 2 条（同 candidateId 至多出现一次），实际=' +
      JSON.stringify(conflictRecipe.slots.map((s) => s.candidateId)),
  );
  assertFallbackExplicit(conflictResult, { reasonRequired: true, label: '重复 id' });

  // 全部条目非法：非空输入但零可用 → 必须 slots:[] + 显式 fallback（code+reason），不静默
  const allInvalid = [null, {}, { id: '' }, { id: '   ' }, { fact: '无 id 的候选' }];
  const invalidResult = await callRecipe({ actor: ACTOR, scene: 'work', candidates: allInvalid, now: NOW });
  await assertRecipeShape(invalidResult, { scene: 'work', expectSlots: 0, label: '全部非法' });
  assertFallbackExplicit(invalidResult, { reasonRequired: true, label: '全部非法' });
});

// ---------------- f) 纯函数确定性 ----------------
test('T3.1-f 纯函数：同输入同输出且不改写输入', async () => {
  await loadRecipe();
  const input = clone(CANDIDATES_3);
  const before = JSON.stringify(input);
  const first = await callRecipe({ actor: ACTOR, scene: 'commute', candidates: input, now: NOW });
  await assertRecipeShape(first, { scene: 'commute', allowedIds: IDS_3, expectSlots: 3, label: '第一次' });
  const second = await callRecipe({ actor: ACTOR, scene: 'commute', candidates: clone(CANDIDATES_3), now: NOW });
  assert.deepEqual(first, second, '同输入（含 now）两次调用结果必须深相等（纯函数：无随机、不读时钟）');
  assert.equal(JSON.stringify(input), before, 'rewriteRecipe 不得改写输入 candidates');
});

// ---------------- g) 非法场景显式失败 ----------------
test('T3.1-g 非法 scene → 显式 ok:false recipe.invalid_scene（不静默降级）', async () => {
  await loadRecipe();
  const badScenes = ['bogus', '', null, undefined, 42];
  for (const bad of badScenes) {
    const result = await callRecipe({ actor: ACTOR, scene: bad, candidates: clone(CANDIDATES_3), now: NOW });
    assert.ok(result && typeof result === 'object', '非法 scene=' + JSON.stringify(bad) + ' 必须返回结果对象');
    assert.equal(result.ok, false, '非法 scene=' + JSON.stringify(bad) + ' 必须显式 ok:false，实际=' + JSON.stringify(result));
    assert.equal(
      result.code,
      'recipe.invalid_scene',
      '非法 scene=' + JSON.stringify(bad) + " code 必须为 'recipe.invalid_scene'，实际=" + JSON.stringify(result.code),
    );
    assert.ok(
      typeof result.message === 'string' && result.message.trim().length > 0,
      '非法 scene 必须带非空可读 message',
    );
    const slots = result.recipe && Array.isArray(result.recipe.slots) ? result.recipe.slots : [];
    assert.equal(slots.length, 0, '非法 scene 不得静默产出配方槽位（不得降级到默认场景）');
  }
});

// ---------------- h) 两阶段串联 ----------------
test('T3.1-h 两阶段串联：Stage A 选场景 → Stage B 按该场景出配方', async () => {
  await loadRecipe();
  const { createSceneStore, SCENES } = await loadSceneContext();
  const sceneFile = path.join(dir, 'scene-stage-b.json');
  const sceneStore = createSceneStore({ filePath: sceneFile, now: () => NOW });
  const setResult = sceneStore.set(ACTOR, 'commute');
  assert.equal(setResult.ok, true, 'Stage A：设置场景应成功');
  const scene = sceneStore.get(ACTOR).scene;
  assert.ok(SCENES.includes(scene), 'Stage A：读回场景应属于 sceneContext.SCENES，实际=' + JSON.stringify(scene));
  assert.equal(scene, 'commute', 'Stage A：读回场景应为 commute');

  const result = await callRecipe({ actor: ACTOR, scene, candidates: clone(CANDIDATES_3), now: NOW });
  const recipe = await assertRecipeShape(result, { scene, allowedIds: IDS_3, expectSlots: 3, label: '两阶段' });
  assert.equal(recipe.scene, scene, 'Stage B：配方场景必须等于 Stage A 选出的场景');
});

// ---------------- i) A 现状基线（应恒绿） ----------------
test('T3.1-i Stage A 现状基线（应恒绿）：sceneContext 四场景枚举与状态读写可用', async () => {
  const { createSceneStore, SCENES, SCENE_LABEL } = await loadSceneContext();
  for (const s of ['work', 'commute', 'home', 'rest']) {
    assert.ok(SCENES.includes(s), 'Stage A 场景枚举应包含 ' + s + '，实际=' + JSON.stringify(SCENES));
    assert.ok(
      typeof SCENE_LABEL[s] === 'string' && SCENE_LABEL[s].trim().length > 0,
      'Stage A 场景 ' + s + ' 应有非空中文标签',
    );
  }
  const sceneFile = path.join(dir, 'scene-stage-a.json');
  const sceneStore = createSceneStore({ filePath: sceneFile, now: () => NOW });
  assert.equal(sceneStore.get('u-a').scene, null, 'Stage A：未设置时 scene=null（不猜）');
  const setResult = sceneStore.set('u-a', 'rest');
  assert.equal(setResult.ok, true, 'Stage A：设置场景应成功');
  assert.equal(sceneStore.get('u-a').scene, 'rest', 'Stage A：读回已设置的场景');
  assert.equal(sceneStore.get('u-b').scene, null, 'Stage A：actor 隔离（异 actor 读不到）');
});
