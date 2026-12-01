// ds-batch4-a9-events.test.mjs —— T4.4 A9 事件层接线（五行为标签写入 tags.behavior）DSH 冻结反例
// 基线：d5076af（全量 1493 绿 + 12 组绿反例 + 批次3 五组冻结反例）。本文件只写断言，不改产品代码。
//
// 用途：TDD 红灯——A9 纯函数已就绪（server/tomorrow/judge/behaviorTag.js 五类 inform/warn/feedback/
//       answer/wait + 优先级 + 低置信不硬猜），且 plan 入口半接（d52e147 只在 recordPlanConfirmed 里
//       追加 tags.behavior），但事件核心写入口 recordEvent 与 calendar 等生产入口仍未写 tags.behavior。
//       → 本文件 a/b/d/e 断言失败（红，原因是功能缺失，不是夹具/语法错误）；0/0b/c 现在应绿（基线/半接/防误标），
//         接线后 7/7 绿。Codex 按本文件头契约接线后，同一命令复跑即可验收。
//
// ============================== 冻结契约（Codex 按此接线） ==============================
// 【目标行为（A9 行为标签 → 事件层）】
//   事件层写入时按 judge/behaviorTag.tagBehavior 对事件原文判定五类行为
//   inform(告知) / warn(提醒) / feedback(反馈) / answer(答复) / wait(等待)，
//   把判定结果落到事件 tags.behavior；读回事件应含 tags.behavior 且值 ∈ 五值枚举；
//   无行为特征的输入不得强行打标。
//
// 1) 写入位置：server/tomorrow/events/record.js 的 recordEvent(input) 在 INSERT 前完成判定并落库。
//    recordEvent 是事件层唯一写入口，所有 ingest 入口（plan / memory / taboo / calendar / relation /
//    feedback）应自动继承；因此「recordEvent 直调（绕过 ingest）」也必须打标——这是 a/b/d 的口径。
//    （也允许同时在 ingest 的 buildTags 里接，但不得只接 ingest 而不接 recordEvent。）
// 2) 判定来源唯一：必须调用 judge/behaviorTag.js 的 tagBehavior（同一套规则与优先级），不得另造第二套
//    行为规则；事件里的 value 应与 tagBehavior({ text: 同一事件原文 }).behavior 一致。
// 3) 落库形状：tags.behavior 新增子字段（不得塞进 T1–T9 任一维、不替代 T5 intent、不新造 T10）。
//    推荐形状与已接的 plan 入口一致：{ value, label, confidence, basis, source:'rule' }。
//    本文件强校验 value 语义（读取归一化：对象取 .value，字符串原样），不强制附加字段，
//    使「最小实现（字符串 / 仅 value 对象）」也能通过；但 value 必须是五值之一。
//    （附加字段的溯源口径由既有 a9-event-behavior.test.mjs 对 plan 入口冻结，本文件不重复。）
// 4) 不误标：tagBehavior 判空（behavior===''，如空文本或纯陈述无特征）时不得写入五值标签。
//    tags.behavior 缺省 / null / '' / { value:'' } 均视为「未打标」（可接受）；出现任意五值 = 违约。
// 5) additive：behavior 写入不得破坏调用方既有 tags（T4 等逐字段保真）与事件正文 / 深度 / 投影。
// 6) 读回口径：discovery/eventReader.listEventsFor(actor, { feedbackIds:'[]' }) 返回的 event.tags.behavior
//    （tags_json 解析后的对象）。actor 隔离由临时存储目录 + 每用例独立 actor 保证。
// 7) 生产入口一致：calendar 写入入口 recordCalendarSaved 的最终事件同样带 behavior（跨入口抽查；
//    plan 入口为已接基线，本文件 0b 做回归护栏，防中央接线时把半接能力改坏）。
// 8) 不写仓库 data/、不启服务、不联网；全部落临时 STORE_DATA_DIR / LEGACY_STORE_DIR；
//    不碰受保护 .data/store.json。
//
// ============================== 冻结反例清单（7 条） ==============================
//  0) 现状基线（现在就该绿，接线后仍须绿）：behaviorTag 五值纯函数可判定 + 事件写入/读回通路可用；
//  0b) 半接基线（现在就该绿）：plan 入口已带 tags.behavior（d52e147），中央接线不得回退；
//  a) 典型 inform 输入 → recordEvent 直写事件 tags.behavior='inform'；
//  b) 五值枚举全覆盖：inform/warn/feedback/answer/wait 逐值样例均落到对应值（可复现、与纯函数一致）；
//  c) 不误标：无行为特征输入（含空文本）→ 无 behavior 标签，不得强行打标；
//  d) additive：既有 tags（T4）逐字段保真，behavior 与之共存且不塞进 T1–T9；
//  e) 生产入口一致：recordCalendarSaved 写入的事件带 tags.behavior（inform）。
//
// 现状（d5076af）预期：0 / 0b / c 绿（3 条），a / b / d / e 红（4 条，断言失败＝A9 事件层未接线）。
// 接线目标：7/7 绿。
// 运行（仓库根）：node --test server/tomorrow/ds-batch4-a9-events.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-b4-a9-'));

// ---- 隔离环境：必须在动态 import 产品模块之前设置（测试不得写主仓 data/）----
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.SCHEDULER_ENABLED = '0';
process.env.P5_SESSION_SECRET = 'ds-b4-a9-secret';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
// store 路径按 process.cwd() 解析：要求从仓库根执行 node --test（与既有反例一致）
if (process.cwd() !== ROOT) process.chdir(ROOT);

// 与既有反例同款解析钩子：/server 代码偶尔引用 next/server 与 @/ 别名（本项目非 Next 运行时）。
if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* Windows SQLite 句柄未释放时忽略 */ } });

// 先触发 store 打开与迁移（tomorrow_events 表由迁移创建；首写前完成，失败信息更清晰）。
const storeMod = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'index.js')).href);
try { storeMod.store.tasks.list({ limit: 1 }); } catch (_) { /* 首次懒初始化，事件写入时还会再触发 */ }

const { recordEvent } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'events', 'record.js')).href);
const { recordPlanConfirmed, recordCalendarSaved } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'events', 'ingest.js')).href);
const { listEventsFor } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'discovery', 'eventReader.js')).href);
const { tagBehavior, BEHAVIORS } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'judge', 'behaviorTag.js')).href);

// ---------------- 冻结坐标：五值样例（契约的一部分，逐值显式期望；不得由实现反向推导） ----------------
const BEHAVIOR_SET = new Set(BEHAVIORS);
const FROZEN_SAMPLES = [
  { value: 'inform', text: '今天上午十点开了产品评审会，已经通知了团队' },
  { value: 'warn', text: '注意：明天下午三点截止提交材料，别忘了带身份证' },
  { value: 'feedback', text: '这个方案不对，太复杂了，我不喜欢' },
  { value: 'answer', text: '原因是服务器过载，所以响应变慢了' },
  { value: 'wait', text: '等你回复确认后我再继续跟进这件事' },
];
// 无行为特征样例（tagBehavior 判定为空；用于 c「不误标」；空文本单列）
const UNMARKED_TEXTS = ['我们把桌子搬到了窗边', '这本书一共有一百页', '周末去看了场电影', ''];

const firstLine = (error) => String((error && error.message) || error).split('\n')[0].slice(0, 300);

// ---------------- 通用断言助手 ----------------
// 读取归一化：tags.behavior 允许对象（取 .value，与已接 plan 入口同形）或字符串（最小实现）。
function behaviorValueOf(tags) {
  const raw = tags && typeof tags === 'object' ? tags.behavior : undefined;
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object' && typeof raw.value === 'string') return raw.value;
  return '';
}

// 直调 recordEvent 写事件 + 按 eventId 读回（走真实读口 listEventsFor，不读内部变量）。
function writeEvent({ actor, text, tags = {}, channel = 'chat' }) {
  let res;
  try {
    res = recordEvent({ actor, channel, occurredAt: new Date().toISOString(), text, tags, depth: 'shallow' });
  } catch (error) {
    assert.fail('recordEvent 不得抛异常，应显式返回结果；实际抛出：' + firstLine(error));
  }
  assert.ok(res && res.ok, '事件写入应成功，实际=' + JSON.stringify(res) + '（actor=' + actor + '）');
  const eventId = res.eventId;
  assert.ok(typeof eventId === 'string' && eventId.length > 0, 'recordEvent 成功时必须返回非空 eventId，实际=' + JSON.stringify(eventId));
  const events = listEventsFor(actor, { feedbackIds: '[]' });
  const ev = events.find((e) => e && e.event_id === eventId);
  assert.ok(ev, '事件应能按 eventId 读回：' + eventId + '（实际事件数=' + events.length + '；读口=listEventsFor）');
  return ev;
}

// 断言事件已带五值行为标签，且值等于期望（expected 省略时只校验 ∈ 五值）。
function assertBehaviorTag(ev, expected, label) {
  const tags = (ev && ev.tags && typeof ev.tags === 'object') ? ev.tags : {};
  const value = behaviorValueOf(tags);
  if (!value) {
    assert.fail(
      label + '：❌ 待接线——事件 tags.behavior 缺失（A9 事件层未接到核心写入口 recordEvent）。' +
        '事件=' + JSON.stringify({ event_id: ev && ev.event_id, channel: ev && ev.channel, text: ev && ev.text, tags: tags }) +
        '。契约：recordEvent 写入时按 behaviorTag 判定结果追加 tags.behavior（value ∈ ' + BEHAVIORS.join('/') + '）。',
    );
  }
  assert.ok(
    BEHAVIOR_SET.has(value),
    label + '：tags.behavior 值必须 ∈ [' + BEHAVIORS.join('/') + ']，实际=' + JSON.stringify(value) +
      '（原始 tags.behavior=' + JSON.stringify(tags.behavior) + '）',
  );
  if (expected) {
    assert.equal(
      value,
      expected,
      label + '：tags.behavior 期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(value) +
        '（原始 tags.behavior=' + JSON.stringify(tags.behavior) + '）',
    );
  }
  return value;
}

// 断言事件没有被打上五值标签（不误标）。允许缺省 / null / '' / {value:''}，只要不出现枚举值。
function assertNoBehaviorTag(ev, label) {
  const tags = (ev && ev.tags && typeof ev.tags === 'object') ? ev.tags : {};
  const value = behaviorValueOf(tags);
  assert.ok(
    !BEHAVIOR_SET.has(value),
    label + '：无行为特征的输入不得强行打标，实际 tags.behavior=' + JSON.stringify(tags.behavior) +
      '（归一化值=' + JSON.stringify(value) + '）',
  );
}

// ---------------- 0) 现状基线（现在应绿） ----------------
test('T4.4-0 现状基线（应恒绿）：behaviorTag 五值纯函数可判定 + 事件写入/读回通路可用', () => {
  // 夹具漂移守卫：五值样例必须按契约映射到显式期望值（若 behaviorTag 规则被改，先在这里暴露）
  for (const { value, text } of FROZEN_SAMPLES) {
    const tagged = tagBehavior({ text });
    assert.equal(
      tagged.behavior,
      value,
      '夹具漂移：behaviorTag 对样例 ' + JSON.stringify(text) + ' 应判 ' + value + '，实际=' +
        JSON.stringify(tagged.behavior) + '；请检查 behaviorTag 规则或同步本文件样例。',
    );
  }
  for (const text of UNMARKED_TEXTS.filter(Boolean)) {
    assert.equal(
      tagBehavior({ text }).behavior,
      '',
      '夹具漂移：样例 ' + JSON.stringify(text) + ' 应无行为特征（tagBehavior 判空），实际=' +
        JSON.stringify(tagBehavior({ text }).behavior),
    );
  }
  // 写入 / 读回通路（本用例不断言 behavior 标签，避免与 a 重复；只证明夹具环境可用）
  const actor = 'ds-b4-a9-base';
  const text = '基线通路检查：这条事件能写入并读回';
  const res = recordEvent({ actor, channel: 'chat', occurredAt: new Date().toISOString(), text, tags: {}, depth: 'shallow' });
  assert.ok(res && res.ok, '事件写入应成功，实际=' + JSON.stringify(res));
  const events = listEventsFor(actor, { feedbackIds: '[]' });
  const ev = events.find((e) => e && e.event_id === res.eventId);
  assert.ok(ev, '事件应能按 eventId 读回（实际事件数=' + events.length + '）');
  assert.equal(ev.text, text, '事件正文应保真');
  assert.equal(ev.channel, 'chat', '事件 channel 应保真');
});

// ---------------- 0b) 半接基线（现在应绿） ----------------
test('T4.4-0b 半接基线（应恒绿）：plan 入口已带 tags.behavior，不得回退', () => {
  const actor = 'ds-b4-a9-plan';
  // 关键：items.what 与 evidence.sourceText 都是 warn 样例，无论中央接线后按「事件正文」还是按
  // 「确认草案原文」判定，期望值都稳定为 warn（避免把已接能力的判定口径锁死在某一种实现上）。
  const text = '注意：明天下午三点截止提交材料，别忘了带身份证';
  const res = recordPlanConfirmed({
    actor,
    run: {
      id: 'run-ds-b4-a9-plan-1',
      status: 'succeeded',
      draft: { items: [{ what: text }], evidence: { sourceText: text } },
    },
    task: { id: 'task-ds-b4-a9-plan-1', name: '提交材料' },
  });
  assert.ok(res && res.ok, 'plan 事件应写入成功，实际=' + JSON.stringify(res));
  const events = listEventsFor(actor, { feedbackIds: '[]' });
  const ev = events.find((e) => e && e.channel === 'plan' && String(e.text || '').includes('截止提交材料'));
  assert.ok(ev, 'plan 事件应能读回（实际事件数=' + events.length + '）');
  assertBehaviorTag(ev, 'warn', '0b plan 入口半接基线');
});

// ---------------- a) 典型 inform 输入 → recordEvent 直写 tags.behavior='inform' ----------------
test("T4.4-a 典型 inform 输入 → recordEvent 直写事件 tags.behavior='inform'", () => {
  const actor = 'ds-b4-a9-a';
  const sample = FROZEN_SAMPLES.find((s) => s.value === 'inform');
  const ev = writeEvent({ actor, text: sample.text });
  assert.equal(ev.text, sample.text, '事件正文应保真（不得为了打标改写正文）');
  const value = assertBehaviorTag(ev, 'inform', 'a 典型 inform');
  // 与纯函数同一判定（事件层不得另造第二套规则）
  assert.equal(
    value,
    tagBehavior({ text: sample.text }).behavior,
    'a：事件 tags.behavior 必须与 behaviorTag 对同一原文的判定一致（唯一真源）',
  );
});

// ---------------- b) 五值枚举全覆盖 ----------------
test('T4.4-b 五值枚举全覆盖：inform/warn/feedback/answer/wait 逐值样例均可复现落到事件 tags.behavior', () => {
  const actor = 'ds-b4-a9-b';
  const seen = [];
  for (const { value: expected, text } of FROZEN_SAMPLES) {
    const ev = writeEvent({ actor, text });
    const actual = assertBehaviorTag(ev, expected, 'b 五值[' + expected + ']');
    assert.equal(
      actual,
      tagBehavior({ text }).behavior,
      'b 五值[' + expected + ']：事件标签必须与 behaviorTag 对同一原文的判定一致',
    );
    seen.push(actual);
  }
  // 逐值构造的可复现性：五条事件读回后应恰好覆盖五值枚举（不串味、不缺失）
  const events = listEventsFor(actor, { feedbackIds: '[]' });
  const got = [...new Set(events.map((e) => behaviorValueOf(e.tags)).filter((v) => BEHAVIOR_SET.has(v)))].sort();
  assert.deepEqual(
    got,
    [...BEHAVIORS].sort(),
    'b：五条样例读回后应恰好覆盖五值枚举；实际=' + JSON.stringify(got) + '；逐条实际=' + JSON.stringify(seen),
  );
});

// ---------------- c) 不误标 ----------------
test('T4.4-c 不误标：无行为特征输入（含空文本）→ 无 behavior 标签，不得强行打标', () => {
  const actor = 'ds-b4-a9-c';
  for (const text of UNMARKED_TEXTS) {
    const ev = writeEvent({ actor, text });
    assertNoBehaviorTag(ev, 'c 无特征输入 ' + JSON.stringify(text));
  }
});

// ---------------- d) additive ----------------
test('T4.4-d additive：既有 tags（T4）逐字段保真，behavior 与既有标签共存且不塞进 T1–T9', () => {
  const actor = 'ds-b4-a9-d';
  const sample = FROZEN_SAMPLES.find((s) => s.value === 'inform');
  const T4 = { trust: 'spoken', channel: 'chat', why: '来源可信度（写入口自明）', source: 'system' };
  const ev = writeEvent({ actor, text: sample.text, tags: { T4 } });
  const tags = (ev.tags && typeof ev.tags === 'object') ? ev.tags : {};
  assert.deepEqual(tags.T4, T4, 'd：behavior 写入不得破坏调用方既有 tags.T4（additive，逐字段保真）');
  assertBehaviorTag(ev, 'inform', 'd additive');
  // 行为标签是 tags.behavior 独立子字段：不得塞进 T1–T9 任一维，也不得新造 T10
  for (const dim of ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9']) {
    assert.ok(
      !JSON.stringify(tags[dim] ?? '').includes('"behavior"'),
      'd：不得把 behavior 塞进 ' + dim + ' 维（A9 口径是 tags.behavior 独立子字段），实际 ' + dim + '=' + JSON.stringify(tags[dim]),
    );
  }
  assert.ok(!('T10' in tags), 'd：不得新造 T10 标签维（A9 口径是 tags.behavior 独立子字段）');
});

// ---------------- e) 生产入口一致 ----------------
test('T4.4-e 生产入口一致：recordCalendarSaved 写入的事件带 tags.behavior（inform）', () => {
  const actor = 'ds-b4-a9-e';
  const title = '明天上午九点开会';
  const res = recordCalendarSaved({ actor, entry: { id: 'cal-ds-b4-a9-1', title, when: '明天上午九点' } });
  assert.ok(res && res.ok, 'calendar 事件应写入成功，实际=' + JSON.stringify(res));
  const events = listEventsFor(actor, { feedbackIds: '[]' });
  const ev = events.find((e) => e && e.channel === 'calendar' && String(e.text || '').includes('开会'));
  assert.ok(ev, 'calendar 事件应能读回（实际事件数=' + events.length + '）');
  const value = assertBehaviorTag(ev, 'inform', 'e calendar 生产入口');
  assert.equal(
    value,
    tagBehavior({ text: title }).behavior,
    'e：生产入口事件的行为标签必须与 behaviorTag 对同一原文的判定一致',
  );
});
