// KG-03/KG-04 关系页接口契约单测：GET 的 muse v2 字段（叫法/别名/来源/层级/起始）+ persons 同人合并视图；
// POST 带 label 时落 origin=manual、叫法变更进 labelHistory（上一轮叫法不丢）。
// 隔离：临时目录；Next 解析钩子直接调用 route（与 relationGraph.test.mjs 同一手法，不启服务、不联网）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-rel-contract-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.P5_SESSION_SECRET = 'kg-rel-contract';
process.env.TOMORROW_RELATIONS_PATH = path.join(dir, 'relations.json');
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

const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const relationsRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'relations', 'route.js')).href);

const ACTOR = 'kg-contract-actor';
process.env.TOMORROW_DEMO_ACTOR = ACTOR; // 单 owner 边界（demo 模式）：测试 actor 需与预期 owner 一致
const TOKEN = auth.issueSession(ACTOR);
const H = { 'x-p5-session': TOKEN, 'content-type': 'application/json' };
const req = (method, body) => new Request('http://test.local/api/tomorrow/relations', {
  method, headers: H, body: body === undefined ? undefined : JSON.stringify(body),
});
const list = async () => (await relationsRoute.GET(new Request('http://test.local/api/tomorrow/relations', { headers: H }))).json();

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });

test('KG-04：muse v2 补 relationLabel/aliases/depth/source/validFrom，旧七字段仍在', async () => {
  const created = await relationsRoute.POST(req('POST', { from: '我', to: '王丽', kind: 'fact', depth: 'core', label: '老婆' }));
  assert.equal(created.status, 200);
  const body = await created.json();
  assert.equal(body.edge.origin, 'manual', '关系页手建边 origin=manual');
  assert.equal(body.edge.label, '老婆');
  const data = await list();
  assert.equal(data.muse.length, 1);
  const m = data.muse[0];
  for (const key of ['id', 'name', 'role', 'tier', 'last', 'pref', 'taboo']) assert.ok(key in m, '旧字段保留：' + key);
  assert.equal(m.relationLabel, '老婆', 'label 不再丢');
  assert.equal(m.depth, 'core');
  assert.equal(m.source, 'manual');
  assert.equal(typeof m.validFrom, 'string');
  assert.ok(Array.isArray(m.aliases) && m.aliases.includes('老婆'));
});

test('KG-03：GET persons 是读时合并视图（一人一行），groups 原样保留明细', async () => {
  await relationsRoute.POST(req('POST', { from: '我', to: '老婆', kind: 'fact', depth: 'core' }));
  const data = await list();
  assert.equal(data.persons.length, 1, '王丽 + 老婆 并成一个人');
  const person = data.persons[0];
  assert.equal(person.name, '王丽');
  assert.ok(person.aliases.includes('老婆'));
  assert.equal(person.depth, 'core');
  assert.ok(Array.isArray(person.edgeIds) && person.edgeIds.length === 2, '两条边的明细仍在');
  assert.equal(data.total, 2, '存储仍是两条边（读时派生，不迁库）');
  assert.equal(data.groups.core.length, 2, 'groups 向后兼容');
});

test('KG-04：改名/改叫法 → 来源不覆盖、旧叫法进 labelHistory（≤10 条）', async () => {
  const again = await relationsRoute.POST(req('POST', { from: '我', to: '王丽', kind: 'fact', depth: 'core', label: '媳妇' }));
  assert.equal(again.status, 200);
  const body = await again.json();
  assert.equal(body.edge.label, '媳妇', '最新叫法为准');
  assert.equal(body.edge.origin, 'manual', '更新不覆盖来源');
  assert.deepEqual((body.edge.labelHistory || []).map((h) => h.label), ['老婆'], '旧叫法保留');
  const data = await list();
  const edge = data.groups.core.find((e) => e.to === '王丽');
  assert.equal(edge.label, '媳妇');
  assert.deepEqual((edge.labelHistory || []).map((h) => h.label), ['老婆']);
});

test('KG-03：非本人起点的边不进 persons（关系页手动主题节点不当人）', async () => {
  await relationsRoute.POST(req('POST', { from: '王丽', to: '青岛', kind: 'fact', depth: 'peripheral' }));
  const data = await list();
  assert.ok(!data.persons.some((p) => p.name === '青岛'));
  assert.ok(data.groups.peripheral.some((e) => e.to === '青岛'), '但边本身仍在 groups（导出/删除零改动）');
});

test('KG-04：超长 label 拒绝（与 validEdgeInput 同口径 ≤20 字）', async () => {
  const longLabel = await relationsRoute.POST(req('POST', { from: '我', to: '王丽', kind: 'fact', depth: 'core', label: 'x'.repeat(21) }));
  assert.equal(longLabel.status, 400);
});

// ---------- KG-04 前端展示逻辑：public/relation-label-ui.js（纯函数；tomorrow.html 有行数门，不许内联堆代码） ----------
const UI = (() => {
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public', 'relation-label-ui.js'), 'utf8'), sandbox);
  return sandbox.window.RelationLabelUI;
})();

test('KG-04 前端：mapRelations 有 persons 优先（一人一行），没 persons 退回 groups 且带 label', () => {
  const persons = [{
    key: 'per-1', name: '王丽', depth: 'core', labels: ['老婆'], aliases: ['老婆', '媳妇'],
    origin: 'model', strength: 3, updatedAt: 1700000000000,
    edge: { from: '我', to: '王丽', kind: 'fact', depth: 'core', strength: 2 },
  }];
  const items = UI.mapRelations({ persons, groups: { core: [{ id: 'e1', from: '我', to: '老婆', kind: 'fact', depth: 'core', strength: 1 }] } },
    { core: 'core', peripheral: 'often', stranger: 'rare' });
  assert.equal(items.length, 1);
  assert.equal(items[0].name, '王丽');
  assert.equal(items[0].label, '老婆');
  assert.equal(items[0].origin, 'model');
  assert.equal(items[0].tier, 'core');
  const fallback = UI.mapRelations({ groups: { core: [{ id: 'e1', from: '我', to: '王总', kind: 'fact', depth: 'core', label: '老板', strength: 2 }] } }, { core: 'core' });
  assert.equal(fallback[0].name, '王总');
  assert.equal(fallback[0].label, '老板', '旧路径也不再丢 label');
  assert.deepEqual([...fallback[0].aliases], ['老板']);
});

test('KG-04 前端：列表副文案「叫法 · 层级 · 来源」；没叫法退回角色文案', () => {
  assert.equal(UI.rowSub({ label: '老婆', tier: 'core', origin: 'model' }, { core: '核心' }, (r) => r), '老婆 · 核心 · 自动');
  assert.equal(UI.rowSub({ label: '同事', tier: 'often', origin: 'rule' }, { often: '经常' }, (r) => r), '同事 · 经常 · 规则');
  assert.equal(UI.rowSub({ label: '', tier: 'rare', origin: '' }, { rare: '偶尔' }, () => '事实'), '偶尔');
  assert.equal(UI.rowSub({}, null, () => '未记录'), '未记录');
});

test('KG-04 前端：详情展示关系叫法/别名/来源/证据强度（有值才显示）；叫法 ≤20 字截断', () => {
  const esc = (v) => String(v).replace(/</g, '&lt;');
  const html = UI.detailHtml({ label: '老婆', aliases: ['王丽', '老婆', '媳妇'], origin: 'rule', strength: 3 }, esc);
  assert.match(html, /关系叫法：老婆/);
  assert.match(html, /别名：王丽 · 老婆 · 媳妇/);
  assert.match(html, /来源：规则 · 证据强度 3 次/);
  assert.equal(UI.detailHtml({}, esc), '', '没值不显示空行');
  assert.equal(UI.clampLabel('  ' + 'x'.repeat(25) + '  '), 'x'.repeat(20));
  assert.equal(UI.clampLabel('老婆'), '老婆');
});

test('KG-04 前端接线：tomorrow.html 引入 relation-label-ui.js 并接上列表/详情/编辑（不涨行数门）', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow.html'), 'utf8');
  assert.match(html, /<script src="\.\/relation-label-ui\.js"><\/script>/);
  assert.match(html, /function mapRelations\(d\)\{ return window\.RelationLabelUI\.mapRelations\(d, DEPTH_TIER\); \}/);
  assert.match(html, /RelationLabelUI\.rowSub\(p, TIER_LABEL, relRoleText\)/);
  assert.match(html, /RelationLabelUI\.detailHtml\(p, esc\)/);
  assert.match(html, /data-rel-label/);
  assert.match(html, /RelationLabelUI\.clampLabel\(labelRaw\)/);
  assert.match(html, /remoteRelEdit\(p, nm,[^;]*editTier, lb, sec\)/);
  const lines = html.split('\n').length;
  assert.ok(lines <= 13634, 'tomorrow.html 行数门 ≤13634，实际 ' + lines);
});
