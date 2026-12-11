// judge.test.mjs —— judge4 v1 验收：黄金 6/6、不变量 9/9（108 组 × 34 卡）、决策链、A5、标签、契约、静态审计、feed 路由。
// 隔离：临时目录；不读写 .data/；不联网；零模型调用。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
// muse 页脚本已拆到 public/js/muse-core.js / muse-chat.js / muse-pages.js（HTML 只留结构）：
// 静态断言改读「整页源码」= HTML + 按 <script src> 顺序拼接的脚本正文，断言口径不变。
const readMusePageSource = (root) => {
  const publicDir = path.join(root, 'public');
  const html = fs.readFileSync(path.join(publicDir, 'tomorrow-muse.html'), 'utf8');
  const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)]
    .map((m) => fs.readFileSync(path.join(publicDir, m[1].replace(/^\/+/, '')), 'utf8'));
  return [html, ...scripts].join('\n');
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'judge4-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_SCENE_PATH = path.join(dir, 'scene.json');
process.env.TOMORROW_WAKE_PATH = path.join(dir, 'wake.json');
process.env.TOMORROW_SUPPRESSION_PATH = path.join(dir, 'supp.json');
process.env.P5_SESSION_SECRET = 'judge4-test-secret';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(spec, ctx, next) {
      if (spec === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (spec.startsWith('@/')) {
        const base = path.join(ROOT, spec.slice(2));
        for (const c of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(c)) return { url: pathToFileURL(c).href, shortCircuit: true };
      }
      return next(spec, ctx);
    },
  });
}

const { judge4, formOf, PARAMS, STEP_KEYS, VERDICT_TO_DECISION, isValidParams, ENGINE } = await import('./judge4.js');
const { ruleTag, tagsOfTask } = await import('./itemTags.js');
const { REASONS, SILENT_GROUPS, reasonOf } = await import('./reasons/catalog.js');
const D = await import('./decide.js');
const { createWakeStore, dayKeyOf } = await import('./wakeStore.js');
const CARDS = JSON.parse(fs.readFileSync(path.join(HERE, 'golden-vectors', 'b2-cards.json'), 'utf8')).cards;
const SCEN = JSON.parse(fs.readFileSync(path.join(HERE, 'golden-vectors', 'scenarios.json'), 'utf8')).scenarios;

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });

const ALL = [];
for (const capacity of PARAMS.capacity) for (const context of PARAMS.context) for (const relation of PARAMS.relation) for (const timing of PARAMS.timing) ALL.push({ capacity, context, relation, timing });
const dist = (P) => { const n = { keep: 0, reform: 0, defer: 0, drop: 0 }; for (const c of CARDS) n[judge4(c, P).verdict] += 1; return n; };
const REL_RANK = { core: 3, mid: 2, low: 1 };
const RANK = { keep: 3, reform: 2, defer: 1, drop: 0 };

// ---------------- 评测集 ----------------
test('评测集：34 卡、字段合法、只作测试向量', () => {
  assert.equal(CARDS.length, 34);
  for (const c of CARDS) {
    assert.ok(['low', 'mid', 'high'].includes(c.imp) && ['low', 'mid', 'high'].includes(c.cap) && ['core', 'mid', 'low'].includes(c.rel));
    assert.ok(Array.isArray(c.ctx) && c.ctx.length && c.ctx.every((x) => ['工作', '通勤', '居家', '休息'].includes(x)));
  }
  assert.equal(ALL.length, 108);
});

// ---------------- 黄金 6/6 ----------------
for (const s of SCEN) {
  test('黄金场景：' + s.name + ' → ' + s.expect.join('/'), () => {
    const n = dist(s.P);
    assert.deepEqual([n.keep, n.reform, n.defer, n.drop], s.expect);
  });
}

// ---------------- 不变量 9/9 ----------------
test('不变量1 守恒：任意参数下四态之和 = 34', () => {
  for (const P of ALL) { const n = dist(P); assert.equal(n.keep + n.reform + n.defer + n.drop, 34); }
});
test('不变量2 只有「关系」会导致「不给」', () => {
  for (const P of ALL) for (const c of CARDS) assert.equal(judge4(c, P).verdict === 'drop', REL_RANK[c.rel] < REL_RANK[P.relation]);
});
test('不变量3 时机「不行」时一张不给出', () => {
  for (const P of ALL.filter((p) => p.timing === 'no')) { const n = dist(P); assert.equal(n.keep + n.reform, 0); }
});
test('不变量4「不给」数量与容量/情境/时机无关', () => {
  for (const r of PARAMS.relation) assert.equal(new Set(ALL.filter((p) => p.relation === r).map((p) => dist(p).drop)).size, 1);
});
function capChains(fn) {
  for (const context of PARAMS.context) for (const relation of PARAMS.relation) for (const timing of PARAMS.timing) fn(PARAMS.capacity.map((capacity) => ({ capacity, context, relation, timing })));
}
test('不变量5 容量越紧，给出数（现在给+改形态）不增', () => {
  capChains((Ps) => { const d = Ps.map(dist); for (let i = 1; i < 3; i++) assert.ok(d[i].keep + d[i].reform <= d[i - 1].keep + d[i - 1].reform); });
});
test('不变量6 容量越紧，「现在给」数不增（修正1：B2 原样 22 处违例）', () => {
  capChains((Ps) => { const d = Ps.map(dist); for (let i = 1; i < 3; i++) assert.ok(d[i].keep <= d[i - 1].keep, JSON.stringify(Ps[i])); });
});
test('不变量7 逐卡单调：容量越紧，每张卡呈现强度不增', () => {
  capChains((Ps) => { for (const c of CARDS) { const v = Ps.map((P) => RANK[judge4(c, P).verdict]); for (let i = 1; i < 3; i++) assert.ok(v[i] <= v[i - 1], c.id); } });
});
test('不变量8 时机单调：合适→可延后→不行，给出数与完整给出数都不增', () => {
  for (const capacity of PARAMS.capacity) for (const context of PARAMS.context) for (const relation of PARAMS.relation) {
    const d = PARAMS.timing.map((timing) => dist({ capacity, context, relation, timing }));
    for (let i = 1; i < 3; i++) { assert.ok(d[i].keep <= d[i - 1].keep); assert.ok(d[i].keep + d[i].reform <= d[i - 1].keep + d[i - 1].reform); }
  }
});
test('不变量9「可延后」真正起作用：11/36 组合（修正2：B2 原样 0/36，伪功能）', () => {
  let effective = 0;
  for (const P of ALL.filter((p) => p.timing === 'later')) if (JSON.stringify(dist(P)) !== JSON.stringify(dist({ ...P, timing: 'yes' }))) effective += 1;
  assert.equal(effective, 11);
});

// ---------------- 结构化输出 ----------------
test('输出结构：verdict/code/steps 6 步齐全，每步 pass|decide|skip，恰一步 decide（keep 无 decide）', () => {
  for (const P of ALL) for (const c of CARDS) {
    const j = judge4(c, P);
    assert.ok(REASONS[j.code], j.code);
    assert.deepEqual(j.steps.map((s) => s.key).sort(), [...STEP_KEYS].sort());
    const dec = j.steps.filter((s) => s.status === 'decide').length;
    assert.equal(dec, j.verdict === 'keep' ? 0 : 1);
  }
});
test('形态：每个 verdict 唯一对应一种形态（reform→一句话，其余→完整）', () => {
  assert.equal(formOf('reform'), 'one');
  for (const v of ['keep', 'defer', 'drop']) assert.equal(formOf(v), 'full');
});
test('词表分层：verdict ↔ L3 decision 一一对应', () => {
  assert.deepEqual(VERDICT_TO_DECISION, { keep: 'give_now', reform: 'give_brief', defer: 'later', drop: 'skip' });
  assert.equal(new Set(Object.values(VERDICT_TO_DECISION)).size, 4);
});
test('修正1：「满了」时非高重要度且适配的卡改形态（CAP_TIGHT）', () => {
  const c = { imp: 'low', cap: 'low', ctx: ['工作'], rel: 'core' };
  assert.equal(judge4(c, { capacity: 'full', context: 'work', relation: 'core', timing: 'yes' }).code, 'CAP_TIGHT');
  assert.equal(judge4(c, { capacity: 'tight', context: 'work', relation: 'core', timing: 'yes' }).code, 'CAP_TIGHT');
});
test('修正2：「可延后」= 先给一句（非高重要度 keep → reform；高重要度仍 keep）', () => {
  const P = { capacity: 'ok', context: 'work', relation: 'core', timing: 'later' };
  assert.equal(judge4({ imp: 'mid', cap: 'low', ctx: ['工作'], rel: 'core' }, P).code, 'TIMING_LATER');
  assert.equal(judge4({ imp: 'high', cap: 'low', ctx: ['工作'], rel: 'core' }, P).verdict, 'keep');
});
test('参数校验 isValidParams', () => {
  assert.equal(isValidParams({ capacity: 'ok', context: 'home', relation: 'core', timing: 'yes' }), true);
  assert.equal(isValidParams({ capacity: 'ok', context: 'party', relation: 'core', timing: 'yes' }), false);
  assert.equal(isValidParams(null), false);
});

// ---------------- 理由码目录 ----------------
test('理由码：每个 code 都有中文模板与可撤回标记；无评分/百分比字样', () => {
  for (const [code, r] of Object.entries(REASONS)) {
    assert.equal(typeof r.revocable, 'boolean', code);
    const t = r.text({ wantRel: '核心', itemRel: '外围', itemCtx: '工作', here: '居家', capacity: 'full', param: '容量', source: 'default', status: 'failed' });
    assert.ok(t && /[一-龥]/.test(t), code);
    assert.doesNotMatch(t, /\d+%|分数|评分|置信|排名|连续\d+天/);
  }
  assert.throws(() => reasonOf('NOPE'));
});
test('理由码：「今天没说的」分组覆盖全部延后/不给理由码', () => {
  const groups = new Set(SILENT_GROUPS.map((g) => g.group));
  for (const code of ['TIMING_NO', 'CAP_OVER', 'CTX_MISMATCH', 'REL_TOO_FAR', 'USER_NOT_INTERESTED', 'USER_DISMISS', 'USER_DEFERRED', 'SUPPRESSED', 'EXEC_FAILED']) assert.ok(groups.has(REASONS[code].group), code);
});

// ---------------- 标签器 ----------------
test('标签器：关键词命中回显，tagSource=rule，无置信度', () => {
  const t = ruleTag('明天上午整理供应商报价方案');
  assert.equal(t.imp, 'high'); assert.equal(t.cap, 'high'); assert.ok(t.ctx.includes('工作'));
  assert.equal(t.tagSource, 'rule'); assert.ok(t.tagWhy.some((w) => w.includes('报价')));
  assert.equal('confidence' in t, false);
});
test('标签器：未命中 → 低/低/工作（默认），不编造', () => {
  const t = ruleTag('嗯');
  assert.deepEqual([t.imp, t.cap, t.ctx], ['low', 'low', ['工作']]);
});
test('J4 用户自有任务恒为核心层：任意参数下 origin=mine 的「不给」为 0', () => {
  const texts = ['给张总回电话', '周末陪孩子游泳', '写季度报告', '买牛奶', '地铁上听完录音'];
  for (const txt of texts) {
    const tags = tagsOfTask({ name: txt, result: { title: txt, items: [{ what: txt }] }, description: txt });
    assert.equal(tags.rel, 'core'); assert.equal(tags.origin, 'mine');
    for (const P of ALL) assert.notEqual(judge4(tags, P).verdict, 'drop');
  }
});

// ---------------- 状态来源 A5（红线 4） ----------------
const st = (params, source, samples = {}) => ({ params, source, samples });
const lowWork = { imp: 'low', cap: 'high', ctx: ['工作'], rel: 'core' };
test('Q1 裁决：关系太远不再「不给」→ 延后进 REL_TOO_FAR 分组（引擎原判 drop 留在 rawVerdict）', () => {
  const s = st({ capacity: 'ok', context: 'work', relation: 'core', timing: 'yes' }, { capacity: 'explicit', context: 'explicit', relation: 'explicit', timing: 'explicit' });
  const j = D.judgeWithState({ imp: 'low', cap: 'low', ctx: ['工作'], rel: 'low' }, s);
  assert.equal(j.rawVerdict, 'drop'); assert.equal(j.verdict, 'defer'); assert.equal(j.code, 'REL_TOO_FAR');
  for (const P of ALL) for (const c of CARDS) assert.notEqual(D.judgeWithState(c, st(P, { capacity: 'explicit', context: 'explicit', relation: 'explicit', timing: 'explicit' })).verdict, 'drop', '产品层：只有禁忌/屏蔽/显式反馈能不给');
});
test('A5 default 来源：延后/不给一律降为改形态（只改形态，不筛掉）', () => {
  const s = st({ capacity: 'full', context: 'home', relation: null, timing: 'no' }, { capacity: 'default', context: 'default', relation: 'default', timing: 'default' });
  for (const c of CARDS) { const j = D.judgeWithState(c, s); assert.ok(['keep', 'reform'].includes(j.verdict), c.id); }
});
test('A5 inferred 且样本 <10：容量超出也不延后，带「没经你确认」修饰理由', () => {
  const s = st({ capacity: 'full', context: 'work', relation: null, timing: 'yes' }, { capacity: 'inferred', context: 'explicit', relation: 'default', timing: 'default' }, { capacity: 3 });
  const j = D.judgeWithState(lowWork, s);
  assert.equal(j.rawVerdict, 'defer'); assert.equal(j.verdict, 'reform');
  assert.ok(j.modifiers.some((m) => m.code === 'STATE_UNCONFIRMED'));
});
test('A5 inferred 且样本 ≥10：推断可以筛（全效）', () => {
  const s = st({ capacity: 'full', context: 'work', relation: null, timing: 'yes' }, { capacity: 'inferred', context: 'explicit', relation: 'default', timing: 'default' }, { capacity: 10 });
  assert.equal(D.judgeWithState(lowWork, s).verdict, 'defer');
});
test('A5 explicit：全效（情境不符 → 延后）', () => {
  const s = st({ capacity: 'ok', context: 'home', relation: null, timing: 'yes' }, { capacity: 'explicit', context: 'explicit', relation: 'default', timing: 'default' });
  assert.equal(D.judgeWithState({ imp: 'low', cap: 'low', ctx: ['工作'], rel: 'core' }, s).verdict, 'defer');
});
test('A5 explicit 时机不行：一张不给出', () => {
  const s = st({ capacity: 'ok', context: 'work', relation: null, timing: 'no' }, { capacity: 'explicit', context: 'explicit', relation: 'default', timing: 'explicit' });
  for (const c of CARDS) assert.ok(!['keep', 'reform'].includes(D.judgeWithState(c, s).verdict));
});
test('A5 canFilter 规则', () => {
  assert.equal(D.canFilter('capacity', st({}, { capacity: 'explicit' })), true);
  assert.equal(D.canFilter('capacity', st({}, { capacity: 'inferred' }, { capacity: 9 })), false);
  assert.equal(D.canFilter('capacity', st({}, { capacity: 'default' })), false);
  assert.equal(D.MIN_SAMPLES, 10);
});
test('未设情境/关系：不按情境/关系判断（步骤文案如实）', () => {
  const s = st({ capacity: 'ok', context: null, relation: null, timing: 'yes' }, { capacity: 'explicit', context: 'default', relation: 'default', timing: 'default' });
  const j = D.judgeWithState({ imp: 'low', cap: 'low', ctx: ['居家'], rel: 'low' }, s);
  assert.equal(j.verdict, 'keep');
  assert.ok(j.steps.some((x) => x.text.includes('情境未设'))); assert.ok(j.steps.some((x) => x.text.includes('关系范围未设')));
});

// ---------------- 状态解析 D2 ----------------
test('D2 x-tomorrow-state 解析：合法值生效', () => {
  assert.deepEqual(D.parseStateHeader('capacity=tight;context=home;relation=mid;timing=later'), { capacity: 'tight', context: 'home', relation: 'mid', timing: 'later' });
});
test('D2 非法值/未知键忽略，零副作用', () => {
  assert.deepEqual(D.parseStateHeader('capacity=huge;context=party;foo=bar;timing=no'), { timing: 'no' });
  assert.deepEqual(D.parseStateHeader(null), {});
  assert.deepEqual(D.parseStateHeader(''), {});
  assert.deepEqual(D.parseStateHeader(';;=;capacity'), {});
});
test('resolveUserState：显式头 > 场景状态 > 未设；容量规则推断带样本数', () => {
  const tasks = Array.from({ length: 6 }, (_, i) => ({ id: 't' + i, taskType: 'plan', status: 'succeeded', disposition: 'pending', createdAt: new Date().toISOString() }));
  const a = D.resolveUserState({ header: {}, scene: 'home', tasks });
  assert.equal(a.params.context, 'home'); assert.equal(a.source.context, 'explicit');
  assert.equal(a.params.capacity, 'full'); assert.equal(a.source.capacity, 'inferred'); assert.equal(a.samples.capacity, 6);
  assert.equal(a.params.timing, 'yes'); assert.equal(a.source.timing, 'default');
  assert.equal(a.params.relation, null);
  const b = D.resolveUserState({ header: { context: 'rest', capacity: 'ok' }, scene: 'home', tasks });
  assert.equal(b.params.context, 'rest'); assert.equal(b.source.capacity, 'explicit');
  const c = D.resolveUserState({ header: {}, scene: 'party', tasks: [] });
  assert.equal(c.params.context, null);
});

// ---------------- 决策链（decideTask） ----------------
const mkTask = (id, text, extra = {}) => ({ id, name: text, description: text, taskType: 'plan', status: 'succeeded', disposition: 'pending', createdAt: new Date().toISOString(), result: { title: text, items: [{ what: text }], evidence: { sourceText: text, quotes: [text] }, uncertainties: [] }, ...extra });
function fakeFb({ states = {}, kinds = {}, items = {} } = {}) {
  return {
    getTaskState: ({ taskId }) => states[taskId] || null,
    feedbackKindsFor: ({ taskId }) => kinds[taskId] || [],
    listFeedback: ({ taskId }) => items[taskId] || [],
    listFeedbackS: () => [],
    shadowSource: () => [],
  };
}
const baseCtx = (over = {}) => ({
  actor: 'demo-operator', now: Date.now(), fbS: over.fbS || fakeFb(), suppressionRules: over.rules || [], concise: !!over.concise,
  state: over.state || st({ capacity: 'ok', context: 'work', relation: null, timing: 'yes' }, { capacity: 'explicit', context: 'explicit', relation: 'default', timing: 'default' }),
  wakes: over.wakes || new Map(),
});
const t1 = mkTask('plan-a', '整理供应商报价');
test('链① 禁提：不进 feed', () => { assert.equal(D.decideTask(t1, baseCtx({ fbS: fakeFb({ states: { 'plan-a': { state: 'muted' } } }) })), null); });
test('链② 执行未成功 → skip（EXEC_FAILED）', () => {
  for (const status of ['failed', 'running', 'queued']) { const it = D.decideTask({ ...t1, status }, baseCtx()); assert.equal(it.decision, 'skip'); assert.equal(it.judgment.code, 'EXEC_FAILED'); }
});
test('链③ 忽略 → skip，理由可撤回', () => {
  const it = D.decideTask(t1, baseCtx({ fbS: fakeFb({ kinds: { 'plan-a': ['dismiss'] } }) }));
  assert.equal(it.decision, 'skip'); assert.match(it.reason, /你之前忽略过/); assert.equal(it.judgment.group, 'USER_MARKED');
  assert.equal(it.judgment.importance, 'important');
});
test('链③ 不感兴趣 → skip', () => {
  const it = D.decideTask(t1, baseCtx({ fbS: fakeFb({ kinds: { 'plan-a': ['not_interested'] } }) }));
  assert.equal(it.decision, 'skip'); assert.equal(it.judgment.code, 'USER_NOT_INTERESTED');
});
test('链④ 唤醒优先于参数（时机不行也给），且不被偏好/影子压', () => {
  const ctx = baseCtx({ concise: true, wakes: new Map([['plan-a', {}]]), state: st({ capacity: 'full', context: 'rest', relation: null, timing: 'no' }, { capacity: 'explicit', context: 'explicit', relation: 'default', timing: 'explicit' }) });
  const it = D.decideTask(t1, ctx);
  assert.equal(it.decision, 'give_now'); assert.equal(it.judgment.woken, true); assert.equal(it.judgment.code, 'USER_WAKE');
});
test('链④ 稍后 → later（USER_DEFERRED，到期恢复）', () => {
  const until = Date.now() + 3600e3;
  const it = D.decideTask(t1, baseCtx({ fbS: fakeFb({ states: { 'plan-a': { state: 'deferred', deferredUntil: until } } }) }));
  assert.equal(it.decision, 'later'); assert.equal(it.deferredUntil, until);
  const exp = D.decideTask(t1, baseCtx({ fbS: fakeFb({ states: { 'plan-a': { state: 'deferred', deferredUntil: Date.now() - 1 } } }) }));
  assert.notEqual(exp.decision, 'later', '到期自动恢复');
});
test('链④ 已完成 → 一句话形态', () => {
  const it = D.decideTask({ ...t1, disposition: 'done' }, baseCtx());
  assert.equal(it.decision, 'give_brief'); assert.equal(it.judgment.form, 'one'); assert.equal(it.judgment.code, 'DONE');
});
test('链⑤ 四参数：情境不符的非重要任务 → 延后，进「换个场合」分组', () => {
  const it = D.decideTask(mkTask('plan-b', '买牛奶'), baseCtx({ state: st({ capacity: 'ok', context: 'work', relation: null, timing: 'yes' }, { capacity: 'explicit', context: 'explicit', relation: 'default', timing: 'default' }) }));
  assert.equal(it.decision, 'later'); assert.equal(it.judgment.group, 'CTX_MISMATCH');
  assert.equal(it.judgment.params.source.context, 'explicit');
});
test('链⑥ 偏好简洁：keep → reform（旧行为保持）', () => {
  const it = D.decideTask(t1, baseCtx({ concise: true }));
  assert.equal(it.decision, 'give_brief'); assert.ok(it.judgment.reasons.some((r) => r.code === 'PREF_CONCISE'));
});
test('链⑧ 屏蔽链最后拦截 → skip，带撤回入口', () => {
  const rule = { id: 'sup-1', actor: 'demo-operator', scope: 'task', taskId: 'plan-a', reason: 'x', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 864e5).toISOString(), revocable: true };
  const it = D.decideTask(t1, baseCtx({ rules: [rule] }));
  assert.equal(it.decision, 'skip'); assert.equal(it.suppressed, true); assert.equal(it.suppressionId, 'sup-1'); assert.equal(it.judgment.code, 'SUPPRESSED');
});
test('decideFeed：守恒（给出+没说=总数−禁提），分组只含延后/不给', () => {
  const ts = [mkTask('p1', '整理供应商报价'), mkTask('p2', '买牛奶'), mkTask('p3', '周末陪孩子游泳'), { ...mkTask('p4', '写周报'), status: 'failed' }, mkTask('p5', '回电话')];
  const ctx = baseCtx({ fbS: fakeFb({ states: { p5: { state: 'muted' } } }) });
  const out = D.decideFeed(ts, ctx);
  const c = out.counts;
  assert.equal(c.keep + c.reform + c.defer + c.drop, ts.length - 1);
  const silentIds = out.silent.flatMap((g) => g.ids);
  for (const id of silentIds) assert.ok(['later', 'skip'].includes(out.items.find((x) => x.id === id).decision));
  assert.equal(silentIds.length, c.defer + c.drop);
  assert.equal(out.state.engine, 'judge4');
});

// ---------------- 唤醒存储 D6 ----------------
test('唤醒：当日有效，次日失效；可撤回', () => {
  let now = new Date('2026-11-30T10:00:00').getTime();
  const ws = createWakeStore({ filePath: path.join(dir, 'w1.json'), now: () => now });
  assert.equal(ws.wake('a', 't1').ok, true);
  assert.ok(ws.activeFor('a', now).has('t1'));
  assert.equal(ws.activeFor('b', now).size, 0, '按 actor 隔离');
  now += 864e5;
  assert.equal(ws.activeFor('a', now).size, 0, '次日恢复参数判断');
  now -= 864e5;
  assert.deepEqual(ws.revoke('a', 't1'), { ok: true, removed: true });
  assert.equal(ws.activeFor('a', now).size, 0);
  assert.equal(dayKeyOf(new Date('2026-01-02T03:04:05').getTime()), '2026-01-02');
});
test('唤醒：文件损坏 fail-closed（抛错，不伪造空态）', () => {
  const fp = path.join(dir, 'w2.json'); fs.writeFileSync(fp, '{bad');
  assert.throws(() => createWakeStore({ filePath: fp }).activeFor('a'));
});

// ---------------- 静态审计 ----------------
test('静态审计：judge/** 零模型依赖、零网络', () => {
  for (const f of ['judge4.js', 'itemTags.js', 'decide.js', 'wakeStore.js', '../../store/wakeStore.js', 'reasons/catalog.js']) {
    const src = fs.readFileSync(path.join(HERE, f), 'utf8');
    assert.doesNotMatch(src, /ports\/model|lib\/llm|plannerGateway|fetch\(|deepseek/i, f);
  }
});
test('静态审计：概念样本 34 卡不进产品 UI', () => {
  const ui = readMusePageSource(ROOT);
  assert.doesNotMatch(ui, /b2-cards|golden-vectors|good-morning/);
});
test('静态审计：feed 路由保持瘦入口、服务一次判定并且不引用旧三态 context', () => {
  const src = fs.readFileSync(path.join(ROOT, 'app', 'api', 'tomorrow', 'feed', 'route.js'), 'utf8');
  const handler = src.slice(src.indexOf('export async function GET'));
  assert.ok(handler.trim().split('\n').length <= 15);
  assert.match(handler, /readTodayFeed\(v\.actor,/);
  const service = fs.readFileSync(path.join(ROOT, 'server', 'tomorrow', 'application', 'feed.js'), 'utf8');
  assert.match(service, /readJudgedFeed\(input, brakeReviews\)/);
  const readModel = fs.readFileSync(path.join(ROOT, 'server', 'tomorrow', 'readModels', 'feed.js'), 'utf8');
  assert.equal((readModel.match(/decideFeed\(tasks, ctx\)/g) || []).length, 1);
  assert.doesNotMatch(src, /applyContext|contextDecision/);
  assert.doesNotMatch(service, /applyContext|contextDecision/);
  assert.doesNotMatch(readModel, /applyContext|contextDecision/);
});

// ---------------- feed 路由（真实调用） ----------------
const { store } = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'index.js')).href);
const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const feedRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'feed', 'route.js')).href);
const { createSceneStore } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'sceneContext.js')).href);
const TOKEN = auth.issueSession('demo-operator');
const req = (hdr = {}) => ({ method: 'GET', url: 'http://x/api/tomorrow/feed', headers: { get: (k) => { k = String(k).toLowerCase(); return k === 'x-p5-session' ? TOKEN : (hdr[k] ?? null); } } });
function seed(id, title, when = null, createdAt) {
  store.tasks.remove(id);
  store.tasks.create({ id, name: title, description: title, status: 'queued', taskType: 'plan', createdAt });
  const cl = store.tasks.claimQueued({ now: Date.now(), leaseMs: 60000, workerId: 'w', taskId: id });
  store.tasks.finishRun({ taskId: id, leaseToken: cl.lease_token, status: 'succeeded', result: { title, items: [{ what: title, when }], uncertainties: [], evidence: { sourceText: title, quotes: [title] }, runId: 'run-' + id } });
}
const snapshotDir = () => fs.readdirSync(dir).filter((f) => !/sqlite|\.db/.test(f)).map((f) => { const p = path.join(dir, f); return f + ':' + (fs.statSync(p).isFile() ? fs.readFileSync(p, 'utf8').length : 'd'); }).sort().join('|');
const skip = typeof module.registerHooks === 'function' ? false : 'no registerHooks';

test('输出契约：保留旧字段 + judgment 结构化（无评分/置信度字段）', { skip }, async () => {
  seed(t1.id, t1.name);
  const response = await feedRoute.GET(req());
  assert.equal(response.status, 200);
  const it = (await response.json()).items.find(item => item.id === t1.id);
  for (const k of ['id', 'brief', 'decision', 'reason', 'source', 'title', 'executionStatus', 'disposition', 'taskState', 'feedbackKinds', 'feedbackItems', 'shadow', 'feedbackPolicy']) assert.ok(k in it, k);
  for (const k of ['engine', 'version', 'verdict', 'form', 'code', 'reasons', 'steps', 'params', 'tags']) assert.ok(k in it.judgment, k);
  assert.equal(it.judgment.engine, 'judge4'); assert.equal(it.judgment.version, 'v1');
  assert.doesNotMatch(JSON.stringify(it.judgment), /"(score|confidence|percent|rank|streak)"/i);
  assert.doesNotMatch(it.reason, /OWN/);
});

test('feed 路由：返回 judgment（engine/params/source/counts/silent），条目带 judgment', { skip }, async () => {
  seed('plan-r1', '整理供应商报价方案'); seed('plan-r2', '周末陪孩子游泳');
  const r = await feedRoute.GET(req());
  const b = await r.json();
  assert.equal(r.status, 200);
  assert.equal(b.judgment.engine, 'judge4');
  assert.ok(b.judgment.counts && b.judgment.source);
  assert.equal(b.items.find((it) => it.id === 'plan-r1').judgment.importance, 'important');
  assert.equal(b.items.find((it) => it.id === 'plan-r2').judgment.importance, 'not_important');
  for (const it of b.items) { assert.ok(it.judgment && it.judgment.steps.length >= 1); assert.equal(it.judgment.tags.rel, 'core'); }
});
test('feed 路由：GET 零写入（状态目录前后一致）', { skip }, async () => {
  const before = snapshotDir();
  await feedRoute.GET(req({ 'x-tomorrow-state': 'capacity=full;context=rest;timing=no' }));
  await feedRoute.GET(req());
  assert.equal(snapshotDir(), before);
});
test('feed 路由：情境 4 档（home 生效），显式头覆盖场景', { skip }, async () => {
  createSceneStore().set('demo-operator', 'home');
  const b = await (await feedRoute.GET(req())).json();
  assert.equal(b.judgment.params.context, 'home'); assert.equal(b.judgment.source.context, 'explicit');
  const work = b.items.find((x) => x.id === 'plan-r1');
  assert.equal(work.decision, 'give_brief', '工作类重要任务在居家 → 压成一句（不丢）');
  const b2 = await (await feedRoute.GET(req({ 'x-tomorrow-state': 'context=work' }))).json();
  assert.equal(b2.judgment.params.context, 'work');
  assert.equal(b2.items.find((x) => x.id === 'plan-r2').decision, 'later', '居家类小事在工作时 → 延后');
});
test('feed 路由：时机不行（显式）→ 一张不给出；你自己的任务不被丢（无 skip）', { skip }, async () => {
  const b = await (await feedRoute.GET(req({ 'x-tomorrow-state': 'timing=no;relation=core' }))).json();
  assert.equal(b.judgment.counts.keep + b.judgment.counts.reform, 0);
  assert.equal(b.items.filter((x) => x.decision === 'skip').length, 0);
  assert.ok(b.judgment.silent.some((g) => g.group === 'TIMING_NO'));
});
test('feed 路由：未认证 401', { skip }, async () => {
  const r = await feedRoute.GET({ method: 'GET', url: 'http://x', headers: { get: () => null } });
  assert.equal(r.status, 401);
});

test('真实 Feed：同一紧急任务可呈现、可等待、禁提后即使唤醒仍无主动卡片', { skip }, async () => {
  const id = 'plan-cross-timing';
  seed(id, '准备客户演示截止材料', '今天');
  const params = 'capacity=ok;context=work;relation=low';
  const read = async (extra = '') => {
    const response = await feedRoute.GET(req({ 'x-tomorrow-state': params + extra }));
    assert.equal(response.status, 200);
    return response.json();
  };
  const from = (feed) => feed.items.find((item) => item.id === id);
  const now = from(await read());
  assert.equal(now.calendarDayOffset, 0);
  assert.equal(now.calendarRelation, 'today');
  assert.equal(now.behavior, 'warn');
  assert.equal(now.behaviorSource, 'rule');
  assert.equal(now.decision, 'give_now');
  assert.equal(now.judgment.params.source.timing, 'derived');
  assert.equal(now.deliveryState, 'push');

  const laterFeed = await read(';timing=no');
  const later = from(laterFeed);
  assert.equal(later.behavior, 'warn');
  assert.equal(later.deliveryAction, 'wait');
  assert.equal(later.judgment.params.source.timing, 'explicit');
  assert.equal(later.judgment.params.timing, 'no');
  assert.equal(later.decision, 'later');
  assert.equal(later.deliveryState, 'deferred_dnd');
  assert.equal(later.judgment.code, 'TIMING_NO');
  assert.ok(laterFeed.judgment.silent.some(g => g.group === 'TIMING_NO' && g.ids.includes(id)));
  assert.equal(from(await read(';timing=yes')).decision, 'give_now');

  const { createSuppressionStore } = await import('../suppression.js');
  const { defaultFeedbackStore } = await import('../feedback.js');
  assert.equal(createWakeStore().wake('demo-operator', id).ok, true);
  const suppression = createSuppressionStore().create({ actor:'demo-operator', scope:'task', taskId:id, reason:'用户屏蔽' });
  assert.equal(suppression.ok, true);
  const hidden = from(await read());
  assert.equal(hidden.judgment.group, 'SUPPRESSED');
  assert.equal(hidden.deliveryState, 'suppressed');
  assert.equal(hidden.suppressionId, suppression.rule.id);
  assert.equal(hidden.deliveryAction, 'withhold');
  assert.equal(defaultFeedbackStore().setTaskState({actor:'demo-operator',taskId:id,state:'muted'}).ok, true);
  const banned = await read();
  assert.equal(from(banned), undefined);
  assert.ok(!banned.judgment.silent.some(g => g.ids.includes(id)));
});

test('真实 Feed：屏蔽存储损坏时明确失败，返回体不含卡片', { skip }, async () => {
  const file = process.env.TOMORROW_SUPPRESSION_PATH;
  const previous = fs.existsSync(file) ? fs.readFileSync(file) : null;
  try {
    fs.writeFileSync(file, 'broken suppression');
    const response = await feedRoute.GET(req());
    assert.equal(response.status, 503);
    const payload = await response.json();
    assert.equal(payload.ok, false);
    assert.equal(payload.code, 'suppression.storage_error');
    assert.equal(payload.items, undefined);
  } finally {
    if (previous) fs.writeFileSync(file, previous);
    else fs.unlinkSync(file);
  }
});

test('真实 Feed：安全规则降档后，前端形态、裁决、投递状态和计数使用同一结果', { skip }, async () => {
  const id = 'plan-risk-reform';
  seed(id, '你应该马上联系王总', '今天');
  const response = await feedRoute.GET(req({ 'x-tomorrow-state': 'capacity=ok;context=work;timing=yes' }));
  assert.equal(response.status, 200);
  const payload = await response.json();
  const item = payload.items.find(entry => entry.id === id);
  assert.equal(item.safety.filtered, true);
  assert.equal(item.decision, 'give_brief');
  assert.equal(item.deliveryAction, 'present');
  assert.equal(item.deliveryState, 'pending');
  assert.equal(item.judgment.form, 'one');
  assert.equal(item.judgment.decision, item.decision);
  assert.ok(item.judgment.reasons.some(r => r.code === 'risk_filter'));
  assert.equal(payload.judgment.counts.reform, payload.items.filter(entry => entry.decision === 'give_brief').length);
});

test('由近期打断或身体状态推断的参数不覆盖显式选择，也不获得筛掉信息的权限', () => {
  const stateHints = { capacity:'tight', timing:'later', timingWhy:'今天少打扰' };
  const inferred = D.resolveUserState({ stateHints });
  assert.equal(inferred.source.timing, 'inferred');
  assert.equal(inferred.source.capacity, 'inferred');
  assert.equal(D.canFilter('capacity', inferred), false);
  const selected = D.resolveUserState({ stateHints, header:{ capacity:'ok', timing:'no' } });
  assert.equal(selected.params.timing, 'no');
  assert.equal(selected.source.timing, 'explicit');
  assert.equal(selected.timingWhy, undefined);
  assert.equal(selected.params.capacity, 'ok');
});

test('手动与守护共用的候选入口：超出最近 100 条的老任务仍能参与公平排序，延后任务始终拦住', async (t) => {
  const { readPushCandidates } = await import('../pushCandidates.js');
  const actor = 'fairness-test';
  const now = new Date(2026, 11, 1, 12).getTime();
  const oldId = 'fair-old', deferredId = 'fair-deferred', recentId = 'fair-recent';
  const fillers = Array.from({ length: 100 }, (_, index) => 'fair-filler-' + index);
  t.after(() => { for (const id of [oldId, deferredId, recentId, ...fillers]) store.tasks.remove(id); });
  seed(oldId, '等待中的旧任务', null, '2000-01-01T00:00:00.000Z');
  seed(deferredId, '已经点过稍后', null, '1999-01-01T00:00:00.000Z');
  store.tasks.update(deferredId, { disposition: 'deferred' });
  for (const id of fillers) store.tasks.create({ id, name: '非推送任务', taskType: 'other' });
  seed(recentId, '新任务', null, new Date(now).toISOString());
  const legacy = readPushCandidates({ actor, now, strategy: 'none' });
  assert.ok(legacy.entries.some(({ taskId }) => taskId === recentId));
  assert.ok(!legacy.entries.some(({ taskId }) => taskId === oldId));
  const ranked = readPushCandidates({ actor, now, strategy: 'aged_fairness' });
  assert.deepEqual(ranked.entries[0], { taskId: oldId });
  assert.ok(!ranked.entries.some(({ taskId }) => taskId === deferredId));
  assert.ok(ranked.held.some((entry) => entry.taskId === deferredId && entry.hold));
});

test('同日已发的首批 100 个任务让出位置给第 101 个；其他 owner 与日期独立', async (t) => {
  const { readPushCandidates } = await import('../pushCandidates.js');
  const { createPushService } = await import('../pushService.js');
  const pushService = createPushService({ env: { PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'fair-sends.json') } });
  const now = new Date(2026, 11, 1, 12).getTime();
  const actor = 'fair-deliveries';
  const ids = Array.from({ length: 101 }, (_, i) => 'fair-send-' + i);
  t.after(() => { for (const id of ids) store.tasks.remove(id); });
  for (const id of ids) seed(id, '等待提醒', null, '1995-01-01T00:00:00.000Z');
  const collect = (overrides = {}) => readPushCandidates({ actor, now, strategy: 'aged_fairness', pushService, ...overrides });
  const first = collect();
  assert.equal(first.entries.length, 100);
  const pending = new Set(ids);
  for (const { taskId } of first.entries) {
    assert.equal(pending.delete(taskId), true);
    assert.equal(pushService.markSent(pushService.dedupKeyOf({ actor, taskId, nowMs: now })).ok, true);
  }
  const fixtureIds = new Set(ids);
  const second = collect();
  assert.deepEqual(second.entries.filter((e) => fixtureIds.has(e.taskId)).map((e) => e.taskId), [...pending]);
  for (const overrides of [{ actor: 'another-owner' }, { now: now + 86400000 }]) {
    assert.equal(collect(overrides).entries.filter((e) => fixtureIds.has(e.taskId)).length, 100);
  }
  fs.writeFileSync(pushService.filePath, '{');
  assert.equal(collect().ok, false);
});
