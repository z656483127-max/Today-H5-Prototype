// P1 消费面 A2：溯源链消费——卡片 evidence.sources 来源锚（factId/conversationId permalink）
// 与画像 citations 权威（readMemoryProfileCitations）同一来源判定，接上孤儿导出。
// 验收三组：
//   ①来源锚测试：factId 关联正确（锚 ↔ citations.byFact 条目、状态 ↔ sourceStatus）
//   ②前端 evidence 点击链：valid → 可点击 <a> 跳原始对话/记忆；ref:'none'/字符串 → 遗留渲染
//   ③不可访问状态处理：跨账号(foreign)/已删除(missing)/已更正(stale)/不可读(unknown) →
//     显示「来源不可用」并带原因，服务端不抛错、不半挂
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {createMemoryStore} from './memory.js';
import {buildProfiles, saveProfile} from './memory/profile.js';
import {readMemoryProfileCitations, resolveMemoryCitation} from './readModels/profile.js';
import {generateCardJson, annotateCardEvidenceSources} from './generate/service.js';

const env = {STORE_PROFILE: '1'};
const nowMs = 1796374800000;
const BASE = 'https://host/memory';

function setup(extra = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'citations-anchor-'));
  const filePath = path.join(dir, 'memory.json');
  const facts = [
    {factId: 'a', actor: 'u', text: 'likes tea', profileKey: 'drink', certainty: 'stated', type: 'fact', scope: 'global', version: 1, createdAt: new Date(nowMs).toISOString(), expiresAt: null},
    {factId: 'b', actor: 'u', text: 'works remotely', profileKey: 'work', certainty: 'stated', type: 'fact', scope: 'global', version: 1, createdAt: new Date(nowMs).toISOString(), expiresAt: null},
    {factId: 't', actor: 'u', text: 'no calls', certainty: 'confirmed', type: 'taboo', scope: 'global', version: 1, createdAt: new Date(nowMs).toISOString(), expiresAt: null},
    ...extra,
  ];
  fs.writeFileSync(filePath, JSON.stringify({version: 1, facts}));
  const store = createMemoryStore({filePath, now: () => nowMs});
  const built = buildProfiles({actor: 'u', state: store.profileSnapshot('u').state, nowMs});
  assert.equal(saveProfile(store, built.userFacts, {env}).ok, true);
  return {dir, filePath, store, facts};
}

function feedCard(sources) {
  return {version: 1, taskId: 'card-mem-1', elements: {title: '记忆卡', conclusion: '结论',
    basis: [], uncertainty: {recorded: false, items: []}, sources, timing: null, actions: []}, decision: null};
}

function withCitations(f, sources, extra = {}) {
  return generateCardJson(feedCard(sources), {env: {CARD_SCHEMA_V2: '1'}, dialect: 'feed/v1', kind: 'memory',
    citations: {store: f.store, actor: 'u', env, nowMs, baseUrl: BASE, ...extra}});
}

// ── ① 来源锚：factId 关联正确（锚 ↔ 画像 citations 条目、状态 ↔ sourceStatus 同一权威）──
test('card evidence sources carry anchors resolved by the citations authority (factId association)', () => {
  const f = setup();
  try {
    const cited = readMemoryProfileCitations(f.store, 'u', {env, nowMs});
    assert.equal(cited.ok, true);
    const r = withCitations(f, [{type: 'memory', id: 'a', factId: 'a'}, {type: 'memory', id: 'b'}]);
    assert.equal(r.ok, true, JSON.stringify(r));
    const [sa, sb] = r.card.evidence.sources;
    assert.deepEqual(sa.anchor, {ref: 'fact', factId: 'a', status: 'valid', permalink: BASE + '#a'});
    assert.deepEqual(sb.anchor, {ref: 'fact', factId: 'b', status: 'valid', permalink: BASE + '#b'});
    // 锚 factId 与画像 citations 双向联结一一对应：factId → 画像条目；状态与权威 sourceStatus 一致
    for (const source of r.card.evidence.sources) {
      const {factId, status} = source.anchor;
      const entry = cited.byFact[factId];
      assert.ok(entry && entry.length === 1, 'anchor factId 必须对应画像 citations 条目');
      assert.equal(cited.entries.find(e => e.key === entry[0].key).basis[0], factId);
      assert.equal(status, cited.sourceStatus[factId], '锚状态来自同一来源权威 sourceStatus');
    }
    // 非记忆来源（无 factId/conversationId）带 ref:'none' 锚；字符串来源（遗留形状）原样保留
    const r2 = withCitations(f, [{type: 'user_input', text: '原文'}, '原文依据：某句话']);
    assert.equal(r2.ok, true);
    assert.deepEqual(r2.card.evidence.sources[0].anchor, {ref: 'none', status: 'available'});
    assert.equal(r2.card.evidence.sources[1], '原文依据：某句话');
    // 不传 citations 选项 → 基线行为完全不变（无锚）
    const r3 = generateCardJson(feedCard([{type: 'memory', id: 'a'}]), {env: {CARD_SCHEMA_V2: '1'}, dialect: 'feed/v1', kind: 'memory'});
    assert.equal(r3.ok, true);
    assert.equal(r3.card.evidence.sources[0].anchor, undefined);
  } finally { fs.rmSync(f.dir, {recursive: true, force: true}); }
});

// ── ③ 不可访问状态（服务端）：删除/更正/跨账号/不可读 → 状态明确、不抛错 ──
test('deleted, corrected, foreign and unreadable sources map to explicit unavailable statuses', () => {
  const f = setup([{factId: 'x', actor: 'v', text: 'other account', profileKey: 'other', certainty: 'stated', type: 'fact', scope: 'global', version: 1, createdAt: new Date(nowMs).toISOString(), expiresAt: null}]);
  try {
    // 已删除：b 删除 → 锚 missing（与权威 sourceStatus 一致）
    assert.equal(f.store.remove('u', 'b', 1).ok, true);
    const deleted = withCitations(f, [{type: 'memory', id: 'b'}]);
    assert.equal(deleted.ok, true);
    assert.deepEqual(deleted.card.evidence.sources[0].anchor, {ref: 'fact', factId: 'b', status: 'missing', permalink: null});
    assert.equal(readMemoryProfileCitations(f.store, 'u', {env, nowMs}).sourceStatus.b, 'missing');
    // 已更正：a 指纹变化 → 权威 stale 撤下（存在但不可用）
    const data = JSON.parse(fs.readFileSync(f.filePath, 'utf8'));
    data.facts[0].text = 'prefers coffee';
    fs.writeFileSync(f.filePath, JSON.stringify(data));
    const stale = withCitations(f, [{type: 'memory', id: 'a'}]);
    assert.equal(stale.ok, true);
    assert.deepEqual(stale.card.evidence.sources[0].anchor, {ref: 'fact', factId: 'a', status: 'stale', permalink: null});
    // 跨账号：u 引用 v 的事实 x → foreign（存在但不可用）
    const foreign = withCitations(f, [{type: 'memory', id: 'x'}]);
    assert.equal(foreign.ok, true);
    assert.deepEqual(foreign.card.evidence.sources[0].anchor, {ref: 'fact', factId: 'x', status: 'foreign', permalink: null});
    // 事实库不可读 → unknown，不裸报错、不半挂（其余来源仍带锚）
    const throwing = new Proxy({}, {get() { throw Error('must not read'); }});
    const base = generateCardJson(feedCard([{type: 'memory', id: 'a'}]), {env: {CARD_SCHEMA_V2: '1'}, dialect: 'feed/v1', kind: 'memory'}).card;
    const unreadable = annotateCardEvidenceSources(base, {store: throwing, actor: 'u', env, nowMs});
    assert.equal(unreadable.ok, true);
    assert.deepEqual(unreadable.card.evidence.sources[0].anchor, {ref: 'fact', factId: 'a', status: 'unknown', permalink: null});
    // 非法 factId 形状 → unavailable，不产生跳转链接
    const malformed = withCitations(f, [{type: 'memory', id: 'bad id!'}]);
    assert.equal(malformed.ok, true);
    assert.deepEqual(malformed.card.evidence.sources[0].anchor, {ref: 'fact', factId: 'bad id!', status: 'unavailable', permalink: null});
  } finally { fs.rmSync(f.dir, {recursive: true, force: true}); }
});

test('resolveMemoryCitation reuses the citations authority and stays honest for gated/invalid inputs', () => {
  const f = setup();
  try {
    // 直测：valid + permalink 复用 memoryFactPermalink 锚点约定（baseUrl 缺省 → 仅 #factId）
    assert.deepEqual(resolveMemoryCitation(f.store, 'u', 'a', {env, nowMs, baseUrl: 'http://m'}), {ok: true, factId: 'a', status: 'valid', permalink: 'http://m#a'});
    assert.deepEqual(resolveMemoryCitation(f.store, 'u', 'a', {env, nowMs}), {ok: true, factId: 'a', status: 'valid', permalink: '#a'});
    // 非法 factId → 拒绝，不产生任何可跳转链接
    assert.deepEqual(resolveMemoryCitation(f.store, 'u', 'javascript:alert(1)', {env, nowMs}), {ok: false, code: 'invalid_input', factId: 'javascript:alert(1)', status: 'unavailable', permalink: null});
    // citations 关态（env 无 STORE_PROFILE）：权威不可用 → 按事实存在性探针兜底，仍区分 valid
    assert.deepEqual(resolveMemoryCitation(f.store, 'u', 'a', {env: {}, nowMs}), {ok: true, factId: 'a', status: 'valid', permalink: '#a'});
    // 跨账号
    const other = createMemoryStore({filePath: f.filePath, now: () => nowMs});
    assert.equal(resolveMemoryCitation(other, 'v', 'a', {env, nowMs}).status, 'foreign');
    assert.equal(resolveMemoryCitation(other, 'u', 'a', {env, nowMs}).status, 'valid');
  } finally { fs.rmSync(f.dir, {recursive: true, force: true}); }
});

test('conversationId sources resolve through the injected existence probe (deleted conversation → missing)', () => {
  const card = {object: 'card', evidence: {sources: [{type: 'user_input', conversationId: 'conv-alive'}, {type: 'user_input', conversationId: 'conv-gone'}, {type: 'user_input', conversationId: 'conv-unchecked'}]}};
  const probe = (actor, id) => { assert.equal(actor, 'u'); return id === 'conv-alive' ? true : id === 'conv-gone' ? false : null; };
  const r = annotateCardEvidenceSources(card, {actor: 'u', conversationBaseUrl: '/chat', conversationExists: probe});
  assert.equal(r.ok, true);
  const [alive, gone, unchecked] = r.card.evidence.sources;
  assert.deepEqual(alive.anchor, {ref: 'conversation', conversationId: 'conv-alive', status: 'valid', permalink: '/chat#conv-alive'});
  assert.deepEqual(gone.anchor, {ref: 'conversation', conversationId: 'conv-gone', status: 'missing', permalink: null});
  assert.deepEqual(unchecked.anchor, {ref: 'conversation', conversationId: 'conv-unchecked', status: 'unknown', permalink: null});
  // 无探针/非法引用 → 不可用且不抛错
  const noProbe = annotateCardEvidenceSources({object: 'card', evidence: {sources: [{conversationId: 'conv-x'}]}}, {actor: 'u'});
  assert.deepEqual(noProbe.card.evidence.sources[0].anchor, {ref: 'conversation', conversationId: 'conv-x', status: 'unknown', permalink: null});
  const badRef = annotateCardEvidenceSources({object: 'card', evidence: {sources: [{conversationId: 'javascript:alert(1)'}]}}, {actor: 'u'});
  assert.deepEqual(badRef.card.evidence.sources[0].anchor, {ref: 'conversation', conversationId: 'javascript:alert(1)', status: 'unavailable', permalink: null});
  // 入参非法 → 显式失败
  assert.equal(annotateCardEvidenceSources(null, {actor: 'u'}).ok, false);
});

// ── ② 前端 evidence 点击链（渲染器 vm 测试）：valid → <a>；不可用 → 来源不可用（不裸报错）──
function renderCardDom(card) {
  class Element {
    constructor(tag) { this.tagName = tag; this.children = []; this.dataset = {}; this.style = {setProperty() {}}; this.attributes = {}; this.classList = {add() {}}; }
    appendChild(child) { this.children.push(child); return child; }
    setAttribute(k, v) { this.attributes[k] = v; }
    addEventListener() {}
  }
  const document = {createElement: t => new Element(t), getElementById: () => ({}), head: new Element('head'), createTextNode: t => ({textContent: t}), createDocumentFragment: () => new Element('fragment')};
  const sandbox = {document, console, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout};
  sandbox.window = sandbox;
  vm.runInNewContext(fs.readFileSync(new URL('../../public/card-v2-renderer.js', import.meta.url), 'utf8'), sandbox);
  const root = sandbox.CardV2Renderer.renderCard(card);
  const all = [];
  const visit = n => { all.push(n); for (const child of n.children ?? []) visit(child); };
  visit(root);
  return all;
}

test('renderer turns valid anchors into clickable source links (evidence click chain)', () => {
  const f = setup();
  try {
    const r = withCitations(f, [{type: 'memory', id: 'a', factId: 'a'}]);
    const all = renderCardDom(r.card);
    const link = all.find(n => n.tagName === 'a' && n.attributes['data-source-target'] === 'a');
    assert.ok(link, 'valid 来源渲染为可点击 <a>（点击链：来源 → 原始记忆锚点）');
    assert.equal(link.attributes.href, BASE + '#a');
    assert.equal(link.className, 'card-v2-evidence-source is-link');
    assert.equal(link.textContent, '记忆：a');
    assert.equal(link.attributes['data-source-status'], 'valid');
  } finally { fs.rmSync(f.dir, {recursive: true, force: true}); }
});

test('renderer shows 来源不可用 for missing/foreign/stale anchors instead of bare errors', () => {
  const f = setup([{factId: 'x', actor: 'v', text: 'other', profileKey: 'other', certainty: 'stated', type: 'fact', scope: 'global', version: 1, createdAt: new Date(nowMs).toISOString(), expiresAt: null}]);
  try {
    assert.equal(f.store.remove('u', 'b', 1).ok, true);
    const r = withCitations(f, [{type: 'memory', id: 'b'}, {type: 'memory', id: 'x'}]);
    const all = renderCardDom(r.card);
    const missing = all.find(n => n.attributes['data-source-target'] === 'b');
    assert.equal(missing.tagName, 'span');
    assert.equal(missing.textContent, '记忆：来源不可用');
    assert.equal(missing.attributes['data-source-status'], 'missing');
    assert.equal(missing.attributes.title, '来源不可用（已删除）');
    const foreign = all.find(n => n.attributes['data-source-target'] === 'x');
    assert.equal(foreign.textContent, '记忆：来源不可用');
    assert.equal(foreign.attributes.title, '来源不可用（跨账号）');
    assert.equal(all.filter(n => n.tagName === 'a' && n.className === 'card-v2-evidence-source is-link').length, 0);
    // 渲染整卡不抛错、unknown 列表不因来源状态污染
    assert.deepEqual(Array.from(all[0].unknownBlocks ?? []), []);
  } finally { fs.rmSync(f.dir, {recursive: true, force: true}); }
});

test('renderer refuses unsafe permalinks and keeps legacy sources unchanged', () => {
  const f = setup();
  try {
    const base = withCitations(f, [{type: 'memory', id: 'a'}]).card;
    // 伪造危险 permalink：即使 status=valid 也不渲染为链接（isSafePermalink 白名单）
    const evil = structuredClone(base);
    evil.evidence.sources[0].anchor = {ref: 'fact', factId: 'a', status: 'valid', permalink: 'javascript:alert(1)'};
    const all = renderCardDom(evil);
    assert.equal(all.filter(n => n.tagName === 'a').length, 0);
    assert.ok(all.some(n => n.textContent === '记忆：来源不可用' && n.attributes.title === '来源不可用'));
    // ref:'none' 与无锚来源 → 遗留纯标签渲染，不显示「来源不可用」
    const legacy = structuredClone(base);
    legacy.evidence.sources = [{type: 'user_input', text: '原文', anchor: {ref: 'none', status: 'available'}}, '原文依据：某句话'];
    const legacyAll = renderCardDom(legacy);
    assert.ok(legacyAll.some(n => n.tagName === 'span' && n.textContent === '用户输入：原文' && n.className === 'card-v2-evidence-source'));
    assert.ok(legacyAll.some(n => n.tagName === 'span' && n.textContent === '来源：原文依据：某句话'));
    assert.ok(!legacyAll.some(n => /来源不可用/.test(n.textContent || '')));
  } finally { fs.rmSync(f.dir, {recursive: true, force: true}); }
});
