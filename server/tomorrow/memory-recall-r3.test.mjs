// 第三轮 · T1 语义补偿（无 key）+ P0-B 冲突对账 + P0-A 观测 单测（2026-12-14）。
// 覆盖：概念扩展/噪音守卫/词长加权/RRF R7 只补位不写 reasons；主题目录与按主题读（owner 隔离/上限/污染过滤）；
//       写入侧 key/tags/importance（只增字段/可关）；认知冲突按时间线判定（旧原话不覆盖新事实/新说法走候选）；
//       prepareOwnerReply 挂目录+工具与 R7 带出（含高敏当轮问到）；loopMetrics 计数。
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-r3-'));
Object.assign(process.env, {
  STORE_DATA_DIR: dir, TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'), TOMORROW_SQLITE_PATH: path.join(dir, 'tomorrow.sqlite'),
  STORE_BACKEND: 'json', REAL_MODEL_ENABLED: '0', TOMORROW_CHAT_EPISODES: '0',
});
after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });

const { createMemoryStore } = await import('./memory.js');
const { expandQuery, conceptHitsFor, deriveFactStructure, isPollutionFact } = await import('./memory/conceptLexicon.js');
const { buildTopicCatalog, topicCounts, listTopicsForTool } = await import('./memory/topicCatalog.js');
const { listMemoryTopics, readMemoryTopic } = await import('./memory/topicBrowse.js');
const { searchOwnerMemory } = await import('./memory/searchTool.js');
const { retrieveMemory } = await import('./memory/retrieve.js');
const { rrfFuse, CONCEPT_RECALL_WEIGHTS } = await import('./memory/fusion.js');
const { prepareOwnerReply } = await import('./chat/context.js');
const { executeTool } = await import('../../lib/tools.js');
const { MEMORY_TOOLS } = await import('../../lib/tools.js');
const { detectStatementConflicts, detectFactEpisodeConflicts, conflictNoteText, parseSelfStatement } = await import('./memory/conflictReconcile.js');
const { deterministicCorrectionCandidates } = await import('./chat/admission.js');
const { recordLoopWarn, recordLoopHardStop, loopMetricsSnapshot, resetLoopMetrics } = await import('./chat/loopMetrics.js');

const mem = createMemoryStore();
const OWN = 'recall-r3-owner';
const OTHER = 'recall-r3-other';
const day = (iso) => Date.parse(iso);

test('T1.1 expandQuery：常见问句触发概念组；噪音/问句骨架不误触发', () => {
  const trig = ['我住在哪个城市', '我平时爱喝什么', '我老婆叫什么', '我开什么车', '我有什么忌口', '我睡得好不好', '我养的那只小狗叫什么', '我之前说过喜欢什么咖啡', '我平时都去哪儿出差', '我什么时候交季度报告', '我周末一般怎么运动', '我是做什么工作的'];
  for (const q of trig) assert.equal(expandQuery(q).triggered, true, q + ' 应触发概念组');
  for (const q of ['今天天气怎么样', '帮我写个周报模板', '明天几点开会', '']) assert.equal(expandQuery(q).triggered, false, q + ' 不应触发概念扩展');
  const allergy = expandQuery('我吃什么会过敏');
  assert.ok(allergy.terms.includes('过敏') && allergy.terms.includes('海鲜') && !allergy.terms.includes('美式'), '过敏问句只拉过敏/食材词，不拉口味泛词');
  const spouse = expandQuery('我老婆叫什么');
  assert.ok(spouse.terms.includes('妻子') && !spouse.terms.includes('对象'), '问「老婆」不拉撞词的「对象」');
  assert.ok(expandQuery('我对象是谁').terms.includes('妻子'));
});

test('T1.1 概念分路：text∪key∪tags∪topic 词长加权；污染事实不进；噪音无命中', () => {
  const facts = [
    { factId: 'f1', text: '我已经搬家到西安了', key: '居住地', tags: ['搬家', '西安', '居住'], topic: '居住生活' },
    { factId: 'f2', text: '我住在成都', key: '居住地', topic: '居住生活' },
    { factId: 'f3', text: '我替你办成了：任务《交报告》已经完成', topic: '居住生活', key: '居住地' },
    { factId: 'f4', text: '我喜欢喝美式不加糖', key: '饮食偏好', tags: ['咖啡', '美式'], topic: '饮食' },
  ];
  const hit = conceptHitsFor(facts, '我住在哪个城市', { topK: 5 });
  assert.ok(hit.triggered);
  assert.equal(hit.items[0].factId, 'f1', '命中「居住地」key/tag 的搬家事实应排第一');
  assert.equal(hit.items.some((f) => f.factId === 'f3'), false, '系统完成记录（污染）不进概念召回');
  const eva = conceptHitsFor(facts, '我平时爱喝什么', { topK: 5 });
  assert.equal(eva.items[0].factId, 'f4');
  const noise = conceptHitsFor(facts, '今天天气怎么样', { topK: 5 });
  assert.equal(noise.items.length, 0, '噪音零扩展');
  // tags/topic 也能被命中（不只看正文）
  const byTag = conceptHitsFor([{ factId: 't1', text: '每天早上来一杯', key: '饮食偏好', tags: ['咖啡', '美式'], topic: '饮食' }], '我平时爱喝什么', { topK: 3 });
  assert.equal(byTag.items[0]?.factId, 't1', 'tags/主题命中也能召回');
  assert.equal(isPollutionFact(facts[2]), true);
  assert.equal(isPollutionFact({ text: '我对花生过敏' }), false, '用户原文事实不能误杀');
});

test('T1.1 retrieve R7：融合条目标记 R7-概念相关、不写 reasons 文案、≤5 上限；基线 R4 仍优先', () => {
  const facts = Array.from({ length: 7 }, (_, i) => ({ factId: 'r' + i, text: '事实' + i, certainty: 'stated', type: 'fact' }));
  const base = facts.slice(0, 2).map((f) => ({ ...f }));
  const concept = facts.slice(2, 7).map((f) => ({ ...f, __concept: true }));
  const fused = rrfFuse([{ id: 'text', items: base }, { id: 'concept', items: concept }], { weights: CONCEPT_RECALL_WEIGHTS });
  assert.equal(fused[0].factId, 'r0', 'text 1 > concept 0.85：基线词面优先');
  const ret = retrieveMemory({ facts, userText: '测试', contentHits: fused, indexOmitted: 0 });
  assert.equal(ret.items.length, 5, '共用 ≤5 上限');
  assert.equal(ret.items[0].reason, 'R4-内容相关');
  assert.equal(ret.items[2].reason, 'R7-概念相关', '概念补位条目记为 R7');
  assert.equal(ret.reasons.includes('概念相关'), false, 'R7 不写进 reasons 引文文案');
  assert.equal(ret.byReason['R7-概念相关'], 3);
  assert.equal(ret.byReason['R4-内容相关'], 2);
  // 显式 conceptHits 入参也可（R7）；污染事实被过滤
  const r2 = retrieveMemory({ facts: [...facts, { factId: 'bad', text: '我替你办成了：任务《x》已经完成', certainty: 'stated', type: 'fact' }], userText: '测试', conceptHits: [...facts.slice(0, 2), { factId: 'bad', text: '我替你办成了：任务《x》已经完成' }] });
  assert.deepEqual(r2.items.map((i) => i.factId), ['r0', 'r1']);
  assert.ok(r2.items.every((i) => i.reason === 'R7-概念相关'));
});

test('T1.3 写入侧结构化：key/tags/importance 规则推导、只增字段、显式优先、同文更新保留、可关', () => {
  const a = 'struct-owner';
  const s1 = mem.save(a, { text: '我已经搬家到西安了', scope: 'global', certainty: 'stated', topic: '居住生活', source: 'x' });
  assert.equal(s1.ok, true);
  assert.equal(s1.fact.key, '居住地');
  assert.equal(s1.fact.importance, 4);
  assert.ok(s1.fact.tags.includes('搬家') && s1.fact.tags.includes('西安'));
  const s2 = mem.save(a, { text: '我对海鲜过敏，别推荐海鲜', scope: 'global', certainty: 'stated', topic: '饮食', source: 'x' });
  assert.equal(s2.fact.key, '过敏忌口');
  assert.equal(s2.fact.importance, 5, '过敏→高');
  const s3 = mem.save(a, { text: '我每天早上七点起床', scope: 'global', certainty: 'stated', source: 'x' });
  assert.ok(s3.fact.importance >= 3 && s3.fact.importance <= 5);
  // 正文/版本/时间不被结构化改写：更新同文保留旧 tags/importance；显式字段优先
  const upd = mem.save(a, { factId: s1.fact.factId, version: s1.fact.version, text: '我已经搬家到西安了', scope: 'global', certainty: 'stated', topic: '居住生活', source: 'x', tags: ['自定义标签'], importance: 5 });
  assert.equal(upd.ok, true);
  assert.deepEqual(upd.fact.tags, ['自定义标签']);
  assert.equal(upd.fact.importance, 5);
  assert.equal(upd.fact.text, '我已经搬家到西安了');
  assert.equal(upd.fact.version, 2);
  // 非法 tags/importance 拒绝
  assert.equal(mem.save(a, { text: 'x', scope: 'global', tags: Array.from({ length: 9 }, (_, i) => 't' + i) }).ok, false);
  assert.equal(mem.save(a, { text: 'y', scope: 'global', importance: 9 }).ok, false);
  // 开关关 → 不写结构化字段
  process.env.TOMORROW_MEMORY_STRUCTURE = '0';
  try {
    const s4 = mem.save(a, { text: '我开的是沃尔沃', scope: 'global', certainty: 'stated' });
    assert.equal(s4.fact.key, undefined);
    assert.equal(s4.fact.importance, undefined);
  } finally { delete process.env.TOMORROW_MEMORY_STRUCTURE; }
  assert.equal(deriveFactStructure('我养了一只柯基叫豆包', { topic: '居住生活' }).key, '宠物');
});

test('T1.2 主题目录：只统计 active 非污染事实、计数真实、≤600B；list/read 工具 owner 隔离+预算', () => {
  const a = 'topic-owner';
  mem.save(a, { text: '我已经搬家到西安了', scope: 'global', certainty: 'stated', topic: '居住生活' });
  mem.save(a, { text: '我喜欢喝美式不加糖', scope: 'global', certainty: 'stated', topic: '饮食' });
  mem.save(a, { text: '我开的是沃尔沃 XC60', scope: 'global', certainty: 'stated', topic: '居住生活' });
  mem.save(a, { text: '我替你办成了：任务《交报告》已经完成', scope: 'global', certainty: 'stated', topic: '工作' });
  const expired = mem.save(a, { text: '已过期的居住事实', scope: 'global', certainty: 'stated', topic: '居住生活' });
  mem.save(a, { factId: expired.fact.factId, version: expired.fact.version, text: '已过期的居住事实', scope: 'global', certainty: 'stated', topic: '居住生活', expiresAt: Date.now() - 1000 });
  mem.save('topic-other', { text: '别人的居住事实', scope: 'global', certainty: 'stated', topic: '居住生活' });
  const snap = mem.profileSnapshot(a).state.facts;
  const topics = topicCounts(snap);
  const living = topics.find((t) => t.topic === '居住生活');
  assert.equal(living.count, 2, 'active 2 条（排除过期/污染）');
  assert.equal(topics.some((t) => t.topic === '工作'), false, '全是污染事实的主题不计数');
  const cat = buildTopicCatalog(snap);
  assert.match(cat, /【记忆主题目录】/);
  assert.ok(cat.length <= 600 && cat.length <= 480 + 120, '目录紧凑');
  assert.match(cat, /不是命中保证/);
  const listed = listMemoryTopics(a, { store: mem });
  assert.equal(listed.ok, true);
  assert.equal(listed.topics.find((t) => t.topic === '居住生活').count, 2);
  const r = readMemoryTopic(a, { topic: '居住生活', store: mem });
  assert.equal(r.ok, true);
  assert.match(r.text, /我已经搬家到西安了/);
  assert.doesNotMatch(r.text, /别人的居住事实/, 'owner 隔离');
  assert.doesNotMatch(r.text, /已过期的居住事实/, '失效事实不返回');
  assert.ok(r.bytes <= 4000 && r.count <= 10);
  const unknown = readMemoryTopic(a, { topic: '不存在', store: mem });
  assert.equal(unknown.ok, true); assert.equal(unknown.count, 0);
  assert.equal(readMemoryTopic(a, { topic: '', store: mem }).ok, false);
  // 预算：11 条长文本 → ≤10 条 / ≤4000B
  const b = 'budget-owner';
  for (let i = 0; i < 12; i++) mem.save(b, { text: '预算测试居住事实编号' + i + '：' + '很长的内容'.repeat(40), scope: 'global', certainty: 'stated', topic: '居住生活' });
  const rb = readMemoryTopic(b, { topic: '居住生活', store: mem });
  assert.ok(rb.count <= 10 && rb.bytes <= 4000, '单次 ≤10 条/≤4000B');
  assert.equal(rb.truncated, true);
});

test('T1.1/T1.2 searchOwnerMemory：无 semanticHits 时概念路也能命中；topic 模式；污染/owner 隔离；噪音不命中', () => {
  const a = 'search-owner';
  mem.save(a, { text: '我已经搬家到西安了', scope: 'global', certainty: 'stated', topic: '居住生活' });
  mem.save(a, { text: '我喜欢喝美式不加糖', scope: 'global', certainty: 'stated', topic: '饮食' });
  mem.save(a, { text: '我替你办成了：任务《交报告》已经完成', scope: 'global', certainty: 'stated', topic: '工作' });
  const r = searchOwnerMemory(a, { query: '我住在哪个城市' }, { store: mem });
  assert.equal(r.ok, true);
  assert.match(r.text, /已经搬家到西安/);
  assert.equal(r.concept.used, true);
  assert.equal(r.concept.triggered, true);
  const noise = searchOwnerMemory(a, { query: '帮我写个周报模板' }, { store: mem });
  assert.equal(noise.ok, true); assert.equal(noise.text, '', '噪音零概念命中');
  assert.equal(noise.concept.triggered, false);
  const topic = searchOwnerMemory(a, { topic: '居住生活' }, { store: mem });
  assert.equal(topic.ok, true); assert.equal(topic.mode, 'topic');
  assert.match(topic.text, /搬家到西安/);
  assert.match(topic.text, /编号 fact-/, '按主题读给可追溯 factId');
  assert.equal(searchOwnerMemory(a, { query: '我搬到西安' }, { store: mem }).text.includes('我替你办成了'), false, '污染事实不返回');
  assert.equal(searchOwnerMemory('nobody', { topic: '居住生活' }, { store: mem }).count, 0, 'owner 隔离');
  // 关概念路：旧行为（零词面 → 空）
  process.env.TOMORROW_MEMORY_CONCEPT = '0';
  try { assert.equal(searchOwnerMemory(a, { query: '我住在哪个城市' }, { store: mem }).text, ''); } finally { delete process.env.TOMORROW_MEMORY_CONCEPT; }
});

test('P0-B 冲突对账：parse/时间线/旧原话不覆盖新事实；新说法产出候选（带 conflictWith）；提示文案', () => {
  assert.deepEqual(parseSelfStatement('我上周搬到杭州了，住在西湖区'), [{ domain: 'residence', label: '居住地', value: '杭州', oldHint: null }]);
  assert.equal(parseSelfStatement('我住在哪个城市').length, 0, '问句不是自述');
  assert.equal(parseSelfStatement('我刚刚在楼下买了一杯拿铁，天气有点冷。').length, 0, '买一杯拿铁不算口味自述');
  const coffee = parseSelfStatement('不对，我喜欢的是拿铁，不是美式');
  assert.equal(coffee[0].value, '拿铁'); assert.equal(coffee[0].oldHint, '美式');
  const facts = [
    { factId: 'xa', text: '我已经搬家到西安了', key: '居住地', scope: 'global', subject: 'self', type: 'fact', certainty: 'stated', topic: '居住生活', evidenceAt: day('2026-12-11T12:59:35.849Z') },
    { factId: 'cof', text: '我喜欢喝美式不加糖', key: '饮食偏好', scope: 'global', subject: 'self', type: 'fact', certainty: 'stated', topic: '饮食', evidenceAt: day('2026-12-08T11:40:51.193Z') },
  ];
  // 旧原话（12-10）不覆盖较新事实（12-11）：action=stale_statement，不产生候选
  const old = detectStatementConflicts(facts, '我上周搬到杭州了，住在西湖区', { at: day('2026-12-10T10:38:02.660Z') });
  assert.equal(old.action, 'stale_statement');
  assert.equal(old.conflicts[0].newer, false);
  const oldCorr = deterministicCorrectionCandidates({ actor: 'recon-old', text: '我上周搬到杭州了，住在西湖区', at: day('2026-12-10T10:38:02.660Z'), store: mem });
  assert.equal(oldCorr.facts.length, 0, '旧原话不生成候选/不改事实');
  // 新说法（12-14）→ update_or_candidate，带 conflictWith=旧事实
  const fresh = detectStatementConflicts(facts, '我昨天搬到杭州了，不是西安了', { at: day('2026-12-14T15:00:00Z') });
  assert.equal(fresh.action, 'update_or_candidate');
  assert.equal(fresh.conflicts[0].newer, true);
  assert.equal(fresh.conflicts[0].newValue, '杭州');
  const ev = detectFactEpisodeConflicts(facts, [
    { text: '我上周搬到杭州了，住在西湖区', ts: '2026-12-10T10:38:02.660Z' },
    { text: '不对，我喜欢的是拿铁，不是美式', ts: '2026-12-10T01:22:51.359Z' },
    { text: '我平时喜欢喝美式咖啡', ts: '2026-12-11T07:20:53.208Z' },
  ], { now: day('2026-12-14T15:00:00Z') });
  const res = ev.conflicts.find((c) => c.domain === 'residence');
  assert.equal(res.currentValue, '西安', '12-11 记忆页更正（事实）晚于 12-10 原话 → 以西安为准');
  assert.equal(res.currentSource, 'fact');
  assert.ok(res.staleEpisodes.some((e) => e.value === '杭州'));
  const cof = ev.conflicts.find((c) => c.domain === 'coffee');
  assert.equal(cof.currentValue, '美式', '12-11 原话「美式」晚于 12-10「拿铁」→ 以美式为准');
  assert.ok(cof.staleEpisodes.some((e) => e.value === '拿铁'));
  const note = conflictNoteText(ev);
  assert.match(note, /以「西安」为准/); assert.match(note, /以「美式」为准/); assert.match(note, /过时/); assert.match(note, /不要再反问/);
  // 新说法来了 → 以新说法为准（旧事实标过时）
  const ev2 = detectFactEpisodeConflicts(facts, [{ text: '我昨天搬到杭州了，不是西安了', ts: '2026-12-14T15:00:00Z' }], { now: day('2026-12-14T16:00:00Z') });
  const r2 = ev2.conflicts.find((c) => c.domain === 'residence');
  assert.equal(r2.currentValue, '杭州'); assert.equal(r2.currentSource, 'episode');
  assert.ok(r2.staleFacts.some((f) => f.factId === 'xa'));
  assert.match(conflictNoteText(ev2), /画像已暂停/);
});

test('P0-B 写入对账：新说法候选确认 → 新事实落库、旧事实 supersede（槽位）、历史保留；旧原话不覆盖', () => {
  const a = 'recon-write';
  const old = mem.save(a, { text: '我已经搬家到西安了', scope: 'global', certainty: 'stated', topic: '居住生活', evidenceAt: undefined });
  assert.equal(old.ok, true);
  // 旧时间语句（at 早于旧事实）→ 无候选
  const stale = deterministicCorrectionCandidates({ actor: a, text: '我上周搬到杭州了，住在西湖区', at: day('2025-01-01T00:00:00Z'), store: mem });
  assert.equal(stale.facts.length, 0);
  // 新说法（at 晚于旧事实）→ 候选带 conflictWith
  const fresh = deterministicCorrectionCandidates({ actor: a, text: '我昨天搬到杭州了，不是西安了', at: Date.now() + 60000, store: mem });
  assert.equal(fresh.facts.length, 1);
  assert.equal(fresh.facts[0].text, '我搬到杭州了');
  assert.deepEqual(fresh.facts[0].conflictWith, [old.fact.factId]);
  // 模拟确认入库：save 新事实 → 城市槽 reconcileSlots 自动把旧事实失效（不删、历史保留）
  const saved = mem.save(a, { text: '我搬到杭州了', scope: 'global', certainty: 'confirmed', topic: '居住生活', source: '对话抽取 · 你确认的' });
  assert.equal(saved.ok, true);
  assert.ok(saved.slotUpdates.some((u) => u.factId === old.fact.factId && u.op === 'supersede'), '旧城市事实被 supersede');
  const after = mem.profileSnapshot(a).state.facts;
  const oldNow = after.find((f) => f.factId === old.fact.factId);
  assert.ok(oldNow.expiresAt != null && oldNow.expiresAt <= Date.now(), '旧事实 expiresAt 已过（失效不删除）');
  assert.equal(oldNow.supersededBy, saved.fact.factId);
  assert.ok(after.some((f) => f.factId === old.fact.factId), '历史仍在');
  assert.equal(after.filter((f) => f.expiresAt == null && /西安|杭州/.test(f.text)).length, 1, '当前只剩杭州一条');
});

test('P0-A loopMetrics：loop.warn / loop.hard_stop 计数可观测（只增、无原文、可重置）', () => {
  resetLoopMetrics();
  recordLoopWarn('same_tool_repeat'); recordLoopWarn('approaching_limit'); recordLoopWarn('same_tool_repeat');
  recordLoopHardStop('max_turns_exceeded', 'model_final');
  const s = loopMetricsSnapshot();
  assert.equal(s.warnTotal, 3); assert.equal(s.hardStopTotal, 1);
  assert.equal(s.warns.same_tool_repeat, 2); assert.equal(s.warns.approaching_limit, 1);
  assert.equal(s.hardStops.max_turns_exceeded, 1); assert.equal(s.fallbacks.model_final, 1);
  assert.ok(typeof s.lastAt === 'string');
  resetLoopMetrics();
  assert.equal(loopMetricsSnapshot().warnTotal, 0);
});

test('T1.1/T1.2 context 接线：记忆放不下 → 主题目录 + memory 工具 + 【本轮查到的记忆】含 R7 目标；工具执行可读', async () => {
  const a = 'ctx-owner';
  // 45 条普通事实（ensure indexOmitted>0）+ 目标事实（搬家/过敏/车/睡眠）
  mem.save(a, { text: '我已经搬家到西安了', scope: 'global', certainty: 'stated', topic: '居住生活' });
  mem.save(a, { text: '我开的是深蓝色沃尔沃 XC60', scope: 'global', certainty: 'stated', topic: '居住生活' });
  mem.save(a, { text: '我对花生严重过敏', scope: 'global', certainty: 'stated', topic: '健康运动' });
  mem.save(a, { text: '我这周睡眠很差，每天不到 5 小时', scope: 'global', certainty: 'stated', topic: '健康运动' });
  for (let i = 0; i < 44; i++) mem.save(a, { text: '日常记录第' + i + '条：普通事项' + i, scope: 'global', certainty: 'stated', topic: i % 2 ? '工作' : '其他' });
  const prep = (text) => prepareOwnerReply({ actor: a, text, history: [{ role: 'user', content: text }], taskTurns: [], conversationId: 'ctx-' + Math.random().toString(36).slice(2, 8) });
  const r = prep('我住在哪个城市');
  const sys = (r.messages && r.messages[0] && r.messages[0].content) || '';
  assert.match(sys, /【记忆主题目录】/, '记忆放不下时注入主题目录');
  assert.match(sys, /不是命中保证/);
  assert.match(sys, /【本轮查到的记忆】[\s\S]*已经搬家到西安/, '无 key 时靠 R7 概念路带出目标');
  const names = (r.tools || []).map((t) => t.function.name);
  assert.ok(names.includes('memory_search') && names.includes('list_memory_topics'), '目录出现时挂记忆工具');
  assert.equal(typeof r.toolContext.listMemoryTopics, 'function');
  // 工具链：list_memory_topics → memory_search(topic)
  const lt = await executeTool('list_memory_topics', {}, r.toolContext);
  assert.equal(lt.ok, true); assert.match(lt.text, /居住生活\(\d+\)/);
  const ms = await executeTool('memory_search', { topic: '居住生活' }, r.toolContext);
  assert.equal(ms.ok, true); assert.match(ms.text, /搬家到西安/); assert.equal(ms.data.mode, 'topic');
  const none = await executeTool('memory_search', {}, r.toolContext);
  assert.equal(none.ok, false, 'query/topic 至少一个');
  // 高敏当轮问到：过敏/睡眠/车都能被带出（不依赖工具）
  for (const [q, re] of [['我有什么忌口', /花生严重过敏/], ['我睡得好不好', /睡眠很差/], ['我开什么车', /沃尔沃/]]) {
    const rr = prep(q);
    const s = (rr.messages && rr.messages[0] && rr.messages[0].content) || '';
    const retPart = s.includes('【本轮查到的记忆】') ? s.slice(s.indexOf('【本轮查到的记忆】')) : '';
    assert.match(retPart, re, q + ' 应由概念路带出');
  }
  // 噪音问句不误扩：不出现目标事实
  const noise = prep('今天天气怎么样');
  const nsys = (noise.messages && noise.messages[0] && noise.messages[0].content) || '';
  const nret = nsys.includes('【本轮查到的记忆】') ? nsys.slice(nsys.indexOf('【本轮查到的记忆】')) : '';
  assert.doesNotMatch(nret, /搬家到西安|花生严重过敏|沃尔沃/, '噪音不触发概念扩展');
  // 工具列表顺序（只增；既有名保留）
  assert.deepEqual(MEMORY_TOOLS.map((t) => t.function.name), ['memory_search', 'list_memory_topics', 'update_memory', 'forget_memory']);
});
