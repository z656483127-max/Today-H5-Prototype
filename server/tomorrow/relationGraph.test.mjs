// B1b #44 关系库测试：三层 kind 语义、三层 depth 分组、衰减只作用于 dynamic、可逆、非法输入、路由三操作。
// 隔离：临时目录（STORE_DATA_DIR → relations.json），不启服务、不联网、不读写 .data/；路由用 Next 解析钩子直接调用。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b1b-relations-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.P5_SESSION_SECRET = 'b1b-test-secret';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') {
        return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      }
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) {
          if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        }
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const { createRelationStore, decayEdge, RELATION_KINDS, RELATION_DEPTHS } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'relationGraph.js')).href);
const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const relationsRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'relations', 'route.js')).href);

const ACTOR = 'demo-operator';
const TOKEN = auth.issueSession(ACTOR);
const H = { 'x-p5-session': TOKEN, 'content-type': 'application/json' };
const req = (method, body) => new Request('http://test.local/api/tomorrow/relations', {
  method, headers: H, body: body === undefined ? undefined : JSON.stringify(body),
});

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });

function store() { return createRelationStore({ filePath: path.join(dir, 'rel-' + Math.random().toString(36).slice(2) + '.json') }); }

// ── 纯函数 decayEdge ──
test('decayEdge：dynamic 衰减、fact/intent 不衰减、非法输入 null', () => {
  const dyn = { kind: 'dynamic', strength: 1, updatedAt: 1 };
  const d = decayEdge(dyn, { factor: 0.5, now: 100 });
  assert.equal(d.strength, 0.5);
  assert.equal(d.updatedAt, 100);
  const f = { kind: 'fact', strength: 1, updatedAt: 1 };
  assert.equal(decayEdge(f, { factor: 0.5, now: 100 }), f, 'fact 边引用原样（不衰减）');
  assert.equal(decayEdge({ kind: 'intent', strength: 1 }, { factor: 0.5, now: 100 }).strength, 1, 'intent 不衰减');
  assert.equal(decayEdge(null, { factor: 0.5 }), null);
  assert.equal(decayEdge(dyn, { factor: 1.5 }), null, '非法 factor null');
  assert.equal(decayEdge(dyn, { factor: -0.2 }), null);
});

// ── store：三层 kind × 三层 depth ──
test('upsert：建边与强度递增（升边）；三层 kind/depth 独立', () => {
  const s = store();
  const a = s.upsert(ACTOR, { from: '王总', to: '供应商', kind: 'fact', depth: 'core' });
  assert.equal(a.ok, true);
  assert.equal(a.created, true);
  assert.equal(a.edge.strength, 1);
  const b = s.upsert(ACTOR, { from: '王总', to: '供应商', kind: 'fact', depth: 'core', strength: 1 });
  assert.equal(b.created, false, '同边升边');
  assert.equal(b.edge.strength, 2, '强度递增');
  assert.equal(b.edge.id, a.edge.id, '同一条边');
  s.upsert(ACTOR, { from: '王总', to: '供应商', kind: 'intent', depth: 'core' });
  s.upsert(ACTOR, { from: '王总', to: '供应商', kind: 'dynamic', depth: 'peripheral' });
  const g = s.grouped(ACTOR);
  assert.deepEqual(g.counts, { core: 2, peripheral: 1, stranger: 0 });
  assert.equal(g.total, 3);
});

test('decay：只衰减 dynamic，fact/intent 拒绝或原样（store 层）', () => {
  const s = store();
  const dyn = s.upsert(ACTOR, { from: '会议', to: '项目', kind: 'dynamic', depth: 'stranger', strength: 8 }).edge;
  const d = s.decay(ACTOR, { from: '会议', to: '项目', kind: 'dynamic', depth: 'stranger', factor: 0.25 });
  assert.equal(d.ok, true);
  assert.equal(d.decayed, true);
  assert.equal(d.edge.strength, 2, '8 × 0.25 = 2');
  const fact = s.upsert(ACTOR, { from: '王总', to: '客户', kind: 'fact', depth: 'core' }).edge;
  const f = s.decay(ACTOR, { from: '王总', to: '客户', kind: 'fact', depth: 'core', factor: 0.25 });
  assert.equal(f.ok, true);
  assert.equal(f.decayed, false, '事实边不衰减');
  assert.equal(f.edge.strength, fact.strength);
  assert.equal(s.decay(ACTOR, { from: '王总', to: '客户', kind: 'fact', depth: 'core', factor: 2 }).code, 'invalid_input');
});

test('revoke 撤边可逆（重建即恢复）；listByDepth / relatedTo 邻域', () => {
  const s = store();
  s.upsert(ACTOR, { from: '王总', to: '供应商', kind: 'fact', depth: 'core' });
  const r = s.revoke(ACTOR, { from: '王总', to: '供应商', kind: 'fact', depth: 'core' });
  assert.equal(r.ok, true);
  assert.equal(s.revoke(ACTOR, { from: '王总', to: '供应商', kind: 'fact', depth: 'core' }).code, 'not_found');
  const again = s.upsert(ACTOR, { from: '王总', to: '供应商', kind: 'fact', depth: 'core' });
  assert.equal(again.created, true, '撤后可重建（可逆）');
  assert.equal(s.listByDepth(ACTOR, 'core').items.length, 1);
  s.upsert(ACTOR, { from: '王总', to: '会议', kind: 'intent', depth: 'peripheral' });
  const n = s.relatedTo(ACTOR, '王总');
  assert.equal(n.edges.length, 2, '王总邻域两条边');
  assert.deepEqual(n.counts, { core: 1, peripheral: 1, stranger: 0 });
});

test('非法输入与 owner 隔离 fail closed', () => {
  const s = store();
  assert.equal(s.upsert(ACTOR, { from: '', to: 'x', kind: 'fact', depth: 'core' }).code, 'invalid_input');
  assert.equal(s.upsert(ACTOR, { from: 'a', to: 'b', kind: 'bad', depth: 'core' }).code, 'invalid_input');
  assert.equal(s.upsert(ACTOR, { from: 'a', to: 'b', kind: 'fact', depth: 'nope' }).code, 'invalid_input');
  assert.equal(s.upsert(ACTOR, { from: 'a', to: 'b', kind: 'fact', depth: 'core', strength: -1 }).code, 'invalid_input');
  assert.equal(s.upsert('', { from: 'a', to: 'b', kind: 'fact', depth: 'core' }).code, 'invalid_input');
  // KG-04：来源/叫法历史契约（非法 origin 拒；历史条目 ≤10 条）
  assert.equal(s.upsert(ACTOR, { from: 'a', to: 'b', kind: 'fact', depth: 'core', origin: 'guess' }).code, 'invalid_input');
  const longHistory = Array.from({ length: 11 }, () => ({ label: 'x' }));
  assert.equal(s.upsert(ACTOR, { from: 'a', to: 'b', kind: 'fact', depth: 'core', labelHistory: longHistory }).code, 'invalid_input');
  s.upsert(ACTOR, { from: 'a', to: 'b', kind: 'fact', depth: 'core' });
  assert.equal(s.grouped('other').total, 0, 'owner 隔离');
  assert.equal(s.revoke('other', { from: 'a', to: 'b', kind: 'fact', depth: 'core' }).code, 'not_found', '跨 owner 不可见');
});

test('KG-04：origin 来源落库、更新不覆盖来源、叫法变更进 labelHistory（旧叫法不丢）', () => {
  const s = store();
  const a = s.upsert(ACTOR, { from: '我', to: '王丽', kind: 'fact', depth: 'core', label: '老婆', origin: 'model' });
  assert.equal(a.edge.origin, 'model');
  const b = s.upsert(ACTOR, { from: '我', to: '王丽', kind: 'fact', depth: 'core', label: '媳妇', origin: 'rule' });
  assert.equal(b.created, false, '同边更新');
  assert.equal(b.edge.origin, 'model', '更新不覆盖来源');
  assert.equal(b.edge.label, '媳妇', '最新叫法为准');
  assert.deepEqual(b.edge.labelHistory.map((h) => h.label), ['老婆'], '旧叫法保留');
  const c = s.upsert(ACTOR, { from: '我', to: '王丽', kind: 'fact', depth: 'core', label: '媳妇' });
  assert.deepEqual(c.edge.labelHistory.map((h) => h.label), ['老婆'], '同叫法重复不产生历史');
  const d = s.upsert(ACTOR, { from: '我', to: '小明', kind: 'fact', depth: 'peripheral' });
  assert.equal(d.edge.origin, 'manual', '缺省来源=manual');
});

// ── 路由三操作（Next 解析钩子直接调用） ──
test('路由：POST 建/升 → GET 分组读口 → POST decay → DELETE 撤边（可逆）', async () => {
  const create = await relationsRoute.POST(req('POST', { from: '王总', to: '供应商', kind: 'fact', depth: 'core' }));
  assert.equal(create.status, 200);
  const created = await create.json();
  assert.equal(created.created, true);
  assert.equal(created.edge.strength, 1);
  const up = await relationsRoute.POST(req('POST', { from: '王总', to: '供应商', kind: 'fact', depth: 'core' }));
  assert.equal((await up.json()).edge.strength, 2, '升边强度递增');
  await relationsRoute.POST(req('POST', { from: '王总', to: '会议', kind: 'dynamic', depth: 'stranger', strength: 4 }));
  const get = await relationsRoute.GET(new Request('http://test.local/api/tomorrow/relations', { headers: H }));
  assert.equal(get.status, 200);
  const g = await get.json();
  assert.equal(g.object, 'list');
  assert.deepEqual(g.counts, { core: 1, peripheral: 0, stranger: 1 });
  const dec = await relationsRoute.POST(req('POST', { mode: 'decay', from: '王总', to: '会议', kind: 'dynamic', depth: 'stranger', factor: 0.5 }));
  assert.equal(dec.status, 200);
  const dj = await dec.json();
  assert.equal(dj.decayed, true);
  assert.equal(dj.edge.strength, 2, '4 × 0.5');
  const del = await relationsRoute.DELETE(req('DELETE', { from: '王总', to: '供应商', kind: 'fact', depth: 'core' }));
  assert.equal(del.status, 200);
  assert.equal((await del.json()).removed, created.edge.id);
  const get2 = await relationsRoute.GET(new Request('http://test.local/api/tomorrow/relations', { headers: H }));
  assert.deepEqual((await get2.json()).counts, { core: 0, peripheral: 0, stranger: 1 }, '撤边后分组清零');
  const delAgain = await relationsRoute.DELETE(req('DELETE', { from: '王总', to: '供应商', kind: 'fact', depth: 'core' }));
  assert.equal(delAgain.status, 404, '再撤 404');
  const bad = await relationsRoute.POST(req('POST', { from: '', to: 'x', kind: 'fact', depth: 'core' }));
  assert.equal(bad.status, 400, '非法输入 400');
});
