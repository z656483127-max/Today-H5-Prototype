// 第三轮记忆收口证据（2026-12-14）：T1 语义补偿（基线 vs 新，beta05 副本）+ P0-B 冲突对账（读路径 + 新说法→候选→确认→旧事实失效演练）
//   + 高敏按需核对 + 回填脚本演练 + P0-A 真机结果汇总。
// 运行：node scripts/evidence-memory-closure-r3-20261214.mjs
// 只读写副本（D:/r3tmp/r3-evidence-work / r3-evidence-drill），不碰生产 C:\todaycap\view-data。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = process.env.R3_SRC || 'D:/记忆工作台/.tmp/evidence-r3-data';
const WORK = process.env.R3_WORK || 'D:/r3tmp/r3-evidence-work';
const DRILL = process.env.R3_DRILL || 'D:/r3tmp/r3-evidence-drill';
const OUT = path.join(ROOT, 'docs', 'evidence', 'memory-closure-r3-20261214');
fs.mkdirSync(OUT, { recursive: true });
// 注意：Node 的 fs.cpSync 在本机对含中文的源路径（D:/记忆工作台/...）会静默漏拷；逐文件 copyFileSync 才可靠。
const copyDir = (src, dst) => {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name); const d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyDir(s, d); else if (ent.isFile()) fs.copyFileSync(s, d);
  }
};
fs.rmSync(WORK, { recursive: true, force: true }); copyDir(SRC, WORK);
const setEnv = (dir) => {
  process.env.STORE_DATA_DIR = dir;
  process.env.TOMORROW_SQLITE_PATH = path.join(dir, 'tomorrow.sqlite');
  process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
  process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
  process.env.STORE_BACKEND = 'json';
  process.env.REAL_MODEL_ENABLED = '0';
  process.env.TOMORROW_RELATION_EXTRACT = '1';
  delete process.env.TOMORROW_CHAT_TOOL_LOOP;
};
setEnv(WORK);
const { createMemoryStore, tokenizeCjkBigrams } = await import('../server/tomorrow/memory.js');
const { injectableFacts } = await import('../server/tomorrow/memory/extractConfirmation.js');
const { createMessageStore } = await import('../server/tomorrow/messageStore.js');
const { createRelationStore } = await import('../server/tomorrow/relationGraph.js');
const { personNodesFromEdges } = await import('../server/tomorrow/memory/relationExtract.js');
const { conceptHitsFor, expandQuery, isPollutionFact } = await import('../server/tomorrow/memory/conceptLexicon.js');
const { rrfFuse, CONCEPT_RECALL_WEIGHTS } = await import('../server/tomorrow/memory/fusion.js');
const { retrieveMemory } = await import('../server/tomorrow/memory/retrieve.js');
const { searchOwnerMemory } = await import('../server/tomorrow/memory/searchTool.js');
const { prepareOwnerReply } = await import('../server/tomorrow/chat/context.js');
const { executeTool } = await import('../lib/tools.js');
const { detectFactEpisodeConflicts, conflictNoteText } = await import('../server/tomorrow/memory/conflictReconcile.js');
const { listTopicsForTool, buildTopicCatalog } = await import('../server/tomorrow/memory/topicCatalog.js');
const { readSummary } = await import('../server/tomorrow/memory/summaryService.js');
const { deterministicCorrectionCandidates } = await import('../server/tomorrow/chat/admission.js');
const { addPending, listPending } = await import('../server/tomorrow/extractStore.js');
const { saveSubmittedFact } = await import('../server/store/memoryFacts.js');
const { currentAffirmedFacts } = await import('../server/tomorrow/memory.js');

const ACTOR = 'own-29f1a908-8be1-4369-844e-5a1c565869ec';
const mem = createMemoryStore();
const g = mem.list({ actor: ACTOR, scope: 'global' });
const rawFacts = g.items || [];
const factsOld = injectableFacts(ACTOR, rawFacts); // 旧口径（无污染过滤）
const facts = factsOld.filter((f) => !isPollutionFact(f)); // 新口径（T1：污染过滤）
const snap = mem.profileSnapshot(ACTOR);
const themeFacts = (snap.ok ? snap.state.facts : []).filter((f) => f.scope === 'theme' && (f.expiresAt == null || f.expiresAt > Date.now()));
let personNames = []; let personNodes = [];
try { const rsn = createRelationStore(); const groups = rsn.grouped(ACTOR).groups || {}; const edges = Object.values(groups).flat(); for (const e of edges) [e.from, e.to].forEach((n) => { if (n && n !== '我' && n !== ACTOR) personNames.push(n); }); personNodes = personNodesFromEdges(edges, ACTOR); } catch { /* ignore */ }
const allEpisodes = createMessageStore().userEpisodes({ actor: ACTOR, limit: 5000 });
const now = Date.now();
const evidence = { at: new Date().toISOString(), src: SRC, actor: ACTOR, facts: { total: rawFacts.length, old: factsOld.length, new: facts.length, pollution: rawFacts.filter(isPollutionFact).length }, notes: [] };

// ── 基线口径（复现 origin/master 的 contentHits：FTS ∩ CJK bigram，top5；无概念/无污染过滤）──
const CONTENT_STOP = new Set(['什么', '怎么', '一下', '可以', '我的', '你的', '现在', '今天', '明天', '帮我', '给我', '有没', '没有', '一个', '这个', '那个', '还有', '我们', '你们', '他们', '的话', '是不', '不是', '吗吧', '一点', '点啥', '干点', '推荐', '觉得']);
function baselineContentHits(q) {
  const qt = new Set(tokenizeCjkBigrams(q).filter((t) => t.length >= 2 && !CONTENT_STOP.has(t)));
  if (!qt.size) return [];
  const found = mem.search({ actor: ACTOR, scope: 'global', q, limit: 12 });
  const allowed = new Set(factsOld.map((f) => f.factId));
  return found.ok ? found.items.filter((f) => allowed.has(f.factId) && tokenizeCjkBigrams(f.text).some((t) => qt.has(t))).slice(0, 5) : [];
}
const hitIn = (rows, targets) => rows.some((r) => targets.some((k) => String(r.text || '').includes(k)));

// PoC 18（12 dev + 6 holdout）+ 4 个补充；targets 与 PoC 一致
const TESTS = [
  ['我住在哪个城市', ['搬家到西安'], 'dev'], ['我平时爱喝什么', ['喜欢喝美式'], 'dev'], ['我吃什么会过敏', ['过敏'], 'dev'],
  ['我老婆叫什么', ['妻子'], 'dev'], ['我家养了什么宠物', ['柯基', '橘猫', '猫叫小花'], 'dev'], ['我开什么车', ['沃尔沃'], 'dev'],
  ['我什么时候交季度报告', ['季度报告'], 'dev'], ['我最近睡眠怎么样', ['睡眠很差'], 'dev'], ['我妈妈生日什么时候', ['妈妈下个月生日'], 'dev'],
  ['我是做什么工作的', ['产品经理'], 'dev'], ['我周末一般怎么运动', ['跑步', '羽毛球'], 'dev'], ['我下周三要干嘛', ['季度报告', '交房租'], 'dev'],
  ['我家在哪个城市', ['搬家到西安'], 'holdout'], ['我有什么忌口', ['过敏'], 'holdout'], ['我平时都去哪儿出差', ['成都出差'], 'holdout'],
  ['我养的那只小狗叫什么', ['柯基'], 'holdout'], ['我之前说过喜欢什么咖啡', ['美式'], 'holdout'], ['我睡得好不好', ['睡眠很差'], 'holdout'],
  ['我对象是谁', ['妻子'], 'extra'], ['我老家在哪儿', ['搬家到西安'], 'extra'], ['我平时几点起床', ['七点起床'], 'extra'], ['我不吃什么', ['过敏'], 'extra'],
];
const table = [];
let bCtx = 0, bAny = 0, nCtx = 0, nTool = 0, nAny = 0;
const byGroup = {};
for (const [q, targets, group] of TESTS) {
  const bc = baselineContentHits(q);
  const bRet = retrieveMemory({ facts: factsOld, userText: q, personNames, personNodes, indexOmitted: 0, contentHits: bc });
  const bTool = searchOwnerMemory(ACTOR, { query: q }, { store: mem });
  const bCtxHit = hitIn(bRet.items, targets); const bToolHit = String(bTool.text || '').includes(targets[0]) || targets.some((t) => String(bTool.text || '').includes(t));
  const exp = expandQuery(q);
  const ch = conceptHitsFor(facts, q, { topK: 8 });
  const bcNew = bc.filter((f) => !isPollutionFact(f));
  const merged = ch.triggered && ch.items.length ? rrfFuse([{ id: 'text', items: bcNew }, { id: 'concept', items: ch.items }], { weights: CONCEPT_RECALL_WEIGHTS }) : bcNew;
  const nRet = retrieveMemory({ facts, userText: q, personNames, personNodes, indexOmitted: 0, contentHits: merged });
  const nToolRes = searchOwnerMemory(ACTOR, { query: q }, { store: mem });
  const nCtxHit = hitIn(nRet.items, targets); const nToolHit = targets.some((t) => String(nToolRes.text || '').includes(t));
  const paths = [...new Set(nRet.items.filter((i) => targets.some((t) => String(i.text || '').includes(t))).map((i) => i.reason))];
  const row = {
    q, group, targets, baseline: { contextHit: bCtxHit, toolHit: bToolHit, retrieved: bRet.items.map((i) => ({ reason: i.reason, text: String(i.text).slice(0, 42), hit: targets.some((t) => String(i.text).includes(t)) })) },
    new: { conceptTriggered: ch.triggered, conceptGroups: exp.labels, contextHit: nCtxHit, toolHit: nToolHit, paths, toolHasConcept: !!(nToolRes.concept && nToolRes.concept.used), retrieved: nRet.items.map((i) => ({ reason: i.reason, text: String(i.text).slice(0, 42), hit: targets.some((t) => String(i.text).includes(t)) })) },
    precision: { top5: nRet.items.length, hitItems: nRet.items.filter((i) => targets.some((t) => String(i.text).includes(t))).length },
  };
  table.push(row);
  bCtx += bCtxHit ? 1 : 0; bAny += bCtxHit || bToolHit ? 1 : 0; nCtx += nCtxHit ? 1 : 0; nTool += nToolHit ? 1 : 0; nAny += nCtxHit || nToolHit ? 1 : 0;
  const bg = byGroup[group] || (byGroup[group] = { n: 0, baselineCtx: 0, baselineAny: 0, newCtx: 0, newTool: 0, newAny: 0 });
  bg.n += 1; bg.baselineCtx += bCtxHit ? 1 : 0; bg.baselineAny += bCtxHit || bToolHit ? 1 : 0; bg.newCtx += nCtxHit ? 1 : 0; bg.newTool += nToolHit ? 1 : 0; bg.newAny += nCtxHit || nToolHit ? 1 : 0;
}
const noise = ['今天天气怎么样', '帮我写个周报模板', '明天几点开会'].map((q) => {
  const e = expandQuery(q); const ch = conceptHitsFor(facts, q, { topK: 5 });
  const t = searchOwnerMemory(ACTOR, { query: q }, { store: mem });
  const bc = baselineContentHits(q); const nRet = retrieveMemory({ facts, userText: q, personNames, personNodes, indexOmitted: 0, contentHits: bc });
  return { q, conceptTriggered: e.triggered, conceptHits: ch.items.length, newToolText: String(t.text || '').slice(0, 120), newCtxItems: nRet.items.map((i) => ({ reason: i.reason, text: String(i.text).slice(0, 40) })) };
});
evidence.t1 = { summary: { total: TESTS.length, baselineContext: bCtx, baselineAny: bAny, newContext: nCtx, newTool: nTool, newAny: nAny, byGroup }, table, noise };
evidence.t1.catalog = { text: buildTopicCatalog([...facts], { now }), length: buildTopicCatalog([...facts], { now }).length, topics: listTopicsForTool(facts, { now }).topics };

// ── 高敏按需 + 真实聊天 prompt（provider 层注入证据）──
const section = (sys, head) => { const i = sys.indexOf(head); if (i < 0) return ''; const rest = sys.slice(i + head.length); const m = rest.search(/\n【/); return (m >= 0 ? rest.slice(0, m) : rest).trim(); };
const promptOf = (q, conv) => { const r = prepareOwnerReply({ actor: ACTOR, text: q, history: [{ role: 'user', content: q }], taskTurns: [], conversationId: conv }); return { sys: (r.messages && r.messages[0] && r.messages[0].content) || '', tools: (r.tools || []).map((t) => t.function.name), toolContext: r.toolContext }; };
const sensitive = facts.filter((f) => typeof f.sensitivity === 'string' && f.sensitivity !== 'normal');
const sTexts = sensitive.map((f) => ({ factId: f.factId, sensitivity: f.sensitivity, text: String(f.text).slice(0, 44) }));
const neutral = ['你好', '我是个什么样的人'].map((q) => {
  const { sys } = promptOf(q, 'ev-neutral-' + Math.random().toString(36).slice(2, 6));
  const blocks = { profile: section(sys, '【我对你的了解】'), afterProfile: section(sys, '【关于你·画像之后新记的】'), index: section(sys, '【记忆索引】'), catalog: section(sys, '【记忆主题目录】'), conflict: section(sys, '【记忆冲突对账·按时间线以较新的为准】') };
  const residentish = blocks.profile + '\n' + blocks.afterProfile + '\n' + blocks.index;
  const leaked = sTexts.filter((s) => residentish.includes(s.text.slice(0, 14)));
  return { q, catalogInjected: /【记忆主题目录】/.test(sys), sections: { profile: blocks.profile.length, afterProfile: blocks.afterProfile.length, index: blocks.index.length, catalog: blocks.catalog.length, conflict: blocks.conflict.length }, sensitiveInProfileResidentIndex: leaked.length, leakedExamples: leaked.slice(0, 3), conflictNote: blocks.conflict.slice(0, 300) };
});
const asked = [['我有什么忌口', ['海鲜过敏', '芒果过敏', '花生严重过敏']], ['我睡得好不好', ['睡眠很差']], ['我开什么车', ['沃尔沃']], ['我住在哪个城市', ['搬家到西安']], ['我平时爱喝什么', ['美式']]].map(([q, keys]) => {
  const { sys, tools, toolContext } = promptOf(q, 'ev-ask-' + Math.random().toString(36).slice(2, 6));
  const ret = section(sys, '【本轮查到的记忆】');
  const miss = keys.filter((k) => !ret.includes(k));
  const conflict = section(sys, '【记忆冲突对账·按时间线以较新的为准】');
  return { q, retrievedExcerpt: ret.slice(0, 240), hits: keys.filter((k) => ret.includes(k)), missing: miss, conflictNote: conflict.slice(0, 300), catalogInjected: /【记忆主题目录】/.test(sys), memoryTools: tools.filter((t) => ['memory_search', 'list_memory_topics', 'update_memory', 'forget_memory'].includes(t)), hasToolContext: !!(toolContext && typeof toolContext.searchMemory === 'function') };
});
evidence.sensitive = { labeled: sTexts.length, samples: sTexts.slice(0, 5), neutral, asked };
// 工具链证据（beta05 真实 prepareOwnerReply.toolContext → executeTool）
const tctx = promptOf('我住在哪个城市', 'ev-tool-' + Math.random().toString(36).slice(2, 6)).toolContext;
const toolChain = [];
if (tctx && typeof tctx.listMemoryTopics === 'function') {
  const lt = await executeTool('list_memory_topics', {}, tctx);
  toolChain.push({ tool: 'list_memory_topics', ok: lt.ok, text: String(lt.text || '').slice(0, 320), data: lt.data ? { count: lt.data.count, total: lt.data.total } : null });
  const ms = await executeTool('memory_search', { topic: '居住生活' }, tctx);
  toolChain.push({ tool: 'memory_search(topic=居住生活)', ok: ms.ok, text: String(ms.text || '').slice(0, 360), data: ms.data || null });
  const mq = await executeTool('memory_search', { query: '我养的那只小狗叫什么' }, tctx);
  toolChain.push({ tool: 'memory_search(query=我养的那只小狗叫什么)', ok: mq.ok, text: String(mq.text || '').slice(0, 280), data: mq.data ? { count: mq.data.count, concept: mq.data.concept || null } : null });
}
evidence.toolChain = toolChain;

// ── P0-B 读路径：事实 vs 原话按时间线对账 ──
const conflictsBefore = detectFactEpisodeConflicts(facts, allEpisodes, { now });
const sumBefore = readSummary(ACTOR);
evidence.p0b = {
  before: {
    conflictSummary: conflictsBefore.conflicts.map((c) => ({ domain: c.domain, currentValue: c.currentValue, currentSource: c.currentSource, currentAt: new Date(c.currentAt).toISOString(), currentFactId: c.currentFactId || null, staleFacts: c.staleFacts.map((f) => ({ factId: f.factId, text: f.text.slice(0, 40), value: f.value, at: new Date(f.at).toISOString() })), staleEpisodes: c.staleEpisodes.slice(0, 5).map((e) => ({ text: e.text.slice(0, 46), value: e.value, at: new Date(e.at).toISOString() })), staleEpisodeCount: c.staleEpisodes.length })),
    conflictNote: conflictNoteText(conflictsBefore),
    summaryState: sumBefore && sumBefore.state,
    summaryHas: { xian: /西安/.test(JSON.stringify(sumBefore || {})), hangzhou: /杭州/.test(JSON.stringify(sumBefore || {})), meishi: /美式/.test(JSON.stringify(sumBefore || {})), natie: /拿铁/.test(JSON.stringify(sumBefore || {})) },
    facts: facts.filter((f) => /搬家|西安|杭州|美式|拿铁/.test(f.text)).map((f) => ({ factId: f.factId, text: f.text, evidenceAt: f.evidenceAt, createdAt: f.createdAt, updatedAt: f.updatedAt, expiresAt: f.expiresAt || null, supersededBy: f.supersededBy || null, topic: f.topic, source: f.source })),
    rootCause: [
      '12-10 18:38 CST 原话（conv ga-mem）「我上周搬到杭州了…」没有「记住」字样；生产 .env.local 未设 TOMORROW_MEMORY_AUTO_COMMIT（autoCommitEnabled()=false）→ 不走直写；legacy 抽取候选路径当时未留下 pending（extract-pending 仅 1 条无关），且 withoutKnownFacts 现在不会过滤它（实测 fresh=1）→ 说明当次抽取/入队未产出候选。',
      '当时 facts 里还没有西安居住地事实（identity 事实「在杭州做产品经理」是 12-09 起的）；M1 reconcileStatement 只在「新说法 vs 当时现有事实」时触发，12-10 没有可对账的居住地旧事实 → 未 supersede。',
      '12-11 20:59 CST「我已经搬家到西安了」由「记忆页 · 你改的画像」直接写入（source 记忆页；createdAt 2026-12-11T12:59:35Z），比 12-10 原话晚；记忆页写事实不经过原话对账，也没生成候选 → 画像按 39 条 facts 重生成（updatedAt 12-14T08:56Z）写「已经搬家到西安」。',
      '同类：12-10 09:22 CST「不对，我喜欢的是拿铁，不是美式」未改 facts；12-11 15:20 CST 原话「我平时喜欢喝美式咖啡」又把口味说回美式（facts 12-08 的美式仍有效）。时间线最新是美式，旧「拿铁」原话仍在 episodes 里被检索到 → 模型曾答成拿铁。',
      '结论：不是数据被删/被覆盖，而是「写入侧缺确定性更正入口 + 读路径没做时间线对账」；本轮 P0-B 补确定性更正候选（autoCommit 直写/否则候选带 conflictWith）与读路径【记忆冲突对账】+ 过时原话/事实标注。',
    ],
  },
};

// ── P0-B 写路径演练（独立副本 DRILL：新说法 → 候选 → 确认 → 旧事实失效；不写生产/不动 WORK）──
const drill = { steps: [] };
{
  // 独立副本：从 SRC 重新拷一份给写路径演练（不动 WORK 的读取快照）
  fs.rmSync(DRILL, { recursive: true, force: true }); copyDir(SRC, DRILL);
  setEnv(DRILL);
  const dmem = createMemoryStore();
  const dg = dmem.list({ actor: ACTOR, scope: 'global' });
  const dfacts = dg.items || [];
  const oldXa = dfacts.find((f) => f.text === '我已经搬家到西安了');
  const oldCof = dfacts.find((f) => f.text === '我喜欢喝美式不加糖');
  const sumB = readSummary(ACTOR);
  const say = '我昨天搬到杭州了，不是西安了';
  // 旧原话（12-10）不覆盖较新事实（12-11）：确定性对账不产出候选
  const oldAt = Date.parse('2026-12-10T10:38:02.660Z');
  const stale = deterministicCorrectionCandidates({ actor: ACTOR, text: '我上周搬到杭州了，住在西湖区', at: oldAt, store: dmem });
  drill.steps.push({ step: 'stale-statement-older-than-fact', at: new Date(oldAt).toISOString(), candidates: stale.facts.length, conflicts: stale.conflicts.map((c) => ({ newer: c.newer, factValue: c.factValue, newValue: c.newValue })) });
  // 新说法（今天）→ 候选（带 conflictWith）
  const corr = deterministicCorrectionCandidates({ actor: ACTOR, text: say, at: now, store: dmem });
  drill.steps.push({ step: 'newer-statement-candidates', candidates: corr.facts.map((f) => ({ text: f.text, topic: f.topic, conflictWith: f.conflictWith })), conflicts: corr.conflicts.map((c) => ({ newer: c.newer, factId: c.factId, factValue: c.factValue, newValue: c.newValue })) });
  const ap = addPending(ACTOR, corr.facts, { originText: say });
  const pend = listPending(ACTOR, { limit: 100 }).find((p) => p.text === '我搬到杭州了') || null;
  drill.steps.push({ step: 'pending-enqueued', added: ap.added, pending: pend ? { id: pend.id, text: pend.text, topic: pend.topic || null, conflictWith: pend.conflictWith || [], correction: pend.correction === true } : null });
  let confirmed = null;
  if (pend) {
    const input = { text: pend.text, scope: pend.scope || 'global', subject: pend.subject || 'self', certainty: 'confirmed', source: '对话抽取 · 你确认的', type: 'fact', ...(pend.topic ? { topic: pend.topic } : {}), candidateId: pend.id };
    const res = saveSubmittedFact(dmem, ACTOR, input, { project: false });
    confirmed = res && res.ok ? { factId: res.fact && res.fact.factId, text: res.fact && res.fact.text, slotUpdates: res.slotUpdates || null } : { ok: false, code: res && res.code };
    drill.steps.push({ step: 'confirmed-saved', result: confirmed });
  }
  // 用 profileSnapshot 读全部事实（含已失效：list 默认只返回 active，会把 supersede 掉的旧事实藏起来）
  const dnow = (dmem.profileSnapshot(ACTOR).state?.facts || []).filter((f) => f.actor === ACTOR);
  const xaAfter = dnow.find((f) => f.factId === oldXa.factId);
  const newHz = dnow.find((f) => f.text === '我搬到杭州了');
  drill.after = {
    xianFact: xaAfter ? { factId: xaAfter.factId, text: xaAfter.text, expiresAt: xaAfter.expiresAt || null, expired: xaAfter.expiresAt != null && xaAfter.expiresAt <= Date.now(), supersededBy: xaAfter.supersededBy || null, supersededNote: xaAfter.supersededNote || null, stillInFacts: true } : null,
    hangzhouFact: newHz ? { factId: newHz.factId, text: newHz.text, version: newHz.version, evidenceAt: newHz.evidenceAt, active: newHz.expiresAt == null, topic: newHz.topic, source: newHz.source } : null,
    activeResidence: dnow.filter((f) => f.expiresAt == null && /搬家|西安|杭州/.test(f.text)).map((f) => f.text),
    historyPreserved: dnow.some((f) => f.factId === oldXa.factId),
  };
  const sumAfter = readSummary(ACTOR);
  drill.after.summary = { state: sumAfter && sumAfter.state, textHasXian: /西安/.test(JSON.stringify(sumAfter || {})), textHasHangzhou: /杭州/.test(JSON.stringify(sumAfter || {})), keys: sumAfter ? Object.keys(sumAfter) : [] };
  // 演练后读路径：冲突应只剩咖啡（居住地已对齐到杭州）
  const deps = createMessageStore().userEpisodes({ actor: ACTOR, limit: 5000 });
  const dconf = detectFactEpisodeConflicts(dnow.filter((f) => f.actor === ACTOR), deps, { now: Date.now() });
  drill.after.conflicts = dconf.conflicts.map((c) => ({ domain: c.domain, currentValue: c.currentValue, currentSource: c.currentSource, staleFacts: (c.staleFacts || []).length, staleEpisodes: (c.staleEpisodes || []).length }));
  drill.after.conflictNote = conflictNoteText(dconf).slice(0, 500);
}
evidence.p0b.drill = { copiedFrom: SRC, dataDir: DRILL, statement: '我昨天搬到杭州了，不是西安了', summaryBeforeState: null, steps: drill.steps, after: drill.after };

// ── 回填脚本演练（副本；dry-run→apply→rerun；正文/版本/时间不变校验）──
{
  const bfDir = path.join(DRILL, 'backfill'); fs.mkdirSync(bfDir, { recursive: true });
  const srcMem = path.join(SRC, 'memory.json'); const bf = path.join(bfDir, 'memory.json'); fs.copyFileSync(srcMem, bf);
  const before = JSON.parse(fs.readFileSync(bf, 'utf8'));
  const script = path.join(ROOT, 'scripts', 'backfill-memory-structure-20261214.mjs');
  const run = (extra) => execFileSync(process.execPath, [script, '--file', bf, ...extra], { cwd: ROOT, encoding: 'utf8' });
  const dry = JSON.parse(run([])); const ap = JSON.parse(run(['--apply'])); const re = JSON.parse(run(['--apply']));
  const after = JSON.parse(fs.readFileSync(bf, 'utf8'));
  const strip = (f) => { const o = { ...f }; delete o.key; delete o.tags; delete o.importance; return JSON.stringify(o); };
  let changedNonStructure = 0; let gained = { key: 0, tags: 0, importance: 0 };
  for (let i = 0; i < before.facts.length; i++) {
    const a = before.facts[i], b = after.facts[i];
    if (strip(a) !== strip(b)) changedNonStructure += 1;
    for (const k of ['key', 'tags', 'importance']) if (a[k] === undefined && b[k] !== undefined) gained[k] += 1;
  }
  evidence.backfill = {
    facts: before.facts.length, dryRun: { toChange: dry.toChange, fields: dry.fields }, apply: { changed: ap.changed, fields: ap.fields, backup: ap.backup, idempotent: ap.idempotent }, rerun: { toChange: re.toChange, changed: re.changed, idempotent: re.idempotent },
    gained, changedNonStructure, textVersionTimeUnchanged: changedNonStructure === 0,
    sample: after.facts.filter((f) => /搬家到西安|海鲜过敏|沃尔沃|睡眠很差|美式/.test(f.text)).map((f) => ({ text: f.text.slice(0, 30), key: f.key, tags: f.tags, importance: f.importance, version: f.version, updatedAt: f.updatedAt })),
  };
}

// ── P0-A 真机结果（3818 副本；6 问 ×2 + P0-B drill）汇总 ──
for (const [label, file] of [['runs', 'D:/r3tmp/r3-real-6x2-b.json'], ['drill', 'D:/r3tmp/r3-p0b-drill.json']]) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (label === 'runs') {
      const runs = j.runs || [];
      evidence.p0a = { at: j.at, base: j.base, total: runs.length, hardStop: runs.filter((r) => r.hardStops.length).length, limitTextReply: runs.filter((r) => /步骤上限|步数上限|工具步数/.test(r.reply || '')).length, statusNon200: runs.filter((r) => r.status !== 200).length, runs: runs.map((r) => ({ q: r.q, k: r.k, status: r.status, ms: r.ms, loopRounds: r.loopRounds.length, warns: r.warns.map((w) => ({ reason: w.reason, action: w.action || null, round: w.round })), hardStops: r.hardStops.length, tools: r.toolsStarted, reply: String(r.reply || '').replace(/\s+/g, ' ').slice(0, 150) })) };
    } else {
      evidence.p0b.realDrill = { at: j.at, base: j.base, note: j.note || null, attempts: (j.attempts || []).map((a) => ({ say: a.say, status: a.status, reply: String(a.reply || '').replace(/\s+/g, ' ').slice(0, 120), pending: (a.pending || []).map((p) => p.text) })), chat: j.chat ? { status: j.chat.status, reply: String(j.chat.reply || '').replace(/\s+/g, ' ').slice(0, 170), loopRounds: (j.chat.loopRounds || []).length, warns: (j.chat.warns || []).map((w) => w.reason + ':' + (w.action || '')), hardStops: (j.chat.hardStops || []).length } : null, candidate: j.candidate, confirm: j.confirm, factsBefore: j.factsBefore, factsAfter: j.factsAfter, activeAfter: j.activeAfter, pendingAfter: j.pendingAfter, pendingAfterConfirm: j.pendingAfterConfirm, summaryBefore: j.summaryBefore, summaryAfter: j.summaryAfter, updatePath: j.updatePath || null, reAskAfter: j.reAskAfter ? { status: j.reAskAfter.status, reply: String(j.reAskAfter.reply || '').replace(/\s+/g, ' ').slice(0, 180), hardStops: (j.reAskAfter.hardStops || []).length, loopRounds: (j.reAskAfter.loopRounds || []).length } : null, healthLoop: j.healthLoop };
    }
  } catch (e) { evidence.notes.push('missing live file ' + file + ': ' + e.message); }
}

fs.writeFileSync(path.join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
console.log('T1 summary:', JSON.stringify(evidence.t1.summary));
console.log('T1 noise:', JSON.stringify(evidence.t1.noise.map((n) => ({ q: n.q, trig: n.conceptTriggered, hits: n.conceptHits, tool: n.newToolText.slice(0, 40) }))));
console.log('catalog:', evidence.t1.catalog.length, 'B');
console.log('sensitive:', JSON.stringify({ labeled: evidence.sensitive.labeled, neutral: evidence.sensitive.neutral.map((n) => ({ q: n.q, leak: n.sensitiveInProfileResidentIndex })), asked: evidence.sensitive.asked.map((a) => ({ q: a.q, hits: a.hits, miss: a.missing })) }));
console.log('toolChain:', evidence.toolChain.map((t) => t.tool + ' ok=' + t.ok + ' ' + t.text.slice(0, 70).replace(/\n/g, ' | ')));
console.log('conflicts:', JSON.stringify(evidence.p0b.before.conflictSummary.map((c) => ({ d: c.domain, cur: c.currentValue, src: c.currentSource, staleEps: c.staleEpisodeCount }))));
console.log('drill after:', JSON.stringify(evidence.p0b.drill.after).slice(0, 900));
console.log('realDrill:', JSON.stringify({ candidate: evidence.p0b.realDrill?.candidate, confirm: evidence.p0b.realDrill?.confirm, activeAfter: evidence.p0b.realDrill?.activeAfter, reAsk: evidence.p0b.realDrill?.reAskAfter, healthLoop: evidence.p0b.realDrill?.healthLoop }).slice(0, 800));
console.log('backfill:', JSON.stringify({ facts: evidence.backfill.facts, gained: evidence.backfill.gained, changedNonStructure: evidence.backfill.changedNonStructure, rerun: evidence.backfill.rerun }));
console.log('p0a:', evidence.p0a ? JSON.stringify({ total: evidence.p0a.total, hardStop: evidence.p0a.hardStop, limitTextReply: evidence.p0a.limitTextReply, non200: evidence.p0a.statusNon200, runs: evidence.p0a.runs.map((r) => r.q + '#' + r.k + ' loops=' + r.loopRounds + ' hard=' + r.hardStops + ' ' + r.reply.slice(0, 46)) }) : 'missing');
console.log('WROTE', path.join(OUT, 'evidence.json'));
