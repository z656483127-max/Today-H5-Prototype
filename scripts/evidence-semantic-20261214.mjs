// W1 语义检索 · 证据脚本（2026-12-14）
// 只碰合成数据 + os.tmpdir() 独立目录；不读/写生产数据、不部署、不打印密钥。
//   ① fake：注入确定性 fake embedding（8 维，不联网）跑通「无词面重叠同义查询 → 命中」全链路（memory_search hybrid / 聊天预取→cached→retrieve R6）。
//   ② real：用 .env.local 的 DASHSCOPE_API_KEY 走默认 capabilities/embed 客户端，在合成事实副本上尝试真机；不可用（如 403/超时）→ 记录错误并证明 fail-open 回退 FTS。
// 用法：node scripts/evidence-semantic-20261214.mjs [--out=docs/evidence/semantic-20261214/evidence.json]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith('--' + k + '=')); return a ? a.split('=').slice(1).join('=') : d; };
const outPath = path.resolve(ROOT, arg('out', 'docs/evidence/semantic-20261214/evidence.json'));

// 密钥只在本次进程内读取（复用既有 DASHSCOPE_API_KEY 口径；不新造读取方式、不打印、不写盘）。
try {
  const line = /^DASHSCOPE_API_KEY=(.+)$/m.exec(fs.readFileSync(path.join(ROOT, '.env.local'), 'utf8'));
  if (line && !process.env.DASHSCOPE_API_KEY) process.env.DASHSCOPE_API_KEY = line[1].trim();
} catch { /* 没有 .env.local → real 段记 skipped */ }

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'semantic-evidence-'));
const dataDir = path.join(tmpRoot, 'data');
fs.mkdirSync(dataDir, { recursive: true });
process.env.STORE_DATA_DIR = dataDir;
process.env.TOMORROW_MEMORY_PATH = path.join(dataDir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dataDir, 'messages.json');
process.env.TOMORROW_SEMANTIC_EMBEDDINGS_PATH = path.join(dataDir, 'memory-embeddings.json');

const { createMemoryStore } = await import('../server/tomorrow/memory.js');
const { createMessageStore } = await import('../server/tomorrow/messageStore.js');
const {
  prefetchSemanticRecall, cachedSemanticRecall, syncSemanticIndex, semanticStats, resetSemanticStats, resetSemanticCaches,
} = await import('../server/tomorrow/memory/semanticIndex.js');
const { searchOwnerMemory, searchOwnerMemoryHybrid } = await import('../server/tomorrow/memory/searchTool.js');
const { retrieveMemory } = await import('../server/tomorrow/memory/retrieve.js');
const { embedCapability } = await import('../server/tomorrow/capabilities/embed/index.js');

// 确定性 fake embedding（概念向量；与测试同口径）——同义句向量近、无关句向量远，但不共享任何 bigram。
const CONCEPTS = [
  { re: /住在|哪个城市|搬家|西安|定居|城市|住哪/, vec: [0.96, 0.16, 0.06, 0.02, 0, 0, 0, 0] },
  { re: /咖啡|美式|喝什么|爱喝|手冲/, vec: [0.08, 0.95, 0.14, 0.03, 0, 0, 0, 0] },
  { re: /东航|出差|坐飞机|航班/, vec: [0.04, 0.05, 0.08, 0.10, 0.96, 0, 0, 0] },
];
function conceptVec(text) {
  const s = String(text || '');
  const v = new Array(8).fill(0);
  let hit = false;
  for (const c of CONCEPTS) if (c.re.test(s)) { hit = true; for (let i = 0; i < 8; i++) v[i] += c.vec[i]; }
  if (!hit) { v[5] = 0.5; v[6] = 0.5; v[7] = 0.5; }
  return v;
}
const fakeEmbed = async ({ texts }) => ({ ok: true, data: { embeddings: texts.map(conceptVec) } });

const TEXTS = ['已经搬家到西安', '我喜欢喝美式咖啡', '我出差都坐东航'];
const QUERY = '我住在哪个城市';

async function runFake() {
  resetSemanticStats();
  resetSemanticCaches();
  const actor = 'evidence-fake-owner';
  const mem = createMemoryStore();
  const messages = createMessageStore();
  const saved = TEXTS.map((text) => mem.save(actor, { text, scope: 'global', certainty: 'stated', source: 'synthetic-evidence' }).fact);
  const ftsOnly = searchOwnerMemory(actor, { query: QUERY }, { store: mem, messages });
  const t0 = Date.now();
  const hybrid = await searchOwnerMemoryHybrid(actor, { query: QUERY }, { store: mem, messages, embed: fakeEmbed });
  const hybridMs = Date.now() - t0;
  const idx = JSON.parse(fs.readFileSync(process.env.TOMORROW_SEMANTIC_EMBEDDINGS_PATH, 'utf8'));
  const indexBytes = fs.statSync(process.env.TOMORROW_SEMANTIC_EMBEDDINGS_PATH).size;
  const facts = mem.list({ actor, scope: 'global' }).items;
  // 聊天路径：prefetch（application/chat.js 的 await 点）→ cachedSemanticRecall（context.js 同步读）→ retrieveMemory R6
  resetSemanticStats();
  resetSemanticCaches();
  const t1 = Date.now();
  const pre = await prefetchSemanticRecall({ actor, query: QUERY, store: mem, embed: fakeEmbed });
  const cached = cachedSemanticRecall({ actor, query: QUERY, facts, store: mem });
  const r6 = retrieveMemory({ facts, userText: QUERY, semanticHits: cached });
  const chatMs = Date.now() - t1;
  const st = semanticStats();
  return {
    mode: 'injected fake embedding (8-dim, no network)',
    dataset: { owner: actor, facts: TEXTS, query: QUERY },
    ftsOnly: { text: ftsOnly.text, matched: ftsOnly.text.includes('已经搬家到西安') },
    memorySearchHybrid: {
      ok: hybrid.ok, ms: hybridMs, semantic: hybrid.semantic,
      matchedText: /已经搬家到西安/.test(hybrid.text), text: hybrid.text,
    },
    index: {
      bytes: indexBytes, model: idx.model, dim: idx.dim, owners: Object.keys(idx.owners), entries: Object.keys(idx.owners[actor].facts).length,
      storesRawText: fs.readFileSync(process.env.TOMORROW_SEMANTIC_EMBEDDINGS_PATH, 'utf8').includes('已经搬家到西安'),
      entryKeys: Object.keys(idx.owners[actor].facts[saved[0].factId] || {}),
    },
    chatRecallPath: {
      prefetch: pre, cachedHitIds: cached.map((f) => f.factId), r6: { triggered: r6.triggered, reasons: r6.reasons, byReason: r6.byReason, items: r6.items.map((i) => ({ factId: i.factId, text: i.text, reason: i.reason })) },
      ms: chatMs,
    },
    stats: {
      queries: st.queries, hits: st.hits, misses: st.misses, cacheMisses: st.cacheMisses, prefetches: st.prefetches, failures: st.failures,
      timeouts: st.timeouts, notConfigured: st.notConfigured, lastLatencyMs: st.lastLatencyMs, lastTopSimilarity: st.lastTopSimilarity,
    },
  };
}

async function runReal() {
  resetSemanticStats();
  resetSemanticCaches();
  // 真机段用独立索引文件，避免 fake 的 8 维向量被当成真实索引（模型名同、维度不同会被重置；直接用独立文件更干净）
  process.env.TOMORROW_SEMANTIC_EMBEDDINGS_PATH = path.join(dataDir, 'memory-embeddings-real.json');
  const actor = 'evidence-real-owner';
  const mem = createMemoryStore();
  const messages = createMessageStore();
  for (const text of TEXTS) mem.save(actor, { text, scope: 'global', certainty: 'stated', source: 'synthetic-evidence' });
  const keyConfigured = !!process.env.DASHSCOPE_API_KEY;
  if (!keyConfigured) return { mode: 'DashScope text-embedding-v3 default client (synthetic data only)', keyConfigured: false, skipped: true, note: '未配置 DASHSCOPE_API_KEY，未联网' };
  const t0 = Date.now();
  const pre = await prefetchSemanticRecall({ actor, query: QUERY, store: mem });
  const elapsedMs = Date.now() - t0;
  const st = semanticStats();
  // 直接一次 capability 调用，留下上游原始错误（status/detail），便于判断是 key 限制还是额度/网络
  let rawProbe = null;
  try {
    const raw = await embedCapability.run({ texts: [QUERY] });
    rawProbe = raw.ok
      ? { ok: true, dim: raw.data.dim, model: raw.data.model }
      : { ok: false, code: raw.code, message: raw.message, detail: String(raw.detail || '').slice(0, 200) };
  } catch (e) { rawProbe = { ok: false, error: String((e && e.message) || e).slice(0, 200) }; }
  const fts = searchOwnerMemory(actor, { query: '出差 东航' }, { store: mem, messages });
  const hybrid = await searchOwnerMemoryHybrid(actor, { query: '出差 东航' }, { store: mem, messages });
  return {
    mode: 'DashScope text-embedding-v3 default client (synthetic data only, temp STORE_DATA_DIR)',
    keyConfigured: true,
    prefetch: { ok: pre.ok, code: pre.code || null, elapsedMs },
    rawProbe,
    stats: { failures: st.failures, timeouts: st.timeouts, notConfigured: st.notConfigured, syncs: st.syncs, embeddings: st.embeddings, lastError: st.lastError, cooldownUntil: st.cooldownUntil ? 'set' : null },
    failOpenFts: {
      ftsOk: fts.ok, ftsMatchesFact: /我出差都坐东航/.test(fts.text),
      hybridOk: hybrid.ok, hybridMatchesFact: /我出差都坐东航/.test(hybrid.text), hybridSemantic: hybrid.semantic || null,
      noThrow: true,
    },
    indexWritten: fs.existsSync(process.env.TOMORROW_SEMANTIC_EMBEDDINGS_PATH),
  };
}

let fake = null;
let real = null;
try { fake = await runFake(); } catch (e) { fake = { error: String((e && e.message) || e) }; }
try { real = await runReal(); } catch (e) { real = { error: String((e && e.message) || e) }; }
const evidence = {
  generatedAt: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  note: '全部为合成数据 + 临时目录；不写生产数据；密钥不落盘、不打印。',
  fake,
  real,
};
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(evidence, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({
  out: outPath,
  fake: fake && {
    ftsOnlyMatched: fake.ftsOnly && fake.ftsOnly.matched,
    hybridMatched: fake.memorySearchHybrid && fake.memorySearchHybrid.matchedText,
    hybridSemantic: fake.memorySearchHybrid && fake.memorySearchHybrid.semantic,
    indexEntries: fake.index && fake.index.entries, storesRawText: fake.index && fake.index.storesRawText,
    chatR6: fake.chatRecallPath && fake.chatRecallPath.r6 && fake.chatRecallPath.r6.items,
    stats: fake.stats,
  },
  real: real && {
    keyConfigured: real.keyConfigured, prefetch: real.prefetch, lastError: real.stats && real.stats.lastError,
    failOpen: real.failOpenFts, indexWritten: real.indexWritten,
  },
}, null, 2));
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响证据文件 */ }
