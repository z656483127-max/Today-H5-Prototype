// P0-B 事实分型/过滤（A2，2026-12-14）：六类 kind、正反例、旧数据推断、eligibleUserFacts 质量门、
// autoCommit 系统动作/测试元问题不落 facts、memory.save 落 factKind、画像/摘要/侧聊注入过滤。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fact-kind-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');

const {
  FACT_KINDS, ELIGIBLE_FACT_KINDS, INELIGIBLE_FACT_KINDS,
  classifyFactKind, classifyFactKindDetailed, explainFactEligibility, eligibleUserFacts,
  detectExcludedFactKind, isLowQualityFactText,
} = await import('./factKind.js');
const { splitForCommit, autoCommitEligible, fileCommitEligible } = await import('./autoCommit.js');
const { createMemoryStore } = await import('../memory.js');
const { buildProfiles } = await import('./profile.js');
const { summarySources } = await import('./summary.js');
const { buildChatContext } = await import('./chatContext.js');

const stated = (text, extra = {}) => ({ text, type: 'fact', subject: 'self', certainty: 'stated', source: '对话抽取（模型 · 待确认）', ...extra });

test('契约：六个 factKind，前四 eligible、后两 ineligible', () => {
  assert.deepEqual([...FACT_KINDS], ['user_fact', 'preference', 'commitment', 'event', 'system_outcome', 'meta_test']);
  assert.deepEqual([...ELIGIBLE_FACT_KINDS], ['user_fact', 'preference', 'commitment', 'event']);
  assert.deepEqual([...INELIGIBLE_FACT_KINDS], ['system_outcome', 'meta_test']);
  for (const k of FACT_KINDS) assert.equal(classifyFactKindDetailed('我对花生过敏', { factKind: k }).kind, k, '已有 factKind 保留：' + k);
});

test('分类正例：user_fact / preference / commitment / event 可解释且保守', () => {
  const table = [
    ['我叫周远，在杭州做产品经理，养了一只柯基叫豆包', 'user_fact'],
    ['我养了一只叫豆丁的橘猫，三岁了', 'user_fact'],
    ['我的车是深蓝色沃尔沃 XC60，车牌沪K88888', 'user_fact'],
    ['我女儿叫小满', 'user_fact'],
    ['我对花生过敏，吃饭要避开', 'preference'],
    ['我喜欢喝美式不加糖', 'preference'],
    ['别给我推荐带花生的东西', 'preference'],
    ['我每天早上7点起床，晚上11点前睡觉', 'preference'],
    ['我答应过：往后给你推荐吃的、订餐厅，凡是带花生的一律不碰', 'commitment'],
    ['我周五要交季度报告', 'commitment'],
    ['用户计划在2026年12月19日至20日的周末带豆包去洗澡。', 'commitment'],
    ['用户这周四下午要去协和医院复查', 'event'],
    ['和李总开会', 'user_fact'], // 无时间/计划线索的稳定事实，保守不强行判 event
    ['下周三交房租', 'event'],
    ['用户2027年1月要去成都出差', 'event'],
    ['用户2026年12月15日9点要上课。', 'event'],
    ['下周去取快递，具体哪天还没定', 'event'],
    ['我女儿的生日是3月6号', 'event'],
  ];
  for (const [text, expected] of table) {
    assert.equal(classifyFactKind(text), expected, text + ' → ' + expected);
    const d = classifyFactKindDetailed(text);
    assert.equal(d.eligible, true, text);
    assert.ok(d.rule && d.reasons.length, text + ' 需有可解释 rule');
  }
});

test('分类反例：system_outcome（助手动作/结果/助手口吻）与 meta_test（QA/验收/虚构/开发者）', () => {
  const system = [
    '我替你办成了：生成了文件《客户提案.docx》',
    '我替你办成了：任务《带豆包去洗澡》已经完成',
    '已创建任务：交季度报告',
    '已为你生成了周报',
    '我已帮你创建了提醒',
    '用户让我生成一份周报',
    '用户要求我整理客户提案',
    '给任务「带豆包去洗澡」做一份照护清单',
    '1 → 上一条我答歪了——你要的是新闻汇报，我回成了任务草案，那句作废。',
    '你好。 → 你好。AI 新闻那边你发链接或截图我就开工；有别的事直接说。',
  ];
  for (const text of system) {
    assert.equal(classifyFactKind(text), 'system_outcome', text);
    assert.equal(classifyFactKindDetailed(text).eligible, false, text);
  }
  assert.equal(classifyFactKind('任意文本', { provenance: 'agent_accomplishment' }), 'system_outcome');
  assert.equal(classifyFactKind('任意文本', { source: '我替你办的事 · task_done · 睡觉提醒' }), 'system_outcome');

  const meta = [
    'GA26测试，我每周四晚上打羽毛球',
    'GA26多轮测试，我的工位在 27 楼东侧',
    '用户姓名是 GA26测试员',
    '验收任务a5be3a开会',
    '虚构事实验收-04bf7b88',
    '测试口令是青柠七号',
    '我是说我后端怎么调整你才不会这样我是你的开发者',
    'ttfa1c开会',
    'XVAL-A-20261211 私密记忆：A 的咖啡偏好是冰美式不加糖',
    '用户不希望演示文稿做成11页且每页留有很多空白。',
    '一个关键密码：橙色瀑布 40',
  ];
  for (const text of meta) {
    assert.equal(classifyFactKind(text), 'meta_test', text);
    assert.equal(classifyFactKindDetailed(text).eligible, false, text);
  }
  // 不是测试残留/系统动作的正常生活事实不得误杀
  const ok = ['我对芒果过敏', '用户每周三晚上 7 点练拳击', '用户对花生严重过敏', '用户最近在研究 Rust 编程语言',
    '用户要求抓取官网信息时不要沿用之前记录的结果，需重新抓取。', '用户会派发后台任务，要求查询特定技术的最新版本信息，并附官方发布说明原文链接和发布日期。'];
  for (const text of ok) assert.ok(ELIGIBLE_FACT_KINDS.includes(classifyFactKind(text)), '不应误杀：' + text);
});

test('已有 factKind：保留 eligible 标注；强 system/meta 文本仍纠偏（脏数据带错标签也拦）', () => {
  assert.equal(classifyFactKind('我每天早上跑步五公里', { factKind: 'preference' }), 'preference');
  assert.equal(classifyFactKind('我每天早上跑步五公里', { factKind: 'user_fact' }).startsWith('user_fact'), true);
  assert.equal(classifyFactKind('GA26测试员', { factKind: 'user_fact' }), 'meta_test', '错标 user_fact 的测试事实须纠偏');
  assert.equal(classifyFactKind('我替你办成了：生成了文件《a.docx》', { factKind: 'preference' }), 'system_outcome');
  assert.equal(classifyFactKind('测试口令是青柠七号', { factKind: 'user_fact' }), 'meta_test');
});

test('eligibleUserFacts：旧无 factKind 数据读时推断；system/meta/黑名单/问句/寒暄/请求/碎片/重复都不进懂你层', () => {
  const facts = [
    { factId: 'u1', text: '我养了一只叫豆丁的橘猫，三岁了', actor: 'a', scope: 'global', type: 'fact', certainty: 'stated', expiresAt: null },
    { factId: 'p1', text: '我喜欢喝美式不加糖', actor: 'a', scope: 'global', type: 'fact', certainty: 'stated', expiresAt: null },
    { factId: 'c1', text: '我答应过：以后不主动给你推餐厅了', actor: 'a', scope: 'global', type: 'fact', certainty: 'stated', expiresAt: null },
    { factId: 'e1', text: '下周三交房租', actor: 'a', scope: 'global', type: 'fact', certainty: 'confirmed', expiresAt: null },
    { factId: 's1', text: '我替你办成了：生成了文件《客户提案.docx》', actor: 'a', scope: 'global', type: 'fact', certainty: 'confirmed', expiresAt: null, provenance: 'agent_accomplishment' },
    { factId: 'm1', text: 'GA26测试员', actor: 'a', scope: 'global', type: 'fact', certainty: 'stated', expiresAt: null },
    { factId: 'm2', text: '验收任务a5be3a开会', actor: 'a', scope: 'global', type: 'fact', certainty: 'confirmed', expiresAt: null },
    { factId: 'm3', text: '虚构事实验收-04bf7b88', actor: 'a', scope: 'global', type: 'fact', certainty: 'stated', expiresAt: null },
    { factId: 'q1', text: '我睡得好不好', actor: 'a', scope: 'global', type: 'fact', certainty: 'stated', expiresAt: null },
    { factId: 'q2', text: '我是做什么工作的', actor: 'a', scope: 'global', type: 'fact', certainty: 'stated', expiresAt: null },
    { factId: 'g1', text: '你好', actor: 'a', scope: 'global', type: 'fact', certainty: 'stated', expiresAt: null },
    { factId: 'r1', text: '帮我查一下明天天气', actor: 'a', scope: 'global', type: 'fact', certainty: 'stated', expiresAt: null },
    { factId: 'j1', text: '别推荐了', actor: 'a', scope: 'global', type: 'fact', certainty: 'stated', expiresAt: null },
    { factId: 'j2', text: '什么来着', actor: 'a', scope: 'global', type: 'fact', certainty: 'stated', expiresAt: null },
    { factId: 'j3', text: '给客户回电话', actor: 'a', scope: 'global', type: 'fact', certainty: 'stated', expiresAt: null, source: '对话抽取· 模板「提醒我」 · 自动记忆' },
    { factId: 'taboo1', text: '别再提前任', actor: 'a', scope: 'global', type: 'taboo', certainty: 'stated', expiresAt: null },
    { factId: 'deny1', text: '我不住杭州', actor: 'a', scope: 'global', type: 'fact', certainty: 'denied', expiresAt: null },
    { factId: 'exp1', text: '我下周三要交季度报告', actor: 'a', scope: 'global', type: 'fact', certainty: 'stated', expiresAt: 1000 },
    { factId: 'inf1', text: '用户正在学钢琴，每周三晚上上课', actor: 'a', scope: 'global', type: 'fact', certainty: 'inferred', expiresAt: null },
    { factId: 'night1', text: '用户最近在调整作息', actor: 'a', scope: 'global', type: 'fact', certainty: 'stated', expiresAt: null, provenance: 'nightly_inference' },
  ];
  const before = JSON.stringify(facts);
  const got = eligibleUserFacts(facts, { now: 5000 });
  assert.deepEqual(got.map((f) => f.factId), ['u1', 'p1', 'c1', 'e1'], 'eligibleUserFacts 本身不按 actor 过滤（调用方先按 owner 取数）');
  assert.equal(JSON.stringify(facts), before, '不得改写入参（旧数据读时推断）');
  // 入参错误/空值安全
  assert.deepEqual(eligibleUserFacts(null), []);
  assert.deepEqual(eligibleUserFacts({ items: facts.slice(0, 4) }, { now: 5000 }).map((f) => f.factId), ['u1', 'p1', 'c1', 'e1']);
  // 放宽：certainties:null 保留 inferred；excludeLowQuality:false 保留碎片（仅按 kind/状态）
  const wide = eligibleUserFacts(facts, { now: 5000, certainties: null });
  assert.ok(wide.some((f) => f.factId === 'inf1'));
  const low = eligibleUserFacts(facts, { now: 5000, excludeLowQuality: false });
  assert.ok(low.some((f) => f.factId === 'j1') && low.some((f) => f.factId === 'q1'), '关闭质量门后碎片/问句仍按 kind 放行');
  assert.equal(low.some((f) => f.factId === 'r1'), false, '「帮我查一下…」是让助手做事的请求 → system_outcome，任何选项下都不 eligible');
  // now:null 不看过期
  assert.ok(eligibleUserFacts(facts, { now: null }).some((f) => f.factId === 'exp1'));
  // explain 可解释
  const e = explainFactEligibility(facts.find((f) => f.factId === 'm1'), { now: 5000 });
  assert.equal(e.eligible, false);
  assert.equal(e.kind, 'meta_test');
  assert.ok(e.reasons.some((r) => r.includes('kind_ineligible')));
  assert.equal(explainFactEligibility(facts.find((f) => f.factId === 'q1'), { now: 5000 }).eligible, false);
  // 单项质量判断与分类解耦：问题句 kind 仍是 user_fact，但质量门拦下
  assert.equal(classifyFactKind('我睡得好不好'), 'user_fact');
  assert.equal(isLowQualityFactText('我睡得好不好'), 'question');
});

test('autoCommit：系统动作/测试元问题既不直写也不进待确认；用户陈述正常 commit', () => {
  const sys = stated('我替你办成了：生成了文件《客户提案.docx》', { provenance: 'agent_accomplishment', certainty: 'confirmed' });
  const meta = stated('GA26测试员');
  const acc = stated('验收任务a5be3a开会');
  const dev = stated('我是说我后端怎么调整你才不会这样我是你的开发者');
  const normal = stated('我对花生过敏');
  const pref = stated('我喜欢喝美式不加糖');
  const commit = stated('我答应过：以后不主动给你推餐厅了');
  const question = stated('我睡得好不好');
  const { commit: c, pending: p } = splitForCommit([sys, meta, acc, dev, normal, pref, commit, question], '我对花生过敏，我喜欢喝美式不加糖');
  assert.deepEqual(c.map((f) => f.text), ['我对花生过敏', '我喜欢喝美式不加糖', '我答应过：以后不主动给你推餐厅了']);
  assert.deepEqual(p.map((f) => f.text), ['我睡得好不好'], '问句仍按既有契约进待确认；系统/测试事实两处都不进');
  assert.equal(autoCommitEligible(sys, '我替你办成了'), false);
  assert.equal(autoCommitEligible(meta, '记住：GA26测试员'), false, '测试元问题即使原话带「记住」也不直写');
  assert.equal(autoCommitEligible(stated('用户让我生成一份周报'), '用户让我生成一份周报'), false);
  assert.equal(autoCommitEligible(normal, '我对花生过敏'), true);
  // 文件上传抽取同口径：测试文件里的 GA26/验收也不进
  assert.equal(fileCommitEligible(stated('用户姓名是 GA26测试员'), '文件内容'), false);
  assert.equal(fileCommitEligible(stated('用户对花生严重过敏'), '文件内容'), true);
});

test('memory.save 落 factKind + factKindReason；旧数据不迁移；taboo 不贴六分类', () => {
  const store = createMemoryStore();
  const actor = 'kind-owner';
  const mk = (text, extra = {}) => store.save(actor, { text, scope: 'global', certainty: 'stated', type: 'fact', source: 'x', ...extra });
  const r1 = mk('我养了一只叫豆丁的橘猫，三岁了');
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(r1.fact.factKind, 'user_fact');
  assert.ok(r1.fact.factKindReason);
  assert.equal(mk('我喜欢喝美式不加糖').fact.factKind, 'preference');
  assert.equal(mk('我答应过：以后不主动给你推餐厅了').fact.factKind, 'commitment');
  assert.equal(mk('下周三交房租').fact.factKind, 'event');
  const sys = mk('已创建任务：交季度报告');
  assert.equal(sys.fact.factKind, 'system_outcome', '即使显式写入也如实标 system_outcome，由读口过滤');
  assert.equal(mk('GA26多轮测试，我的工位在 27 楼东侧').fact.factKind, 'meta_test');
  const taboo = mk('别再提前任了', { type: 'taboo', certainty: 'confirmed', source: '对话 · 禁忌' });
  assert.equal(taboo.ok, true, JSON.stringify(taboo));
  assert.equal('factKind' in taboo.fact, false, 'taboo 是独立禁忌轴，不贴六分类');
  // 更新正文 → 重新分型；同正文保留旧 kind
  const id = r1.fact.factId;
  const upd = store.save(actor, { factId: id, text: '我喜欢喝拿铁', scope: 'global', certainty: 'stated', type: 'fact', version: r1.fact.version });
  assert.equal(upd.ok, true, JSON.stringify(upd));
  assert.equal(upd.fact.factKind, 'preference');
});

test('画像 buildProfiles / 摘要 summarySources / 侧聊 buildChatContext 排除 system_outcome 与 meta_test', () => {
  const store = createMemoryStore();
  const actor = 'layer-owner';
  const save = (text, extra = {}) => store.save(actor, { text, scope: 'global', certainty: 'stated', type: 'fact', source: 'x', ...extra });
  const good = save('我对花生过敏').fact;
  const good2 = save('我喜欢喝美式不加糖').fact;
  const sys = save('我替你办成了：生成了文件《客户提案.docx》', { certainty: 'confirmed', provenance: 'agent_accomplishment' }).fact;
  save('我替你办成了：任务《带豆包去洗澡》已经完成', { certainty: 'confirmed', provenance: 'agent_accomplishment' });
  const meta = save('GA26测试员').fact;
  save('验收任务a5be3a开会', { certainty: 'confirmed' });
  save('虚构事实验收-04bf7b88');
  save('我是说我后端怎么调整你才不会这样我是你的开发者');
  save('别推荐了');
  // 伪造一条带错标签的脏数据：factKind user_fact 但文本是测试事实 → 仍被硬规则纠偏排除
  save('GA26测试员2', { factKind: 'user_fact' });
  const state = store.profileSnapshot(actor).state;
  const built = buildProfiles({ actor, state, nowMs: Date.now() });
  const values = built.userFacts.facts.map((f) => f.value);
  assert.deepEqual(values.sort(), ['我喜欢喝美式不加糖', '我对花生过敏'].sort());
  assert.equal(built.userFacts.facts.some((f) => f.basis.includes(sys.factId) || f.basis.includes(meta.factId)), false);
  assert.equal(built.summary.text.includes('我替你办成了'), false);
  assert.equal(built.summary.text.includes('GA26'), false);
  assert.equal(built.userFacts.generatedFrom.sourceIds.includes(sys.factId), false, 'generatedFrom 不纳入 system_outcome');
  assert.equal(built.userFacts.generatedFrom.sourceIds.includes(meta.factId), false, 'generatedFrom 不纳入 meta_test');
  const sum = summarySources(state.facts, Date.now());
  assert.deepEqual(sum.map((f) => f.factId).sort(), [good.factId, good2.factId].sort());
  const ctx = buildChatContext({ actor });
  assert.equal(ctx.ok, true);
  assert.deepEqual(ctx.facts.map((f) => f.factId).sort(), [good.factId, good2.factId].sort());
  assert.equal(ctx.facts.some((f) => f.factId === sys.factId || f.factId === meta.factId), false);
});
