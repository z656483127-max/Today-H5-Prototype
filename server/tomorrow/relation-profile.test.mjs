// P1-F 关系人画像（只读聚合）：按人聚合 other facts、别名/多人、排除禁忌/失效/敏感/屏蔽、owner 隔离、有界、API 会话保护、小账号 ensureSummary 退避。
// 隔离：临时目录（不读写生产 STORE_DATA_DIR）；REAL_MODEL_ENABLED=0，不联网、不调真模型。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relation-profile-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_RELATIONS_PATH = path.join(dir, 'relations.json');
process.env.TOMORROW_SUPPRESSION_PATH = path.join(dir, 'suppression-rules.json');
process.env.TOMORROW_STORE_MEMORY = 'json';
process.env.TOMORROW_MEMORY_SUMMARY = '1';
process.env.REAL_MODEL_ENABLED = '0';
delete process.env.DEEPSEEK_API_KEY;

const routeURL = new URL('../../app/api/tomorrow/memory/relations/profile/route.js', import.meta.url).href;

const { buildRelationProfile, relationProfileFor, RELATION_PROFILE_LIMITS, RELATION_PROFILE_OBJECT } =
  await import('./application/relationProfile.js');
const { createMemoryStore } = await import('./memory.js');
const { createRelationStore } = await import('./relationGraph.js');
const { createSuppressionStore } = await import('./suppression.js');
const { GET: profileGET } = await import(routeURL);
const { ensureSummary, summaryJob, readSummary } = await import('./memory/summaryService.js');
const { residentOf } = await import('./memory/tier.js');
const { buildInjection } = await import('./memory/inject.js');

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });

const NOW = Date.parse('2026-12-14T00:00:00.000Z');
// 带匹配正文的显式 normal 标签（生产里是模型标注；这里按 isSensitiveMemory 的同一口径构造）。
const sens = (text, label = 'normal') => ({ sensitivity: label, sensitivityText: text });
const otherFact = (id, text, extra = {}) => ({
  factId: id, actor: 'pure', text, scope: 'global', subject: 'other', certainty: 'stated', type: 'fact',
  topic: '家人朋友', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  ...sens(text), ...extra,
});
const wangli = { name: '王丽', aliases: ['老婆', '妻子', '媳妇', '爱人'], labels: ['老婆'], depth: 'core', status: 'active', statusText: '' };
const zhangzong = { name: '张总', aliases: ['客户'], labels: ['客户'], depth: 'peripheral', status: 'active', statusText: '' };
const unlabeledOther = (id, text, extra = {}) => {
  const f = otherFact(id, text, extra);
  delete f.sensitivity; delete f.sensitivityText;
  return f;
};

test('P1-F 聚合：别名/本名归同一人，一条多人分别进组；self/agent 不进；泛称别名不拿来匹配', () => {
  const facts = [
    otherFact('f1', '我老婆王丽喜欢郁金香', { updatedAt: '2026-12-10T00:00:00.000Z' }),
    otherFact('f2', '王丽和张总下周三一起开会', { certainty: 'confirmed', topic: '工作', updatedAt: '2026-12-12T00:00:00.000Z' }),
    otherFact('f5', '张总喜欢喝乌龙茶', { topic: '饮食', updatedAt: '2026-12-09T00:00:00.000Z' }),
    otherFact('f6', '我有个客户姓李，也喜欢喝茶', { topic: '工作', updatedAt: '2026-12-08T00:00:00.000Z' }),
    otherFact('f7', '我媳妇喜欢吃辣', { topic: '饮食', updatedAt: '2026-12-11T00:00:00.000Z' }),
    { ...otherFact('s1', '我自己的偏好：我喜欢喝茶'), subject: 'self' },
    { ...otherFact('a1', '我答应过帮王丽订花'), subject: 'agent' },
  ];
  const r = buildRelationProfile({ facts, persons: [wangli, zhangzong], now: NOW });
  assert.equal(r.object, RELATION_PROFILE_OBJECT);
  const names = r.people.map((p) => p.name).sort();
  assert.deepEqual(names, ['张总', '王丽']);
  const w = r.people.find((p) => p.name === '王丽');
  const z = r.people.find((p) => p.name === '张总');
  // 王丽：f1（本名+老婆）、f2（王丽）、f7（媳妇别名）= 3；张总：f2（多人共享）、f5 = 2。
  assert.equal(w.count, 3);
  assert.deepEqual(w.facts.map((f) => f.factId), ['f2', 'f7', 'f1'], '按最近时间倒序');
  assert.equal(w.relation, '老婆');
  assert.deepEqual(w.relations, ['老婆']);
  assert.deepEqual(w.aliases, ['老婆', '妻子', '媳妇', '爱人']);
  assert.equal(w.depth, 'core');
  assert.equal(w.latestAt, '2026-12-12T00:00:00.000Z');
  assert.deepEqual(w.topics, ['工作', '饮食', '家人朋友']);
  assert.equal(z.count, 2);
  assert.deepEqual(z.facts.map((f) => f.factId), ['f2', 'f5']);
  assert.equal(z.relation, '客户');
  assert.equal(z.depth, 'peripheral');
  // 泛称「客户」只展示、不匹配：f6 不能被错归到张总；未归属落 unlinked。
  assert.deepEqual(r.unlinked.facts.map((f) => f.factId), ['f6']);
  assert.equal(r.unlinked.count, 1);
  // self / agent 事实即使提到同一人也绝不出现。
  const dump = JSON.stringify(r);
  assert.ok(!dump.includes('我自己的偏好'));
  assert.ok(!dump.includes('我答应过帮王丽订花'));
  assert.equal(r.counts.otherFacts, 5);
  assert.equal(r.counts.eligible, 5);
  assert.equal(r.counts.linkedFacts, 4, 'f1/f2/f5/f7 至少归一人；f2 多归属只计一次');
  assert.equal(r.counts.attributedFacts, 5, '各人物 count 之和（f2 被王丽/张总各计一次）');
  assert.equal(r.counts.factsShown, 5);
  assert.equal(r.counts.factsOmitted, 0);
  assert.equal(r.unlinked.facts[0].text, '我有个客户姓李，也喜欢喝茶');
});

test('P1-F 排除：taboo/denied/inferred/expired/敏感标签/未标注他人隐私/屏蔽规则，且排除正文零泄漏', () => {
  const now = NOW;
  const facts = [
    otherFact('ok', '王丽的生日是五月六号'),
    otherFact('expired', '王丽去年喜欢蓝色', { expiresAt: now - 1 }),
    // supersede/删除后的失效事实在存储里表现为 expiresAt=当时（见 memory.js supersedeByStatement），同样排除。
    otherFact('expired2', '王丽已经失效的旧说法', { expiresAt: now - 1000 }),
    otherFact('superseded', '王丽被新说法取代的旧条目', { supersededBy: 'fact-new' }),
    otherFact('taboo', '王丽相关禁忌主题', { type: 'taboo' }),
    otherFact('denied', '王丽没有去过杭州', { certainty: 'denied' }),
    otherFact('inferred', '王丽可能喜欢玫瑰', { certainty: 'inferred' }),
    otherFact('sens1', '王丽的健康情况是秘密', sens('王丽的健康情况是秘密', 'others')),
    otherFact('sens2', '正文改过但标签还是旧的', { sensitivity: 'normal', sensitivityText: '旧正文' }),
    unlabeledOther('sens3', '没有敏感标签的王丽旧数据'),
    otherFact('suppressed', '王丽工作很忙', { topic: '工作' }),
    { ...otherFact('self', '王丽是我老婆'), subject: 'self' },
    { ...otherFact('agent', '我帮王丽订过花'), subject: 'agent' },
  ];
  const rules = [{ id: 'r1', actor: 'pure', scope: 'theme', topic: '工作', reason: '别再提工作', createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 60e3).toISOString(), revokedAt: null }];
  const r = buildRelationProfile({ facts, persons: [wangli], suppressionRules: rules, now });
  assert.equal(r.people.length, 1);
  assert.equal(r.people[0].name, '王丽');
  assert.equal(r.people[0].count, 1);
  assert.deepEqual(r.people[0].facts.map((f) => f.factId), ['ok']);
  assert.equal(r.people[0].facts[0].text, '王丽的生日是五月六号');
  assert.deepEqual(r.counts.excluded, { taboo: 1, denied: 1, inferred: 1, expired: 3, suppressed: 1, sensitive: 3, invalid: 0 });
  assert.equal(r.counts.otherFacts, 11);
  assert.equal(r.counts.eligible, 1);
  assert.equal(r.counts.unlinkedFacts, 0);
  assert.equal(r.unlinked.facts.length, 0);
  const out = JSON.stringify(r);
  for (const bad of ['去年喜欢蓝色', '已经失效的旧说法', '被新说法取代的旧条目', '相关禁忌主题', '没有去过杭州', '可能喜欢玫瑰', '健康情况是秘密', '正文改过但标签还是旧的', '没有敏感标签的王丽旧数据', '王丽工作很忙', '王丽是我老婆', '我帮王丽订过花']) {
    assert.ok(!out.includes(bad), '排除项不得出现在响应里：' + bad);
  }
  // 已过期/已撤回的屏蔽规则不再挡事实。
  const staleRules = [
    { ...rules[0], expiresAt: new Date(now - 1).toISOString() },
    { ...rules[0], id: 'r2', revokedAt: new Date(now - 2).toISOString(), expiresAt: new Date(now + 60e3).toISOString() },
  ];
  assert.equal(buildRelationProfile({ facts: [otherFact('w', '王丽工作很忙', { topic: '工作' })], persons: [wangli], suppressionRules: staleRules, now }).people[0].count, 1);
  // global 无 topic = 全挡；revoked 规则不挡。
  assert.equal(buildRelationProfile({ facts: [otherFact('g', '王丽喜欢猫')], persons: [wangli], suppressionRules: [{ scope: 'global', topic: null, reason: 'x', expiresAt: new Date(now + 60e3).toISOString(), revokedAt: null }], now }).counts.eligible, 0);
});

test('P1-F 有界：≤20 人 / 每人 ≤8 条 / 每段 ≤200 字 / 别名与主题有上限 / unlinked 有界，超出只计数', () => {
  const L = RELATION_PROFILE_LIMITS;
  const persons = [];
  const facts = [];
  // 超量人物 A：12 条事实，首条超长（>200 字）+ 12 个别名；应保留 8 条、count=12、omitted=4。
  const longText = '王丽' + '很长的细节'.repeat(80);
  persons.push({ name: '王丽', aliases: ['老婆', ...Array.from({ length: 12 }, (_, i) => '别名' + i)], labels: ['老婆'], depth: 'core', status: 'active', statusText: '' });
  for (let i = 0; i < 12; i += 1) {
    const text = i === 0 ? longText : '王丽的第' + i + '条事实';
    facts.push(otherFact('a' + i, text, { updatedAt: new Date(NOW - i * 1000).toISOString(), topic: '主题' + i }));
  }
  // 25 个各 1 条事实的人物 → 连同王丽共 26 组，只能返回 20 人。
  for (let i = 0; i < 25; i += 1) {
    const name = '人物' + String(i).padStart(2, '0');
    persons.push({ name, aliases: [], labels: [], depth: 'peripheral', status: 'active', statusText: '' });
    facts.push(otherFact('p' + i, name + '的事实', { updatedAt: new Date(NOW - (i + 5) * 1000).toISOString() }));
  }
  // 12 条未归属（不提到任何图谱人物）→ 只返回 8 条。
  for (let i = 0; i < 12; i += 1) facts.push(otherFact('u' + i, '没有提任何图谱人物的第' + i + '条' + '字'.repeat(220), { updatedAt: new Date(NOW - (i + 30) * 1000).toISOString() }));
  // 超长人名/别名截断（不参与匹配的键不受影响）。
  persons.push({ name: '超长名字'.repeat(20), aliases: ['很长的别名'.repeat(20)], labels: [], depth: 'stranger', status: 'active', statusText: '' });
  facts.push(otherFact('longname', '超长名字'.repeat(20) + '的说明', { updatedAt: new Date(NOW).toISOString() }));

  const r = buildRelationProfile({ facts, persons, now: NOW });
  assert.equal(r.people.length, L.people);
  assert.equal(r.counts.peopleWithFacts, 27);
  assert.equal(r.counts.peopleOmitted, 7);
  const a = r.people.find((p) => p.name === '王丽');
  assert.ok(a, 'count 最多的人必须在截断后保留');
  assert.equal(a.count, 12);
  assert.equal(a.facts.length, L.factsPerPerson);
  assert.equal(a.omitted, 4);
  assert.equal(a.aliases.length, L.aliasesPerPerson);
  assert.ok(a.aliases.every((x) => Array.from(x).length <= L.aliasChars));
  assert.ok(a.topics.length <= L.topicsPerPerson);
  assert.ok(a.facts.every((f) => Array.from(f.text).length <= L.textChars));
  assert.equal(Array.from(a.facts[0].text).length, L.textChars);
  assert.ok(a.facts[0].text.endsWith('…'), '超长正文截断并带省略号');
  // 所有人都有界。
  assert.ok(r.people.every((p) => p.facts.length <= L.factsPerPerson && p.count >= p.facts.length));
  assert.ok(r.people.every((p) => Array.from(p.name).length <= L.nameChars && p.aliases.length <= L.aliasesPerPerson));
  assert.ok(r.people.every((p) => p.topics.every((t) => Array.from(t).length <= L.topicChars)));
  assert.ok(r.people.every((p) => p.facts.every((f) => Array.from(f.text).length <= L.textChars)));
  // unlinked 有界。
  assert.equal(r.unlinked.count, 12);
  assert.equal(r.unlinked.facts.length, L.unlinkedFacts);
  assert.equal(r.unlinked.omitted, 4);
  assert.ok(r.unlinked.facts.every((f) => Array.from(f.text).length <= L.textChars));
  // 账目闭合。
  assert.equal(r.counts.attributedFacts, 12 + 25 + 1);
  assert.equal(r.counts.linkedFacts, 12 + 25 + 1);
  assert.equal(r.counts.unlinkedFacts, 12);
  assert.equal(r.counts.eligible, 12 + 25 + 1 + 12);
  assert.equal(r.counts.factsShown, r.people.reduce((n, p) => n + p.facts.length, 0));
  assert.equal(r.counts.factsOmitted, r.counts.attributedFacts - r.counts.factsShown);
  // 超长人名/别名被截断，不会原样漏出。
  const longPerson = r.people.find((p) => p.name.startsWith('超长名字'));
  assert.ok(longPerson, '最新一条的超长人名人物应在 20 人截断内');
  assert.ok(Array.from(longPerson.name).length <= L.nameChars);
  assert.ok(longPerson.aliases.every((x) => Array.from(x).length <= L.aliasChars));
  assert.ok(!JSON.stringify(r.people).includes('"name":"' + '超长名字'.repeat(20)));
  assert.ok(!JSON.stringify(r.people).includes('很长的别名'.repeat(20)));
});

// 直接写一份最小 memory.json fixture（save() 不落 sensitivity 标签；生产里这些标签由记忆管家标注）。
function seedMemory(filePath, rows) {
  const facts = rows.map((row, i) => {
    const text = row.text;
    return {
      factId: row.factId || 'fact-' + i, actor: row.actor, text, scope: 'global', theme: null, taskId: null,
      subject: row.subject || 'other', certainty: row.certainty || 'confirmed', type: row.type || 'fact',
      version: 1, createdAt: row.createdAt || '2026-12-09T00:00:00.000Z', updatedAt: row.updatedAt || '2026-12-09T00:00:00.000Z',
      ...(row.sensitivity === 'unlabeled' ? {} : sens(text, row.sensitivity || 'normal')),
      ...(row.topic ? { topic: row.topic } : {}), ...(row.expiresAt != null ? { expiresAt: row.expiresAt } : {}),
      ...(row.taskId ? { taskId: row.taskId } : {}),
    };
  });
  fs.writeFileSync(filePath, JSON.stringify({ version: 1, facts, profiles: [] }));
}

test('P1-F owner 隔离：只读自己的事实/关系图；同名人物也不串号；空 actor 拒绝', () => {
  const memFile = path.join(dir, 'iso-memory.json');
  const relFile = path.join(dir, 'iso-relations.json');
  const A = 'iso-owner-a';
  const B = 'iso-owner-b';
  seedMemory(memFile, [
    { actor: A, text: '王丽是A的妻子，喜欢百合', topic: '家人朋友' },
    { actor: B, text: '王丽是B的妻子，喜欢玫瑰', topic: '家人朋友' },
    { actor: A, text: 'A的秘密朋友叫阿丽', topic: '家人朋友', sensitivity: 'others' },
  ]);
  const rel = createRelationStore({ filePath: relFile });
  assert.equal(rel.upsert(A, { from: '我', to: '王丽', kind: 'fact', depth: 'core', label: '老婆' }).ok, true);
  assert.equal(rel.upsert(B, { from: '我', to: '王丽', kind: 'fact', depth: 'core', label: '妻子' }).ok, true);
  assert.equal(rel.upsert(A, { from: '我', to: '阿丽', kind: 'fact', depth: 'core', label: '朋友' }).ok, true);
  const store = createMemoryStore({ filePath: memFile, fts: false, mode: 'json' });

  const ra = relationProfileFor(A, { store, relationStore: rel, suppressionRules: [], now: NOW });
  const rb = relationProfileFor(B, { store, relationStore: rel, suppressionRules: [], now: NOW });
  assert.equal(ra.ok, true); assert.equal(rb.ok, true);
  assert.deepEqual(ra.people.map((p) => p.name), ['王丽']);
  assert.equal(ra.people[0].count, 1);
  assert.deepEqual(ra.people[0].facts.map((f) => f.text), ['王丽是A的妻子，喜欢百合']);
  assert.equal(ra.people[0].relation, '老婆');
  assert.equal(ra.counts.otherFacts, 2, 'A 只有自己的 2 条 other；B 的那条绝不混入');
  const dumpA = JSON.stringify(ra);
  assert.ok(!dumpA.includes('B的妻子') && !dumpA.includes('喜欢玫瑰') && !dumpA.includes('小美'));
  assert.deepEqual(rb.people.map((p) => p.name), ['王丽']);
  assert.deepEqual(rb.people[0].facts.map((f) => f.text), ['王丽是B的妻子，喜欢玫瑰']);
  assert.equal(rb.counts.otherFacts, 1);
  const dumpB = JSON.stringify(rb);
  assert.ok(!dumpB.includes('A的妻子') && !dumpB.includes('喜欢百合') && !dumpB.includes('阿丽'));
  // 空 actor：不读任何东西，直接拒绝。
  assert.deepEqual(relationProfileFor('', { store, relationStore: rel, suppressionRules: [] }), { ok: false, code: 'invalid_input', message: 'actor required' });
});

test('P1-F 屏蔽规则接线：theme 规则命中 topic/正文时该条不返回（真实 suppression store）', () => {
  const memFile = path.join(dir, 'sup-memory.json');
  const relFile = path.join(dir, 'sup-relations.json');
  const supFile = path.join(dir, 'sup-rules.json');
  const actor = 'sup-owner';
  seedMemory(memFile, [
    { actor, text: '王丽工作很忙', topic: '工作' },
    { actor, text: '王丽喜欢百合', topic: '家人朋友' },
  ]);
  const rel = createRelationStore({ filePath: relFile });
  rel.upsert(actor, { from: '我', to: '王丽', kind: 'fact', depth: 'core', label: '老婆' });
  const sup = createSuppressionStore({ filePath: supFile });
  const created = sup.create({ id: 'sup-p1f', actor, scope: 'theme', topic: '工作', reason: '别再提工作', ttlMs: 60e3 });
  assert.equal(created.ok, true);
  const store = createMemoryStore({ filePath: memFile, fts: false, mode: 'json' });
  const r = relationProfileFor(actor, { store, relationStore: rel, suppressionStore: sup, now: Date.now() });
  assert.equal(r.ok, true);
  assert.equal(r.people.length, 1);
  assert.equal(r.people[0].count, 1);
  assert.deepEqual(r.people[0].facts.map((f) => f.text), ['王丽喜欢百合']);
  assert.equal(r.counts.excluded.suppressed, 1);
  assert.ok(!JSON.stringify(r).includes('王丽工作很忙'));
});

test('P1-F 只读 API：GET 只认 session actor（忽略 query 里的 owner）；未登录 401/403 原样透传；存储失败 503 统一信封', async () => {
  const payload = { ok: true, object: 'memoryRelationProfile', people: [{ name: '王丽', count: 1, facts: [] }], counts: { people: 1 } };
  let seenActor = null;
  let readCalls = 0;
  const okSession = () => ({ ok: true, actor: 'session-owner', headers: { 'Cache-Control': 'private, no-store', Vary: 'x-p5-session' } });
  const res = profileGET(
    new Request('http://test.local/api/tomorrow/memory/relations/profile?actor=attacker&owner=other', { method: 'GET' }),
    {},
    { ownerSession: okSession, relationProfile: (actor) => { seenActor = actor; readCalls += 1; return payload; } },
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.equal(seenActor, 'session-owner', 'actor 只从 session 取，query 里的 actor/owner 无效');
  assert.equal(readCalls, 1);
  const body = await res.json();
  assert.equal(body.object, 'memoryRelationProfile');
  assert.equal(body.ok, undefined, '成功响应不暴露内部 ok 标记');
  assert.deepEqual(body.people, payload.people);

  let deniedCalls = 0;
  const denied = profileGET(new Request('http://test.local/api/tomorrow/memory/relations/profile'), {}, {
    ownerSession: () => ({ ok: false, response: Response.json({ object: 'error', code: 'demo.unauthorized', message: '未登录' }, { status: 401 }) }),
    relationProfile: () => { deniedCalls += 1; return payload; },
  });
  assert.equal(denied.status, 401);
  assert.equal((await denied.json()).code, 'demo.unauthorized');
  assert.equal(deniedCalls, 0, '未登录不得读数据');

  const failed = profileGET(new Request('http://test.local/api/tomorrow/memory/relations/profile'), {}, {
    ownerSession: okSession,
    relationProfile: () => ({ ok: false, code: 'storage_error', message: '关系画像读取失败，请重试' }),
  });
  assert.equal(failed.status, 503);
  const err = await failed.json();
  assert.deepEqual(err, { object: 'error', code: 'demo.storage_error', message: '关系画像读取失败，请重试' });
  assert.equal(failed.headers.get('cache-control'), 'private, no-store');

  const threw = profileGET(new Request('http://test.local/api/tomorrow/memory/relations/profile'), {}, {
    ownerSession: okSession,
    relationProfile: () => { throw new Error('boom'); },
  });
  assert.equal(threw.status, 503);
  assert.equal((await threw.json()).code, 'demo.storage_error');
});

test('P1-F 小账号 ensured：无 summary、无模型时 ensureSummary 退避不报错、不写画像，回退仅逐条常驻（≤12）', async () => {
  const actor = 'small-account-p1f';
  const mem = createMemoryStore({ filePath: process.env.TOMORROW_MEMORY_PATH, fts: false, mode: 'json' });
  const texts = ['我喜欢喝美式不加糖', '我住在杭州西湖区', '我每天早上七点起床', '我养了一只橘猫叫豆丁', '我对花生过敏'];
  for (const text of texts) {
    const saved = mem.save(actor, { text, scope: 'global', certainty: 'stated', source: 'p1f-test' });
    assert.equal(saved.ok, true, JSON.stringify(saved));
  }
  const before = readSummary(actor);
  assert.equal(before.state, 'none');
  assert.equal(before.sources, texts.length);

  const first = ensureSummary(actor);
  assert.equal(first.state, 'none');
  assert.equal(first.updating, true, '应尝试后台重写（由内核 memory.profile 作业执行）');
  const job = summaryJob(actor);
  assert.ok(job, '应有 inflight 作业');
  const result = await job;
  assert.equal(result.ok, true);
  assert.equal(result.skipped, 'model_not_enabled', 'REAL_MODEL_ENABLED=0 时走 mock，不按成功写画像');

  const after = readSummary(actor);
  assert.equal(after.state, 'none');
  assert.equal(after.sources, texts.length);
  const snap = createMemoryStore({ filePath: process.env.TOMORROW_MEMORY_PATH, fts: false, mode: 'json' }).profileSnapshot(actor);
  assert.equal(snap.ok, true);
  assert.ok(!snap.state.profiles.some((p) => p.kind === 'memorySummary'), '不写 memory-summary 画像');
  assert.equal(snap.state.facts.length, texts.length);

  // 失败退避：10 分钟内再调不再标 updating、不重复触发；仍无画像可用。
  const second = ensureSummary(actor);
  assert.equal(second.updating, undefined);
  assert.equal(second.state, 'none');

  // 回退：无 summary → 逐条常驻（5 条全部 resident），不进画像段。
  const residents = residentOf(snap.state.facts);
  assert.equal(residents.length, texts.length);
  assert.ok(residents.length <= 12);
  assert.ok(residents.every((f) => f.subject === 'self'));
  const inj = buildInjection({ residents, profile: null, userName: '小号', agentName: 'Tomorrow' });
  assert.equal(inj.stats.profileInline, false);
  assert.equal(inj.stats.residentCount, texts.length);
  assert.match(inj.head, /【关于你】/);
  assert.ok(!inj.head.includes('【我对你的了解】'));
  for (const text of texts) assert.ok(inj.head.includes(text), '退避后逐条常驻仍能带上本人事实：' + text);
});
