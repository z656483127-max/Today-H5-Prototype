// L2 关系时效 / 双时态单测（2026-12-09）：
//   · 边字段：validFrom/validTo/status(active|superseded|ended|suppressed)/supersededBy/createdAt/statusHistory；
//     旧边（没有这些字段）读时默认 active、validTo=null —— 向后兼容，不做数据迁移；
//   · 换伴侣：新「老婆」建立 → 旧同类关系 superseded（supersededBy 指向新边），别名桥只认 active 边 → 两个人；
//   · 同事变化：跳槽/离职信号 → 旧「同事」边 ended（前同事），validTo/endedAt 可查；
//   · 失效写入的四个入口：规则抽取（extractStore）、模型维护（admission.maintainMemory）、
//     夜间维护（nightlyRunner → relationGraph.maintain）、记忆删除/转禁忌（memory.removeFact / memoryTaboo.tabooize）；
//   · 删除联动：删事实/别提 → 关联边 suppressed（墓碑，不复活），人物卡与 1 跳不再带出。
// 隔离：临时目录 + 唯一 actor；不启服务、不联网、不写 live 数据。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-temporal-'));
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.P5_SESSION_SECRET = 'kg-temporal';
process.env.TOMORROW_RELATIONS_PATH = path.join(dir, 'relations.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_EXTRACT_PATH = path.join(dir, 'extract-pending.json');

const { createRelationStore, statusOf, spouseKinOf, RELATION_STATUS } = await import('./relationGraph.js');
const { personEntities } = await import('./memory/personEntity.js');
const { jobChangeSignal } = await import('./memory/relationExtract.js');
const { extractRelations } = await import('./extractStore.js');
const { maintainMemory } = await import('./chat/admission.js');
const { createMemoryStore } = await import('./memory.js');
const { tabooize } = await import('./memoryTaboo.js');
const { scheduleNightlyReflection } = await import('./nightlyRunner.js');

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });

const storeFor = (name) => createRelationStore({ filePath: path.join(dir, name + '-relations.json') });
const seed = (s, actor, edge) => {
  const r = s.upsert(actor, { kind: 'fact', depth: 'core', origin: 'model', ...edge });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.edge;
};
const groupedEdges = (s, actor) => Object.values(s.grouped(actor).groups).flat();

test('向后兼容：旧边缺 status/validTo = active；新边 validFrom 与 updatedAt 分开（显式 updatedAt 不再冒充起始时间）', () => {
  const s = storeFor('compat');
  assert.equal(statusOf({ from: '我', to: '王丽' }), 'active', '旧边读时 active');
  const plain = seed(s, 'u-compat', { from: '我', to: '王丽', label: '老婆' });
  assert.equal(plain.status, 'active');
  assert.equal(plain.validTo, null);
  assert.equal(typeof plain.validFrom, 'number');
  assert.equal(typeof plain.createdAt, 'number');
  // 导入/迁移可显式带观测时间（updatedAt）；validFrom 是首次观察时间，二者语义分开（G-06）
  const imported = s.upsert('u-compat', { from: '我', to: '老张', kind: 'fact', depth: 'peripheral', updatedAt: 1700000000000 }).edge;
  assert.equal(imported.updatedAt, 1700000000000);
  assert.notEqual(imported.validFrom, imported.updatedAt);
  assert.equal(s.grouped('u-compat').total, 2);
});

test('换伴侣：新「老婆」建立 → 旧边 superseded+supersededBy；别名桥只认 active → 2 人、旧人不再显示老婆', () => {
  const s = storeFor('spouse');
  const actor = 'u-spouse';
  const oldEdge = seed(s, actor, { from: '我', to: '王丽', label: '老婆' });
  const ruleEdge = seed(s, actor, { from: actor, to: '老婆' });
  const newEdge = seed(s, actor, { from: '我', to: '李婷', label: '老婆' });
  const mine = groupedEdges(s, actor);
  const old = mine.find((e) => e.id === oldEdge.id);
  assert.equal(old.status, 'superseded', '旧老婆关系被取代');
  assert.equal(old.supersededBy, newEdge.id, '指向新边');
  assert.equal(typeof old.validTo, 'number');
  assert.ok(old.statusHistory.some((h) => h.status === 'superseded'));
  assert.equal(mine.find((e) => e.id === newEdge.id).status, 'active');
  assert.equal(mine.find((e) => e.id === ruleEdge.id).status, 'active', '泛称「老婆」节点边不受影响');
  const persons = personEntities(mine, actor);
  assert.equal(persons.length, 2, '王丽 / 李婷 不再被「老婆」桥并成一人');
  const former = persons.find((p) => p.name === '王丽');
  const current = persons.find((p) => p.name === '李婷');
  assert.ok(former && current);
  assert.deepEqual(former.labels, [], '旧人 labels 只取 active 边 → 不再显示老婆');
  assert.equal(former.status, 'former');
  assert.equal(former.statusText, '已结束');
  assert.ok(current.aliases.includes('老婆'), '新人的别名含老婆');
  assert.equal(current.status, 'active');
  // 同时只留一个现任配偶叫法：旧边被标 superseded 后，spouseKinOf 只对 active 边生效
  assert.equal(spouseKinOf(old), '老婆');
  assert.ok(RELATION_STATUS.includes('suppressed'));
});

test('同事变化：跳槽信号口径 + 旧「同事」边转 ended（前同事），人物仍在', () => {
  assert.equal(jobChangeSignal('我现在跳槽到网易了，老张还在阿里'), true);
  assert.equal(jobChangeSignal('我上个月离职了'), true);
  assert.equal(jobChangeSignal('他换工作了'), true);
  assert.equal(jobChangeSignal('我从阿里去了网易'), true);
  assert.equal(jobChangeSignal('我从家去了公司，晚上回来'), false, '日常句不误判');
  assert.equal(jobChangeSignal('今天加班到很晚'), false);
  const s = storeFor('job');
  const actor = 'u-job';
  const modelEdge = seed(s, actor, { from: '我', to: '老张', label: '同事', depth: 'peripheral' });
  seed(s, actor, { from: actor, to: '老张', depth: 'peripheral', origin: 'rule' });
  const r = s.markFormerColleagues(actor, { at: 1800000000000 });
  assert.equal(r.ok, true);
  assert.equal(r.ended, 1);
  const mine = groupedEdges(s, actor);
  const former = mine.find((e) => e.id === modelEdge.id);
  assert.equal(former.status, 'ended');
  assert.equal(former.endedAt, 1800000000000);
  assert.equal(former.validTo, 1800000000000);
  assert.equal(former.endedReason, 'job_change');
  const persons = personEntities(mine, actor);
  const person = persons.find((p) => p.name === '老张');
  assert.ok(person, '人物仍保留（前同事）');
  assert.equal(person.statusText, '前同事');
  assert.deepEqual(person.labels, [], '失效的「同事」叫法不再当现任');
});

test('规则抽取入口：跳槽句不依赖关系命中也会写旧同事边失效', async () => {
  const s = storeFor('rule-entry');
  const actor = 'u-rule-entry';
  process.env.TOMORROW_RELATIONS_PATH = path.join(dir, 'rule-entry-relations.json');
  const edge = createRelationStore().upsert(actor, { from: '我', to: '老张', kind: 'fact', depth: 'peripheral', label: '同事', origin: 'model' }).edge;
  const out = await extractRelations(actor, '我现在跳槽到网易了', { env: { ...process.env, TOMORROW_RELATION_EXTRACT: '1' }, at: 1800000001000 });
  assert.equal(out.added, 0, '这句没有别人名字/称谓，规则不新建关系边');
  const mine = groupedEdges(createRelationStore(), actor);
  const former = mine.find((e) => e.id === edge.id);
  assert.equal(former && former.status, 'ended', '规则入口仍写失效');
});

test('模型维护入口：跳槽句即使不调模型也写旧同事边失效（admission.maintainMemory 兜底）', async () => {
  const relationsPath = path.join(dir, 'model-entry-relations.json');
  process.env.TOMORROW_RELATIONS_PATH = relationsPath;
  const actor = 'u-model-entry';
  const relStore = createRelationStore({ filePath: relationsPath });
  const edge = relStore.upsert(actor, { from: '我', to: '老张', kind: 'fact', depth: 'peripheral', label: '同事', origin: 'model' }).edge;
  const memStore = createMemoryStore({ filePath: path.join(dir, 'model-entry-memory.json'), fts: false });
  let calls = 0;
  const transport = async () => { calls++; return { ok: true, content: '{}' }; };
  const out = await maintainMemory({
    actor, text: '我刚离职了', store: memStore, relations: relStore, transport,
    env: { TOMORROW_MEMORY_STEWARD: '0', TOMORROW_MEMORY_GLOSS: '0', TOMORROW_RELATION_EXTRACT: '0' },
  });
  assert.equal(out.ok, true);
  assert.equal(calls, 0, '没抽到关系/没有待办 → 不花模型调用');
  const former = groupedEdges(relStore, actor).find((e) => e.id === edge.id);
  assert.equal(former && former.status, 'ended', '模型维护入口仍写失效');
});

test('删除/禁忌联动：删事实或转禁忌 → 关联人物边 suppressed（人物卡与 1 跳不再带出），墓碑不复活', async () => {
  const mk = (name) => {
    const relationsPath = path.join(dir, name + '-relations.json');
    process.env.TOMORROW_RELATIONS_PATH = relationsPath;
    const relStore = createRelationStore({ filePath: relationsPath });
    const actor = 'u-' + name;
    relStore.upsert(actor, { from: '我', to: '王丽', kind: 'fact', depth: 'core', label: '老婆', origin: 'model' });
    relStore.upsert(actor, { from: actor, to: '老婆', kind: 'fact', depth: 'core', origin: 'rule' });
    const mem = createMemoryStore({ filePath: path.join(dir, name + '-memory.json'), fts: false });
    const saved = mem.save(actor, { text: '王丽喜欢郁金香', scope: 'global', version: 0 });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    return { actor, relStore, mem, factId: saved.fact.factId };
  };
  // ① 删事实（memory.removeForce 级联）
  const del = mk('del');
  const removed = del.mem.removeForce(del.actor, del.factId);
  assert.equal(removed.ok, true);
  let mine = groupedEdges(del.relStore, del.actor);
  assert.equal(mine.filter((e) => e.status === 'suppressed').length, 2, '两条关联边都标 suppressed');
  assert.equal(personEntities(mine, del.actor).length, 0, '人物卡不再出现');
  // 墓碑：之后再提到王丽，upsert 不复活已 suppressed 的边
  const revived = del.relStore.upsert(del.actor, { from: '我', to: '王丽', kind: 'fact', depth: 'core', label: '老婆', origin: 'model' });
  assert.equal(revived.revived, false);
  assert.equal(groupedEdges(del.relStore, del.actor).find((e) => e.to === '王丽').status, 'suppressed');
  // ② 转禁忌（memoryTaboo.tabooize 级联；事实保留可恢复）
  const tab = mk('taboo');
  const cur = tab.mem.get(tab.actor, tab.factId);
  const t = tabooize(tab.mem, tab.actor, tab.factId, cur.fact.version);
  assert.equal(t.ok, true);
  mine = groupedEdges(tab.relStore, tab.actor);
  assert.equal(mine.filter((e) => e.status === 'suppressed').length, 2, '转禁忌同样抑制关系');
  assert.equal(personEntities(mine, tab.actor).length, 0);
  // 无关事实删除不误伤关系
  const other = mk('other');
  const runFact = other.mem.save(other.actor, { text: '我喜欢跑步', scope: 'global', version: 0 });
  other.mem.removeForce(other.actor, runFact.fact.factId);
  assert.equal(groupedEdges(other.relStore, other.actor).filter((e) => e.status === 'suppressed').length, 0);
});

test('夜间维护：maintain 到期收口 + 同类唯一配偶称谓去重（active→ended/superseded）', () => {
  const filePath = path.join(dir, 'maintain-relations.json');
  const actor = 'u-maintain';
  const base = { actor, from: '我', kind: 'fact', depth: 'core', strength: 1, origin: 'model', status: 'active', validTo: null };
  const edges = [
    { ...base, id: 'rel-expiring', to: '老同事', depth: 'peripheral', label: '同事', validFrom: 1000, createdAt: 1000, updatedAt: 1000, validTo: 5000 },
    { ...base, id: 'rel-spouse-a', to: '王丽', label: '老婆', validFrom: 1000, createdAt: 1000, updatedAt: 1000 },
    { ...base, id: 'rel-spouse-b', to: '李婷', label: '媳妇', origin: 'rule', validFrom: 2000, createdAt: 2000, updatedAt: 2000 },
  ];
  fs.writeFileSync(filePath, JSON.stringify({ version: 1, edges }));
  const s = createRelationStore({ filePath });
  const r = s.maintain(actor, { at: 9000 });
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  assert.equal(r.ended, 1);
  assert.equal(r.superseded, 1);
  const mine = groupedEdges(s, actor);
  assert.equal(mine.find((e) => e.id === 'rel-expiring').status, 'ended');
  assert.equal(mine.find((e) => e.id === 'rel-expiring').endedReason, 'expired');
  assert.equal(mine.find((e) => e.id === 'rel-spouse-a').status, 'superseded', '旧配偶（updatedAt 更早）被去重');
  assert.equal(mine.find((e) => e.id === 'rel-spouse-a').supersededBy, 'rel-spouse-b');
  assert.equal(mine.find((e) => e.id === 'rel-spouse-b').status, 'active');
  // 无变化时不写盘（夜间维护不该为了空对账刷新文件 mtime）
  const again = s.maintain(actor, { at: 9000 });
  assert.equal(again.changed, false);
});

test('夜间维护入口接线：scheduleNightlyReflection 顺带把到期关系收口（ended）', () => {
  const actor = 'u-nightly';
  const relPath = path.join(dir, 'nightly-relations.json');
  process.env.TOMORROW_RELATIONS_PATH = relPath;
  process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'nightly-memory.json');
  const rel = createRelationStore({ filePath: relPath });
  const edge = rel.upsert(actor, { from: '我', to: '老同事', kind: 'fact', depth: 'peripheral', label: '同事', origin: 'model', validTo: 1000 }).edge;
  // 用本地时间构造 23:30（夜间窗 22:00–05:59），避免用带时区的字符串在 CI/不同 TZ 下落到 morning。
  const nightNow = new Date(2026, 11, 9, 23, 30, 0, 0).getTime();
  const result = scheduleNightlyReflection({ actor, now: nightNow });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.window, 'night');
  const after = groupedEdges(rel, actor).find((e) => e.id === edge.id);
  assert.equal(after.status, 'ended');
  assert.equal(after.endedReason, 'expired');
});
