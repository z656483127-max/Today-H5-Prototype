// W1 语义检索（2026-12-14）：fake embedding 全程不联网、不读 DASHSCOPE_API_KEY。
// 覆盖：换说法命中（retrieve R6 + memory_search hybrid）、聊天预取→同步读路径、owner 隔离、删除/取代不返回、
//       embed 抛错/超时 fail-open 回退纯 FTS、增量重嵌入、上限/裁剪、注销清除、融合红线（只消费名次）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  semanticRecall, prefetchSemanticRecall, cachedSemanticRecall, syncSemanticIndex,
  semanticStats, resetSemanticStats, resetSemanticCaches,
} from './memory/semanticIndex.js';
import { searchOwnerMemory, searchOwnerMemoryHybrid } from './memory/searchTool.js';
import { retrieveMemory } from './memory/retrieve.js';
import { rrfFuse, RRF_WEIGHTS, HYBRID_RECALL_WEIGHTS } from './memory/fusion.js';
import { createMemoryStore } from './memory.js';
import { createMessageStore } from './messageStore.js';
import { prepareOwnerReply } from './chat/context.js';

// 2026-12-14 第二轮：本文件是 W1（R6 embedding 语义分路）自身的隔离测试——断言「无 key/未预取 → 纯 FTS 原行为」。
// T1 概念/同义补偿默认开（会补上零词面重合的「我住在哪个城市→搬家到西安」）；这里显式关掉概念路，
// 保持 W1 语义分路对照面的原意；T1 开态行为/高敏按需断言见 memory/recall-compensation.test.mjs。
process.env.TOMORROW_MEMORY_CONCEPT = '0';

// ── fake embedding：按「概念」给向量，故意让同义句没有词面重叠但向量相近（不联网） ──────────────────
const CONCEPTS = [
  { re: /住在|哪个城市|搬家|西安|定居|城市|住哪/, vec: [0.96, 0.16, 0.06, 0.02, 0, 0, 0, 0] },
  { re: /咖啡|美式|喝什么|爱喝|手冲/, vec: [0.08, 0.95, 0.14, 0.03, 0, 0, 0, 0] },
  { re: /健身|运动|锻炼|跑步/, vec: [0.03, 0.10, 0.95, 0.12, 0, 0, 0, 0] },
  { re: /猫|宠物|团子|养了/, vec: [0.02, 0.06, 0.12, 0.95, 0, 0, 0, 0] },
  { re: /东航|出差|坐飞机|航班/, vec: [0.04, 0.05, 0.08, 0.10, 0.96, 0, 0, 0] },
];
function conceptVec(text) {
  const s = String(text || '');
  const v = new Array(8).fill(0);
  let hit = false;
  for (const c of CONCEPTS) if (c.re.test(s)) { hit = true; for (let i = 0; i < 8; i++) v[i] += c.vec[i]; }
  if (!hit) { v[5] = 0.5; v[6] = 0.5; v[7] = 0.5; } // 与所有概念无关 → 余弦低于阈值
  return v;
}
const fakeEmbed = async ({ texts }) => ({ ok: true, data: { embeddings: texts.map(conceptVec) } });
function trackingEmbed(calls) {
  return async ({ texts }) => { calls.push([...texts]); return { ok: true, data: { embeddings: texts.map(conceptVec) } }; };
}

function mkTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mem-sem-'));
}
function setup(actor = 'sem-alice') {
  const dir = mkTmp();
  const mem = createMemoryStore({ filePath: path.join(dir, 'memory.json'), fts: true });
  const messages = createMessageStore({ filePath: path.join(dir, 'messages.json'), mode: 'json' });
  return { dir, mem, messages, idxPath: path.join(dir, 'memory-embeddings.json'), actor, now: Date.now() };
}
function readIndex(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function saveFact(mem, actor, text, extra = {}) {
  const r = mem.save(actor, { text, scope: 'global', certainty: 'stated', source: 'semantic-test', ...extra });
  assert.equal(r.ok, true, 'save failed: ' + JSON.stringify(r));
  return r.fact;
}
function globalFacts(mem, actor) {
  const r = mem.list({ actor, scope: 'global' });
  assert.equal(r.ok, true);
  return r.items;
}
function withEnv(key, value, fn) {
  const prev = process.env[key];
  process.env[key] = value;
  return Promise.resolve().then(fn).finally(() => { if (prev === undefined) delete process.env[key]; else process.env[key] = prev; });
}

// ── 1. 换说法命中：无词面重叠的同义查询 ───────────────────────────────────────────────────────────
test('换说法也能找到：无词面重叠的「我住在哪个城市」语义命中「已经搬家到西安」（retrieve R6 + memory_search hybrid）', async () => {
  resetSemanticStats();
  const { mem, messages, idxPath, actor, now } = setup('sem-alice');
  const xi = saveFact(mem, actor, '已经搬家到西安');
  saveFact(mem, actor, '我喜欢喝美式咖啡');
  saveFact(mem, actor, '我的猫叫团子');
  const query = '我住在哪个城市';
  // 对照：纯 FTS/词面查不到（零 bigram 重合）
  const ftsOnly = searchOwnerMemory(actor, { query }, { store: mem, messages, now });
  assert.equal(ftsOnly.ok, true);
  assert.equal(ftsOnly.text, '');
  assert.equal(ftsOnly.semantic, undefined, '同步原入口不新增字段');
  // memory_search hybrid：语义分路命中，且只命中相关那条
  const hybrid = await searchOwnerMemoryHybrid(actor, { query }, { store: mem, messages, now, embed: fakeEmbed, filePath: idxPath });
  assert.equal(hybrid.ok, true);
  assert.match(hybrid.text, /已经搬家到西安/);
  assert.doesNotMatch(hybrid.text, /美式咖啡|团子/);
  assert.deepEqual(hybrid.semantic, { used: true, count: 1 });
  assert.ok(!/similarity|cosine|score/i.test(JSON.stringify(hybrid)), '返回对象不暴露原始分数');
  // 索引文件：model/dim/文本 hash/向量；条数=懒同步补嵌的当前 active 事实（3）；原文不落索引
  const state = readIndex(idxPath);
  assert.equal(state.version, 1);
  assert.equal(state.model, 'text-embedding-v3');
  assert.equal(state.dim, 8);
  const entries = state.owners[actor].facts;
  assert.equal(Object.keys(entries).length, 3);
  assert.ok(entries[xi.factId], '目标事实已入索引');
  assert.match(entries[xi.factId].hash, /^[a-f0-9]{64}$/);
  assert.equal(entries[xi.factId].vec.length, 8);
  assert.ok(!fs.readFileSync(idxPath, 'utf8').includes('已经搬家到西安'), '索引不存原文（只存 hash+向量）');
  // 聊天按需召回路径：semanticHits → retrieve.js R6（只按名次并集，不重复、不写 reasons）
  const facts = globalFacts(mem, actor);
  const sem = await semanticRecall({ actor, query, facts, embed: fakeEmbed, now: now + 10, filePath: idxPath });
  assert.equal(sem.ok, true);
  assert.deepEqual(sem.items.map((f) => f.factId), [xi.factId]);
  assert.ok(sem.items.every((f) => !('similarity' in f) && !('score' in f)), '语义召回只返回 fact，不暴露相似度');
  const ret = retrieveMemory({ facts, userText: query, semanticHits: sem.items });
  assert.deepEqual(ret.items.map((i) => i.factId), [xi.factId]);
  assert.equal(ret.items[0].reason, 'R6-语义相关');
  assert.equal(ret.items[0].text, '已经搬家到西安');
  assert.equal(ret.triggered, true);
  assert.deepEqual(ret.byReason, { 'R6-语义相关': 1 });
  assert.deepEqual(ret.reasons, [], '语义命中不写 reasons，避免 reasonText 误拼「因为你提到了…」');
  // 旧行为：不传 semanticHits → 无命中
  assert.equal(retrieveMemory({ facts, userText: query }).items.length, 0);
  // 开关关：R6 忽略 semanticHits
  await withEnv('TOMORROW_SEMANTIC_RECALL', '0', () => {
    assert.equal(retrieveMemory({ facts, userText: query, semanticHits: sem.items }).items.length, 0);
  });
  const st = semanticStats();
  assert.ok(st.hits >= 1);
  assert.equal(st.model, 'text-embedding-v3');
});

test('R6：与 R1–R4 去重、共用 5 条上限；denied/taboo 不返回；保持 semanticHits 名次', () => {
  const facts = Array.from({ length: 7 }, (_, i) => ({ factId: 'f' + i, text: '事实' + i, type: 'fact', certainty: 'stated' }));
  facts.push({ factId: 'denied-one', text: '被否定', certainty: 'denied' });
  facts.push({ factId: 'taboo-one', text: '禁忌', type: 'taboo' });
  const semanticHits = [facts[0], facts[1], facts[2], facts[3], facts[4], facts[5], facts[6], { factId: 'denied-one' }, { factId: 'taboo-one' }];
  const r = retrieveMemory({ facts, userText: '随便问问', semanticHits });
  assert.deepEqual(r.items.map((x) => x.factId), ['f0', 'f1', 'f2', 'f3', 'f4'], '最多 5 条，按语义名次');
  assert.ok(r.items.every((x) => x.reason === 'R6-语义相关'));
  // 与 R1 去重：主题命中在前，R6 不重复
  const mixed = retrieveMemory({
    facts: [{ factId: 'a', text: '主题记忆', theme: '装修' }, { factId: 'b', text: '另一条' }],
    userText: '装修',
    semanticHits: [{ factId: 'b' }, { factId: 'a' }],
  });
  assert.deepEqual(mixed.items.map((x) => x.factId), ['a', 'b']);
  assert.equal(mixed.items[0].reason, 'R1-命中主题/人物');
  assert.equal(mixed.items[1].reason, 'R6-语义相关');
});

// ── 2. 聊天召回：prefetch（async）→ cached（sync）→ retrieve；无 key/未预取回退 FTS ────────────────
test('聊天召回路径：prefetchSemanticRecall 预取 → cachedSemanticRecall 同步读 → retrieve R6；无 key/未预取回退纯 FTS', async () => {
  resetSemanticStats();
  const { mem, idxPath, actor, now } = setup('sem-chat');
  const xi = saveFact(mem, actor, '已经搬家到西安');
  saveFact(mem, actor, '我喜欢喝美式咖啡');
  saveFact(mem, actor, '我每周三晚上去健身');
  const query = '我住在哪个城市';
  // 无 key、无 embed：不联网、不抛，prefetch 计数 notConfigured；cached 空；retrieve 旧行为
  const prevKey = process.env.DASHSCOPE_API_KEY;
  delete process.env.DASHSCOPE_API_KEY;
  try {
    const facts = globalFacts(mem, actor);
    const preNoKey = await prefetchSemanticRecall({ actor, query, store: mem, now, filePath: idxPath });
    assert.equal(preNoKey.ok, false);
    assert.equal(preNoKey.code, 'embed.not_configured');
    assert.deepEqual(cachedSemanticRecall({ actor, query, facts, now, filePath: idxPath }), []);
    assert.equal((await semanticRecall({ actor, query, facts, now, filePath: idxPath })).ok, false);
    assert.equal((await searchOwnerMemoryHybrid(actor, { query }, { store: mem, messages: createMessageStore({ filePath: path.join(path.dirname(idxPath), 'm.json'), mode: 'json' }), now, filePath: idxPath })).text, '');
    assert.ok(semanticStats().notConfigured >= 2);
    assert.equal(fs.existsSync(idxPath), false, '无 key 不写索引文件');
  } finally { if (prevKey !== undefined) process.env.DASHSCOPE_API_KEY = prevKey; }
  // 预取（fake embed）：同步索引 + 缓存问句向量
  const pre = await prefetchSemanticRecall({ actor, query, store: mem, embed: fakeEmbed, now, filePath: idxPath });
  assert.equal(pre.ok, true);
  assert.equal(pre.candidates, 3);
  const facts = globalFacts(mem, actor);
  // cachedSemanticRecall：同步（不 await）读缓存 → 命中；只给「当前生效事实」
  const hits = cachedSemanticRecall({ actor, query, facts, store: mem, now: now + 1, filePath: idxPath });
  assert.deepEqual(hits.map((f) => f.factId), [xi.factId]);
  assert.ok(hits.every((f) => !('similarity' in f) && !('score' in f)));
  const ret = retrieveMemory({ facts, userText: query, semanticHits: hits });
  assert.deepEqual(ret.items.map((i) => i.factId), [xi.factId]);
  assert.equal(ret.items[0].reason, 'R6-语义相关');
  // 别的问句未预取 → 缓存未命中回退 []（即使传了 store 也只是后台补热，本轮不阻塞）
  assert.deepEqual(cachedSemanticRecall({ actor, query: '我平时怎么运动', facts, now: now + 2, filePath: idxPath }), []);
  // 换成另一个已预取问句 → 命中健身事实（证明不是写死）
  const q2 = '我平时怎么运动';
  await prefetchSemanticRecall({ actor, query: q2, store: mem, embed: fakeEmbed, now: now + 3, filePath: idxPath });
  const hits2 = cachedSemanticRecall({ actor, query: q2, facts, now: now + 4, filePath: idxPath });
  assert.equal(hits2.length, 1);
  assert.equal(hits2[0].text, '我每周三晚上去健身');
  assert.equal(semanticStats().cacheMisses >= 1, true);
});

// ── 3. memory_search 混合分路：词面 + 语义 RRF ───────────────────────────────────────────────────
test('memory_search 混合分路：词面与语义 RRF 并集（双路命中排最前），只增 semantic 字段，不暴露分数', async () => {
  resetSemanticStats();
  const { mem, messages, idxPath, actor, now } = setup('sem-rrf');
  const both = saveFact(mem, actor, '我喜欢喝美式咖啡'); // 词面（咖啡）+ 语义
  const semOnly = saveFact(mem, actor, '我早上习惯来一杯美式'); // 仅语义（与问句无 bigram 重合）
  const query = '我爱喝什么咖啡';
  const ftsOnly = searchOwnerMemory(actor, { query }, { store: mem, messages, now });
  assert.match(ftsOnly.text, /我喜欢喝美式咖啡/);
  assert.doesNotMatch(ftsOnly.text, /我早上习惯来一杯美式/, '纯 FTS 找不到仅语义那条');
  const hybrid = await searchOwnerMemoryHybrid(actor, { query }, { store: mem, messages, now, embed: fakeEmbed, filePath: idxPath });
  assert.equal(hybrid.ok, true);
  assert.match(hybrid.text, /我喜欢喝美式咖啡/);
  assert.match(hybrid.text, /我早上习惯来一杯美式/, '语义分路补进无词面重合的换说法');
  assert.ok(hybrid.text.indexOf('我喜欢喝美式咖啡') < hybrid.text.indexOf('我早上习惯来一杯美式'), '双路命中 RRF 排前');
  assert.deepEqual(hybrid.semantic, { used: true, count: 2 });
  assert.deepEqual(Object.keys(hybrid).sort(), ['count', 'ok', 'semantic', 'text']);
  assert.ok(!/similarity|cosine|score/i.test(JSON.stringify(hybrid)));
  // RRF 红线：权重只增不改；rrfFuse 只消费名次（原始分数字段不影响名次结果）
  assert.deepEqual({ ...RRF_WEIGHTS }, { text: 1, relation: 1, vector: 0 });
  assert.ok(HYBRID_RECALL_WEIGHTS.text > 0 && HYBRID_RECALL_WEIGHTS.vector > 0);
  const a = rrfFuse([
    { id: 'text', items: [{ factId: 'y', rawScore: -999 }, { factId: 'x', rawScore: 999 }] },
    { id: 'vector', items: [{ factId: 'x', rawScore: -1 }, { factId: 'y', rawScore: 1 }] },
  ], { weights: HYBRID_RECALL_WEIGHTS });
  const b = rrfFuse([
    { id: 'text', items: [{ factId: 'y', rawScore: 999 }, { factId: 'x', rawScore: -999 }] },
    { id: 'vector', items: [{ factId: 'x', rawScore: 1 }, { factId: 'y', rawScore: -1 }] },
  ], { weights: HYBRID_RECALL_WEIGHTS });
  assert.deepEqual(a.map((i) => i.factId), ['y', 'x'], '同分保持分路声明顺序/首见序，与原始分数无关');
  assert.deepEqual(b.map((i) => i.factId), ['y', 'x']);
});

// ── 4. owner 隔离 ───────────────────────────────────────────────────────────────────────────────
test('owner 隔离：A 的语义召回只读 A 的桶，索引里同时有 B 的向量也不会串（cached 传混合候选也不串）', async () => {
  resetSemanticStats();
  const dir = mkTmp();
  const idxPath = path.join(dir, 'memory-embeddings.json');
  const mem = createMemoryStore({ filePath: path.join(dir, 'memory.json'), fts: true });
  const now = Date.now();
  const A = 'sem-owner-a';
  const B = 'sem-owner-b';
  const aFact = saveFact(mem, A, '已经搬家到西安'); // 同一概念向量
  const bFact = saveFact(mem, B, '已经搬家到成都');
  const query = '我住在哪个城市';
  const factsA = globalFacts(mem, A);
  const factsB = globalFacts(mem, B);
  // 两边都预取/索引进同一个文件
  assert.equal((await prefetchSemanticRecall({ actor: A, query, store: mem, embed: fakeEmbed, now, filePath: idxPath })).ok, true);
  assert.equal((await prefetchSemanticRecall({ actor: B, query, store: mem, embed: fakeEmbed, now: now + 1, filePath: idxPath })).ok, true);
  const state = readIndex(idxPath);
  assert.ok(state.owners[A] && state.owners[B], '同一文件按 owner 分桶');
  assert.ok(!Object.keys(state.owners[A].facts).includes(bFact.factId));
  assert.ok(!Object.keys(state.owners[B].facts).includes(aFact.factId));
  // A 的召回：只返回 A 的事实
  const semA = await semanticRecall({ actor: A, query, facts: factsA, embed: fakeEmbed, now: now + 2, filePath: idxPath });
  assert.deepEqual(semA.items.map((f) => f.factId), [aFact.factId]);
  assert.ok(!JSON.stringify(semA.items).includes('成都'));
  // cachedSemanticRecall：即使把 B 的事实混进候选（模拟调用方传错集合），A 桶里没有 B 的 factId → 不会返回 B
  const leaked = cachedSemanticRecall({ actor: A, query, facts: [...factsA, ...factsB], now: now + 3, filePath: idxPath });
  assert.deepEqual(leaked.map((f) => f.factId), [aFact.factId]);
  // B 的召回：只有 B
  const semB = await semanticRecall({ actor: B, query, facts: factsB, embed: fakeEmbed, now: now + 4, filePath: idxPath });
  assert.deepEqual(semB.items.map((f) => f.factId), [bFact.factId]);
  assert.ok(!JSON.stringify(semB.items).includes('西安'));
  // hybrid memory_search：A 查到的是自己的事实
  const hA = await searchOwnerMemoryHybrid(A, { query }, { store: mem, messages: createMessageStore({ filePath: path.join(dir, 'messages.json'), mode: 'json' }), now: now + 5, embed: fakeEmbed, filePath: idxPath });
  assert.match(hA.text, /已经搬家到西安/);
  assert.doesNotMatch(hA.text, /成都/);
  // 未同步过的陌生 actor 没有自己的候选 → 空（不会去读 A 的桶）
  const semC = await semanticRecall({ actor: 'sem-owner-c', query, facts: [], embed: fakeEmbed, now: now + 6, filePath: idxPath });
  assert.deepEqual(semC.items, []);
});

// ── 5. 删除 / 取代不返回 + 索引清理 ────────────────────────────────────────────────────────────
test('删除/取代的事实不返回：remove 后 hybrid 不再命中且索引条目被清理；supersede（expiresAt 失效）同样不返回', async () => {
  resetSemanticStats();
  const { mem, messages, idxPath, actor, now } = setup('sem-del');
  const xi = saveFact(mem, actor, '已经搬家到西安');
  const coffee = saveFact(mem, actor, '我喜欢喝美式咖啡');
  const query = '我住在哪个城市';
  const first = await searchOwnerMemoryHybrid(actor, { query }, { store: mem, messages, now, embed: fakeEmbed, filePath: idxPath });
  assert.match(first.text, /已经搬家到西安/);
  assert.equal(Object.keys(readIndex(idxPath).owners[actor].facts).length, 2);
  // 硬删：记忆页删掉这条
  const rm = mem.remove(actor, xi.factId, xi.version);
  assert.equal(rm.ok, true);
  const afterRemove = await searchOwnerMemoryHybrid(actor, { query }, { store: mem, messages, now: now + 10, embed: fakeEmbed, filePath: idxPath });
  assert.equal(afterRemove.ok, true);
  assert.doesNotMatch(afterRemove.text, /已经搬家到西安/);
  assert.equal(afterRemove.semantic.used, false);
  // 索引里被删事实的向量也被清掉（sync 按当前候选集 prune）
  assert.deepEqual(Object.keys(readIndex(idxPath).owners[actor].facts), [coffee.factId]);
  // 取代：新说法让旧事实失效（expiresAt=过去，历史保留但不 active）
  const oldCity = saveFact(mem, actor, '已经搬家到西安'); // 同概念的新 fact（不冲突）
  const sup = mem.supersedeByStatement(actor, [{ factId: oldCity.factId, reason: '又搬了' }], { text: '我又搬走了', at: now - 1000 });
  assert.deepEqual(sup.superseded, [oldCity.factId]);
  const factsNow = globalFacts(mem, actor);
  assert.ok(!factsNow.some((f) => f.factId === oldCity.factId), '失效事实不在当前生效集合');
  const semAfterSup = await semanticRecall({ actor, query, facts: factsNow, embed: fakeEmbed, now: now + 20, filePath: idxPath });
  assert.ok(!semAfterSup.items.some((f) => f.factId === oldCity.factId));
  assert.ok(!JSON.stringify(semAfterSup.items).includes('已经搬家到西安'));
  // 即便调用方误把已失效事实（带 expiresAt/supersededBy 的盘上对象）塞进候选，semanticRecall 的 active 过滤也会挡掉
  const staleOld = mem.profileSnapshot(actor).state.facts.find((f) => f.factId === oldCity.factId);
  assert.ok(staleOld && staleOld.expiresAt != null && staleOld.supersededBy, '被取代事实保留历史但已失效');
  const semForced = await semanticRecall({ actor, query, facts: [...factsNow, staleOld], embed: fakeEmbed, now: now + 21, filePath: idxPath });
  assert.ok(!semForced.items.some((f) => f.factId === oldCity.factId));
  // 另一人的同文事实不受影响
  const other = saveFact(mem, 'sem-del-other', '已经搬家到西安');
  assert.ok(mem.save('sem-del-other', { factId: other.factId, version: other.version, text: other.text, scope: 'global', certainty: 'stated' }).ok);
  const otherHits = await semanticRecall({ actor: 'sem-del-other', query, facts: globalFacts(mem, 'sem-del-other'), embed: fakeEmbed, now: now + 22, filePath: idxPath });
  assert.deepEqual(otherHits.items.map((f) => f.factId), [other.factId]);
});

// ── 6. embed 抛错 / 超时 → fail-open 回退纯 FTS，不抛 ──────────────────────────────────────────
test('embed 抛错 → fail-open：hybrid 仍返回 FTS 命中、不抛；prefetch/cached/sync 均不抛并计数', async () => {
  resetSemanticStats();
  const { mem, messages, idxPath, actor, now } = setup('sem-throw');
  saveFact(mem, actor, '我出差都坐东航');
  saveFact(mem, actor, '已经搬家到西安');
  const exploding = async () => { throw new Error('embed boom'); };
  const query = '出差 东航';
  const fts = searchOwnerMemory(actor, { query }, { store: mem, messages, now });
  assert.match(fts.text, /我出差都坐东航/);
  const hybrid = await searchOwnerMemoryHybrid(actor, { query }, { store: mem, messages, now, embed: exploding, filePath: idxPath });
  assert.equal(hybrid.ok, true);
  assert.match(hybrid.text, /我出差都坐东航/, '回退纯 FTS 原行为');
  assert.deepEqual(hybrid.semantic, { used: false, count: 0, code: 'embed.upstream_error' });
  assert.equal(fs.existsSync(idxPath), false, '失败不落索引文件');
  // 直接调用均 resolve、不 reject
  const sync = await syncSemanticIndex({ actor, facts: globalFacts(mem, actor), embed: exploding, now, filePath: idxPath });
  assert.equal(sync.ok, false);
  assert.equal(sync.code, 'embed.upstream_error');
  const pre = await prefetchSemanticRecall({ actor, query, store: mem, embed: exploding, now, filePath: idxPath });
  assert.equal(pre.ok, false);
  assert.equal(pre.code, 'embed.upstream_error');
  const sem = await semanticRecall({ actor, query, facts: globalFacts(mem, actor), embed: exploding, now, filePath: idxPath });
  assert.equal(sem.ok, false);
  assert.deepEqual(sem.items, []);
  const facts = globalFacts(mem, actor);
  assert.deepEqual(cachedSemanticRecall({ actor, query, facts, now, filePath: idxPath }), []);
  // 语义-only 问句在失败时得不到语义命中（回退后就是原 FTS 行为，不编造）
  const hybrid2 = await searchOwnerMemoryHybrid(actor, { query: '我住在哪个城市' }, { store: mem, messages, now, embed: exploding, filePath: idxPath });
  assert.equal(hybrid2.ok, true);
  assert.equal(hybrid2.text, '');
  const st = semanticStats();
  assert.ok(st.failures >= 5, '失败计数：' + st.failures);
  assert.ok(String(st.lastError).includes('boom'));
});

test('embed 超时 → fail-open：在 timeoutMs 内返回 FTS 结果（不挂起），timeouts 计数；同步成功但问句超时也回退', async () => {
  resetSemanticStats();
  const { mem, messages, idxPath, actor, now } = setup('sem-timeout');
  saveFact(mem, actor, '我出差都坐东航');
  saveFact(mem, actor, '已经搬家到西安');
  const lexicalQuery = '出差 东航';
  // ① 同步批次就挂起
  const hangFirst = async () => new Promise(() => {});
  const t0 = Date.now();
  const r1 = await searchOwnerMemoryHybrid(actor, { query: lexicalQuery }, { store: mem, messages, now, embed: hangFirst, timeoutMs: 40, filePath: idxPath });
  const elapsed1 = Date.now() - t0;
  assert.equal(r1.ok, true);
  assert.match(r1.text, /我出差都坐东航/);
  assert.equal(r1.semantic.used, false);
  assert.equal(r1.semantic.code, 'embed.timeout');
  assert.ok(elapsed1 < 1500, '超时后及时回退（实际 ' + elapsed1 + 'ms）');
  assert.ok(semanticStats().timeouts >= 1);
  // ② 索引同步成功，但问句 embedding 超时（第 2 次调用挂起）
  let calls = 0;
  const hangQuery = async ({ texts }) => {
    calls++;
    if (calls >= 2) return new Promise(() => {});
    return { ok: true, data: { embeddings: texts.map(conceptVec) } };
  };
  const t1 = Date.now();
  const r2 = await searchOwnerMemoryHybrid(actor, { query: lexicalQuery }, { store: mem, messages, now: now + 10, embed: hangQuery, timeoutMs: 40, filePath: idxPath });
  const elapsed2 = Date.now() - t1;
  assert.equal(r2.ok, true);
  assert.match(r2.text, /我出差都坐东航/);
  assert.equal(r2.semantic.used, false);
  assert.equal(r2.semantic.code, 'embed.timeout');
  assert.ok(elapsed2 < 1500, '问句超时也及时回退（实际 ' + elapsed2 + 'ms）');
  assert.ok(semanticStats().timeouts >= 2);
  // 索引已成功写入（facts 2 条），只是问句向量没拿到 → 纯 FTS
  assert.equal(Object.keys(readIndex(idxPath).owners[actor].facts).length, 2);
});

// ── 7. 增量更新：文本改了才重嵌入，旧 hash 的向量不参与打分 ───────────────────────────────────
test('增量更新：文本改后只重嵌入改动那条；旧向量因 hash 不符不参与打分，重新同步后命中新文本', async () => {
  resetSemanticStats();
  const { mem, idxPath, actor, now } = setup('sem-inc');
  const xi = saveFact(mem, actor, '已经搬家到西安');
  const coffee = saveFact(mem, actor, '我喜欢喝美式咖啡');
  const query = '我住在哪个城市';
  const calls = [];
  const embed = trackingEmbed(calls);
  // 预取：2 条事实一批 + 问句一条 → 调用 2 次
  const pre = await prefetchSemanticRecall({ actor, query, store: mem, embed, now, filePath: idxPath });
  assert.equal(pre.ok, true);
  assert.deepEqual(calls[0].slice().sort(), ['已经搬家到西安', '我喜欢喝美式咖啡'].sort());
  assert.deepEqual(calls[1], [query]);
  assert.equal(calls.length, 2);
  const hashOld = readIndex(idxPath).owners[actor].facts[xi.factId].hash;
  // 预取后 cached 命中
  let facts = globalFacts(mem, actor);
  assert.deepEqual(cachedSemanticRecall({ actor, query, facts, now: now + 1, filePath: idxPath }).map((f) => f.factId), [xi.factId]);
  // 改文本（版本 +1）：索引还是旧 hash
  const up = mem.save(actor, { factId: xi.factId, version: xi.version, text: '现在定居在西安了', scope: 'global', certainty: 'stated' });
  assert.equal(up.ok, true);
  facts = globalFacts(mem, actor);
  // 未重新同步前：旧向量 hash 对不上 → cached 不打分旧向量（不拿旧文本向量冒充新文本）
  assert.deepEqual(cachedSemanticRecall({ actor, query, facts, now: now + 2, filePath: idxPath }), []);
  // 重新同步：只重嵌改动的 1 条 + 问句；没改的咖啡不重复嵌入
  calls.length = 0;
  const sem = await semanticRecall({ actor, query, facts, embed, now: now + 3, filePath: idxPath });
  assert.equal(sem.ok, true);
  assert.deepEqual(sem.items.map((f) => f.factId), [xi.factId]);
  assert.equal(sem.items[0].text, '现在定居在西安了');
  const flat = calls.flat();
  assert.ok(flat.includes('现在定居在西安了'), '改动事实已重嵌入');
  assert.ok(flat.includes(query));
  assert.ok(!flat.includes('我喜欢喝美式咖啡'), '未改文本的事实不重复调 embedding');
  const state = readIndex(idxPath);
  assert.notEqual(state.owners[actor].facts[xi.factId].hash, hashOld, '文本 hash 已更新');
  assert.equal(state.owners[actor].facts[coffee.factId].hash.length, 64);
  // 再同步一次（无变化）：不调 embedding
  const before = calls.length;
  const again = await syncSemanticIndex({ actor, facts, embed, now: now + 4, filePath: idxPath });
  assert.equal(again.ok, true);
  assert.equal(again.skipped, true);
  assert.equal(calls.length, before, '无缺失/变化时零 embedding 调用');
});

// ── 8. 上限 / 裁剪 ─────────────────────────────────────────────────────────────────────────────
test('上限/裁剪：每 owner 按最近更新保留 ≤ maxEntries；owner 数上限；全库条数上限按 usedAt 淘汰最旧', async () => {
  resetSemanticStats();
  // ① 每 owner 上限 = 3：5 条候选里只嵌/只留最近更新的 3 条
  const dir = mkTmp();
  const idxPath = path.join(dir, 'memory-embeddings.json');
  const embedCalls = [];
  const embed = trackingEmbed(embedCalls);
  const base = Date.parse('2026-12-01T00:00:00Z');
  const actor = 'sem-cap';
  const made = Array.from({ length: 5 }, (_, i) => ({
    factId: 'cap-' + i, actor, text: '已经搬家到西安' + i, scope: 'global', type: 'fact', certainty: 'stated',
    createdAt: new Date(base + i * 1000).toISOString(),
  }));
  const r1 = await syncSemanticIndex({ actor, facts: made, embed, now: base + 100_000, filePath: idxPath, maxEntriesPerOwner: 3, batchSize: 2 });
  assert.equal(r1.ok, true);
  assert.equal(r1.total, 3);
  const keys = Object.keys(readIndex(idxPath).owners[actor].facts).sort();
  assert.deepEqual(keys, ['cap-2', 'cap-3', 'cap-4'], '超限时保留最近更新的 3 条（旧的两条不嵌、不占索引）');
  assert.equal(embedCalls.flat().length, 3, '只为保留的 3 条调 embedding；batchSize=2 分 2 批');
  // ② owner 数上限 = 2：第三个 owner 写入后淘汰最久没更新的那个
  const mkFacts = (who, n) => Array.from({ length: n }, (_, i) => ({ factId: who + '-' + i, actor: who, text: '已经搬家到西安', scope: 'global', type: 'fact', certainty: 'stated', createdAt: new Date(base + i).toISOString() }));
  await syncSemanticIndex({ actor: 'cap-owner-2', facts: mkFacts('cap-owner-2', 1), embed: fakeEmbed, now: base + 200_000, filePath: idxPath, maxOwners: 2 });
  await syncSemanticIndex({ actor: 'cap-owner-3', facts: mkFacts('cap-owner-3', 1), embed: fakeEmbed, now: base + 300_000, filePath: idxPath, maxOwners: 2 });
  let st = readIndex(idxPath);
  const owners = Object.keys(st.owners).sort();
  assert.deepEqual(owners, ['cap-owner-2', 'cap-owner-3'], '只保留最近更新的 2 个 owner');
  assert.ok(!st.owners[actor], '最旧的 owner 整体被淘汰（含向量）');
  assert.ok(semanticStats().trimmed >= 3);
  // ③ 全库条数上限 = 4：X 3 条（旧） + Y 3 条（新） → 淘汰 X 最旧的 2 条，总数 4
  const dir2 = mkTmp();
  const idx2 = path.join(dir2, 'memory-embeddings.json');
  const t1 = base + 1_000_000;
  const xFacts = Array.from({ length: 3 }, (_, i) => ({ factId: 'x-' + i, actor: 'cap-x', text: '已经搬家到西安', scope: 'global', type: 'fact', certainty: 'stated', createdAt: new Date(t1).toISOString() }));
  const yFacts = Array.from({ length: 3 }, (_, i) => ({ factId: 'y-' + i, actor: 'cap-y', text: '已经搬家到西安', scope: 'global', type: 'fact', certainty: 'stated', createdAt: new Date(t1 + 1000).toISOString() }));
  await syncSemanticIndex({ actor: 'cap-x', facts: xFacts, embed: fakeEmbed, now: t1, filePath: idx2, maxEntriesPerOwner: 3, maxTotalEntries: 4 });
  await syncSemanticIndex({ actor: 'cap-y', facts: yFacts, embed: fakeEmbed, now: t1 + 5000, filePath: idx2, maxEntriesPerOwner: 3, maxTotalEntries: 4 });
  st = readIndex(idx2);
  const total = Object.values(st.owners).reduce((n, o) => n + Object.keys(o.facts).length, 0);
  assert.equal(total, 4, '全库总条数不超过上限 4');
  assert.equal(Object.keys(st.owners['cap-y'].facts).length, 3, '新写入的 owner 保留完整 3 条');
  assert.equal(Object.keys(st.owners['cap-x'].facts).length, 1, '旧的 owner 只剩 1 条（最旧的 2 条被裁）');
  // ④ 超限后的持久化状态是合法 JSON 且无临时文件残留
  assert.equal(fs.readdirSync(dir2).filter((n) => n.includes('.tmp-')).length, 0);
});

// ── 9. 文件损坏 fail-open + 恢复；注销清除 ───────────────────────────────────────────────────────
test('索引文件损坏 → 读路径返回空不抛（fail-open）；下一次同步重写恢复', async () => {
  resetSemanticStats();
  const { mem, idxPath, actor, now } = setup('sem-corrupt');
  const xi = saveFact(mem, actor, '已经搬家到西安');
  fs.writeFileSync(idxPath, '{broken json', 'utf8');
  resetSemanticCaches();
  resetSemanticStats();
  const facts = globalFacts(mem, actor);
  assert.deepEqual(cachedSemanticRecall({ actor, query: '我住在哪个城市', facts, now, filePath: idxPath }), []);
  const sem = await semanticRecall({ actor, query: '我住在哪个城市', facts, embed: fakeEmbed, now: now + 1, filePath: idxPath });
  assert.equal(sem.ok, true);
  assert.ok(semanticStats().readFailures >= 1, '损坏文件读失败计数');
  assert.deepEqual(sem.items.map((f) => f.factId), [xi.factId], '重新同步后恢复');
  assert.equal(readIndex(idxPath).owners[actor].facts[xi.factId].hash.length, 64);
});

test('注销清除：ownerPurge 按 owner 剥离 memory-embeddings.json（别人的保留）；清除后 A 的旧缓存不再命中', async () => {
  resetSemanticStats();
  const dir = mkTmp();
  const idxPath = path.join(dir, 'memory-embeddings.json');
  const memPath = path.join(dir, 'memory.json');
  const msgsPath = path.join(dir, 'messages.json');
  const mem = createMemoryStore({ filePath: memPath, fts: true });
  const now = Date.now();
  const A = 'sem-purge-a';
  const B = 'sem-purge-b';
  const aFact = saveFact(mem, A, '已经搬家到西安');
  const bFact = saveFact(mem, B, '已经搬家到成都');
  const query = '我住在哪个城市';
  await prefetchSemanticRecall({ actor: A, query, store: mem, embed: fakeEmbed, now, filePath: idxPath });
  await prefetchSemanticRecall({ actor: B, query, store: mem, embed: fakeEmbed, now: now + 1, filePath: idxPath });
  const factsA = globalFacts(mem, A);
  assert.deepEqual(cachedSemanticRecall({ actor: A, query, facts: factsA, now: now + 2, filePath: idxPath }).map((f) => f.factId), [aFact.factId]);
  const { purgeAdditionalDomains } = await import('./application/ownerPurge.js');
  const results = purgeAdditionalDomains(A, { STORE_DATA_DIR: dir, TOMORROW_MEMORY_PATH: memPath, TOMORROW_MESSAGES_PATH: msgsPath, TOMORROW_SQLITE_PATH: path.join(dir, 'tomorrow.sqlite') });
  const domain = results.find((r) => r.name === 'memory-embeddings');
  assert.ok(domain, 'purge 结果含 memory-embeddings 域');
  assert.equal(domain.failed, undefined, 'purge 不失败：' + JSON.stringify(domain));
  const state = readIndex(idxPath);
  assert.equal(state.owners[A], undefined, 'A 的向量桶被剥掉');
  assert.ok(state.owners[B], 'B 的桶保留');
  assert.equal(Object.keys(state.owners[B].facts).length, 1);
  assert.ok(!fs.readFileSync(idxPath, 'utf8').includes(aFact.factId), 'A 的 factId 不残留');
  // 进程里 A 的问句向量缓存还在，但索引里 A 桶已无 → cached 不命中（mtime/ino 变化触发重读）
  assert.deepEqual(cachedSemanticRecall({ actor: A, query, facts: factsA, now: now + 3, filePath: idxPath }), []);
  // B 仍正常
  const factsB = globalFacts(mem, B);
  assert.deepEqual(cachedSemanticRecall({ actor: B, query, facts: factsB, now: now + 4, filePath: idxPath }).map((f) => f.factId), [bFact.factId]);
});

// ── 9b. 聊天入口接线（chat/context.js + application/chat.js 预取）与后台执行器 memory_search ──────────
test('聊天入口接线：prefetch 后 prepareOwnerReply 把语义命中的高敏事实带进【本轮查到的记忆】（不常驻/无词面）；未预取不出现', async () => {
  resetSemanticStats();
  const dir = mkTmp();
  const memPath = path.join(dir, 'memory.json');
  const msgPath = path.join(dir, 'messages.json');
  const idxPath = path.join(dir, 'memory-embeddings.json');
  await withEnv('STORE_DATA_DIR', dir, () => withEnv('TOMORROW_MEMORY_PATH', memPath, () => withEnv('TOMORROW_MESSAGES_PATH', msgPath, () => withEnv('TOMORROW_SEMANTIC_EMBEDDINGS_PATH', idxPath, async () => {
    const mem = createMemoryStore({ filePath: memPath, fts: true });
    const actor = 'sem-chat-e2e';
    const query = '我住在哪个城市';
    // 高敏（健康，含「医生」→ 规则判敏感）→ 不常驻、不进索引；问句与它零词面重合，纯 FTS 找不到
    assert.equal(mem.save(actor, { text: '我已经搬家到西安，医生让我吃舍曲林', scope: 'global', certainty: 'stated', source: 'x' }).ok, true);
    const replyOf = (text) => {
      const r = prepareOwnerReply({ actor, text, history: [{ role: 'user', content: text }], taskTurns: [], noTools: true, conversationId: 'c1' });
      assert.notEqual(r.ok, false, 'prepareOwnerReply 应可用：' + JSON.stringify(r).slice(0, 200));
      return String((r.context || r).messages?.[0]?.content || '');
    };
    const before = replyOf(query);
    assert.doesNotMatch(before, /搬家到西安/, '未预取/无 key：纯 FTS 原行为，不出现');
    assert.doesNotMatch(before, /舍曲林/, '高敏不常驻');
    // 模拟 application/chat.js 本轮 await prefetchSemanticRecall（fake embed）
    const pre = await prefetchSemanticRecall({ actor, query, embed: fakeEmbed });
    assert.equal(pre.ok, true);
    assert.equal(pre.candidates, 1, '预取同步了本人当前生效的全局事实（高敏也进语义索引，仅按需带出）');
    const after = replyOf(query);
    const retrieved = (after.split('【本轮查到的记忆】')[1] || '').split('当前时间：')[0];
    assert.match(retrieved, /我已经搬家到西安，医生让我吃舍曲林/, 'R6 语义命中进【本轮查到的记忆】');
    assert.doesNotMatch(after, /因为你提到了/, '语义命中不编造「因为你提到了…」理由');
    assert.equal(Object.keys(readIndex(idxPath).owners[actor].facts).length, 1);
    // 同一轮再问一个无关问题（未预取）→ 不出现；语义缓存按 query 隔离
    const unrelated = replyOf('今天天气怎么样');
    assert.doesNotMatch(unrelated, /搬家到西安/);
  }))));
});

test('后台执行器 memory_search 走 hybrid（async）：无 key 时逐字回退 FTS 结果、不抛', async () => {
  resetSemanticStats();
  const dir = mkTmp();
  const memPath = path.join(dir, 'memory.json');
  const msgPath = path.join(dir, 'messages.json');
  await withEnv('STORE_DATA_DIR', dir, () => withEnv('TOMORROW_MEMORY_PATH', memPath, () => withEnv('TOMORROW_MESSAGES_PATH', msgPath, async () => {
    const mem = createMemoryStore({ filePath: memPath, fts: true });
    mem.save('sem-agent', { text: '我出差都坐东航', scope: 'global', certainty: 'stated', source: 'x' });
    const { defaultExecutorTools } = await import('./agentTasks/tools.js');
    const tools = defaultExecutorTools({ actor: 'sem-agent' });
    const p = tools.memory_search({ query: '出差 东航' });
    assert.equal(typeof p.then, 'function', 'memory_search 返回 Promise（执行器 await 它）');
    const r = await p;
    assert.equal(r.ok, true);
    assert.match(r.text, /我出差都坐东航/);
    assert.equal(r.semantic.used, false);
    assert.ok(['embed.not_configured', 'disabled'].includes(r.semantic.code));
  })));
});

// ── 10. 开关与可观测 ───────────────────────────────────────────────────────────────────────────
test('开关 TOMORROW_SEMANTIC_RECALL=0：语义分路全关（只走 FTS），semanticStats 可观测', async () => {
  resetSemanticStats();
  const { mem, messages, idxPath, actor, now } = setup('sem-switch');
  saveFact(mem, actor, '已经搬家到西安');
  saveFact(mem, actor, '我出差都坐东航');
  const query = '我住在哪个城市';
  await withEnv('TOMORROW_SEMANTIC_RECALL', '0', async () => {
    const facts = globalFacts(mem, actor);
    assert.deepEqual(await prefetchSemanticRecall({ actor, query, store: mem, embed: fakeEmbed, now, filePath: idxPath }), { ok: false, code: 'disabled' });
    assert.equal((await semanticRecall({ actor, query, facts, embed: fakeEmbed, now, filePath: idxPath })).code, 'disabled');
    assert.equal((await syncSemanticIndex({ actor, facts, embed: fakeEmbed, now, filePath: idxPath })).code, 'disabled');
    assert.deepEqual(cachedSemanticRecall({ actor, query, facts, now, filePath: idxPath }), []);
    const h = await searchOwnerMemoryHybrid(actor, { query: '出差 东航' }, { store: mem, messages, now, embed: fakeEmbed, filePath: idxPath });
    assert.match(h.text, /我出差都坐东航/);
    assert.deepEqual(h.semantic, { used: false, count: 0, code: 'disabled' });
    assert.equal(fs.existsSync(idxPath), false, '关开关不写索引');
  });
  const stats = semanticStats();
  for (const key of ['syncs', 'queries', 'hits', 'misses', 'failures', 'timeouts', 'notConfigured', 'cooldownSkips', 'lastLatencyMs', 'lastTopSimilarity', 'indexedFacts', 'path']) {
    assert.ok(key in stats, 'semanticStats 含 ' + key);
  }
  assert.equal(stats.enabled, true);
  assert.equal(typeof stats.configured, 'boolean');
  assert.ok(typeof stats.path === 'string' && stats.path.endsWith('memory-embeddings.json'));
  // 开关恢复：同一条语义-only 查询命中
  const pre = await prefetchSemanticRecall({ actor, query, store: mem, embed: fakeEmbed, now: now + 5, filePath: idxPath });
  assert.equal(pre.ok, true);
  assert.deepEqual(cachedSemanticRecall({ actor, query, facts: globalFacts(mem, actor), now: now + 6, filePath: idxPath }).map((f) => f.text), ['已经搬家到西安']);
});
