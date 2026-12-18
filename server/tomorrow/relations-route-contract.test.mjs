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
import { tomorrowPageSource, tomorrowHtmlSource } from '../../scripts/lib/page-source.mjs';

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
const { createRelationStore } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'relationGraph.js')).href);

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

test('KG-04 前端接线：relation-label-ui.js 随首屏同步 bundle 加载并接上列表/详情/编辑（不涨行数门）', () => {
  const html = tomorrowPageSource();
  // B2/task-123 性能回补：关系标签脚本已从 early 移到 main 同步 bundle（避免 early 超 85KiB）；
  // 仍须随首屏同步加载，早于使用时暴露 RelationLabelUI。
  if (!html.includes('<script src="./relation-label-ui.js"></script>')) {
    const bundleRefs = [...html.matchAll(/data-tm-bundle="(?:early|main)" src="(\/build\/classic\/classic-(?:early|main)-[^"]+\.js)"/g)].map((m) => m[1]);
    assert.ok(bundleRefs.length >= 2, 'relation-label-ui.js 未接线（缺少 early/main 同步 bundle）');
    const bundles = bundleRefs.map((ref) => fs.readFileSync(path.join(ROOT, 'public', ref.replace(/^\//, '')), 'utf8'));
    assert.ok(bundles.some((bundle) => bundle.includes('RelationLabelUI')), '首屏同步 early/main bundle 必须包含 relation-label-ui.js（RelationLabelUI）');
  }
  assert.match(html, /function mapRelations\(d\)\{ return window\.RelationLabelUI\.mapRelations\(d, DEPTH_TIER\); \}/);
  assert.match(html, /RelationLabelUI\.rowSub\(p, TIER_LABEL, relRoleText\)/);
  assert.match(html, /RelationLabelUI\.detailHtml\(p, esc\)/);
  assert.match(html, /data-rel-label/);
  assert.match(html, /RelationLabelUI\.clampLabel\(labelRaw\)/);
  assert.match(html, /remoteRelEdit\(p, nm,[^;]*editTier, lb, sec\)/);
  const lines = tomorrowHtmlSource().split('\n').length;
  assert.ok(lines <= 11200, 'tomorrow.html 行数门 ≤11200（E1 瘦身后新门限），实际 ' + lines);
});

// ---------- L2 关系时效/双时态（2026-12-09）：muse/persons 契约 + 前端展示 ----------
test('L2 时效契约：muse 带 status/validTo/statusText；validFrom 不拿 updatedAt 冒充、缺 updatedAt 不编时间', async () => {
  const relPath = path.join(dir, 'relations.json');
  const s = createRelationStore({ filePath: relPath });
  // ① 导入边：显式 updatedAt（观测时间）与 validFrom（首次观察）分开（G-06）
  const imported = s.upsert(ACTOR, { from: '我', to: '时效王丽', kind: 'fact', depth: 'core', label: '老婆', origin: 'model', updatedAt: 1700000000000 }).edge;
  // ② 缺 updatedAt 的旧边：不编 validFrom（空串）
  s.upsert(ACTOR, { from: ACTOR, to: '时效我妈', kind: 'fact', depth: 'core', origin: 'rule' });
  const raw = JSON.parse(fs.readFileSync(relPath, 'utf8'));
  const mom = raw.edges.find((e) => e.actor === ACTOR && e.to === '时效我妈');
  delete mom.updatedAt;
  fs.writeFileSync(relPath, JSON.stringify(raw));
  const data = await list();
  const m = data.muse.find((x) => x.name === '时效王丽');
  assert.ok(m, 'muse 应有导入边');
  assert.equal(m.status, 'active');
  assert.equal(m.validTo, '');
  assert.equal(typeof m.validFrom, 'string');
  assert.notEqual(m.validFrom, m.last, 'validFrom 不得等于 updatedAt 冒充起始时间（G-06）');
  assert.equal(m.statusText, '', 'active 边不加时效标签');
  assert.equal(m.former, false);
  const old = data.muse.find((x) => x.name === '时效我妈');
  assert.ok(old);
  assert.equal(old.validFrom, '', '缺 updatedAt 的旧边不编时间');
  assert.ok(imported.id);
});

test('L2 状态契约：换伴侣后 muse 旧边 superseded/validTo，persons 前同事/已结束 + history', async () => {
  const relPath = path.join(dir, 'relations.json');
  const s = createRelationStore({ filePath: relPath });
  // 换伴侣：旧「老婆」被新「老婆」取代（同一个人两条边，旧边留 status/validTo/supersededBy）
  s.upsert(ACTOR, { from: '我', to: '状态王丽', kind: 'fact', depth: 'core', label: '老婆', origin: 'model' });
  s.upsert(ACTOR, { from: '我', to: '状态李婷', kind: 'fact', depth: 'core', label: '老婆', origin: 'model' });
  // 前同事：跳槽信号后旧同事边 ended
  s.upsert(ACTOR, { from: '我', to: '状态老张', kind: 'fact', depth: 'peripheral', label: '同事', origin: 'model' });
  s.markFormerColleagues(ACTOR);
  const data = await list();
  const oldWife = data.muse.find((x) => x.name === '状态王丽');
  assert.equal(oldWife.status, 'superseded');
  assert.equal(oldWife.statusText, '已结束');
  assert.equal(oldWife.former, true);
  assert.match(oldWife.validTo, /^\d+$/, 'validTo 是时间戳串');
  const col = data.muse.find((x) => x.name === '状态老张');
  assert.equal(col.status, 'ended');
  assert.equal(col.statusText, '前同事');
  const zhangs = data.persons.find((p) => p.name === '状态老张');
  assert.ok(zhangs, '前同事人物仍在 persons');
  assert.equal(zhangs.statusText, '前同事');
  assert.ok(Array.isArray(zhangs.history) && zhangs.history.some((h) => h.status === 'ended'), 'persons 带关系历史');
  const formerWife = data.persons.find((p) => p.name === '状态王丽');
  assert.ok(formerWife, '旧人仍在 persons（历史可查）');
  assert.equal(formerWife.status, 'former');
  assert.deepEqual(formerWife.labels, [], '旧人不再显示现任叫法');
  assert.ok(formerWife.history.some((h) => h.status === 'superseded'));
});

test('L2 前端：列表副文案/详情展示时效（前同事·已结束）与关系历史；persons 字段透传', () => {
  assert.equal(UI.rowSub({ label: '同事', statusText: '前同事', tier: 'often', origin: 'model' }, { often: '经常' }, (r) => r), '同事 · 前同事 · 经常 · 自动');
  assert.equal(UI.rowSub({ label: '老婆', statusText: '已结束', tier: 'core', origin: 'model' }, { core: '核心' }, (r) => r), '老婆 · 已结束 · 核心 · 自动');
  const html = UI.detailHtml({ label: '老婆', statusText: '已结束', validFrom: 1700000000000, validTo: 1800000000000,
    history: [{ label: '老婆', status: 'superseded' }, { label: '老婆', status: 'active' }] }, (v) => String(v));
  assert.match(html, /关系状态：已结束/);
  assert.match(html, /时效：2023-11-14 → 2027-01-15/);
  assert.match(html, /关系历史：老婆（已结束） → 老婆（现任）/);
  const items = UI.mapRelations({ persons: [{ key: 'p1', name: '老张', depth: 'peripheral', labels: [], aliases: [],
    status: 'active', statusText: '前同事', history: [{ label: '同事', status: 'ended' }], origin: 'model', strength: 2 }] }, { peripheral: 'often' });
  assert.equal(items[0].statusText, '前同事');
  assert.equal(items[0].history[0].status, 'ended');
  const edgeItem = UI.edgeToItem({ id: 'e1', from: '我', to: '老张', kind: 'fact', depth: 'peripheral', label: '同事',
    status: 'ended', endedReason: 'job_change', validTo: 1800000000000 }, 'often');
  assert.equal(edgeItem.statusText, '前同事', 'groups 旧路径也显示前同事');
  assert.equal(edgeItem.validTo, 1800000000000);
});
