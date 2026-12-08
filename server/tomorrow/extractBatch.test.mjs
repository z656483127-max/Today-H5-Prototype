// P1 消费面 A1（2026-12-05）：批量记忆确认接口测试。
// 覆盖：混合成功/失败逐项回执、跨 owner 拒绝、版本（at）冲突、重试幂等（已处理不重复写）、
//       存储损坏 fail-closed（字节保全）、批形状校验、GET ?limit 扩容。
// 隔离：临时目录（STORE_DATA_DIR/TOMORROW_EXTRACT_PATH），直调 route handler（registerHooks 映射 @ 与 next/server），
//       不启服务、不联网；记忆写入走与 POST /api/tomorrow/memory 相同的 ownerMemory.save 路径。
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extract-batch-test-'));
const storeDir = path.join(dir, 'store');
fs.mkdirSync(storeDir, { recursive: true });
const file = path.join(dir, 'pending.json');
const actor = 'batch-owner';
const other = 'intruder-owner';
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: storeDir,
  LEGACY_STORE_DIR: dir,
  TOMORROW_EXTRACT_PATH: file,
  P5_SESSION_SECRET: 'isolated-test-secret',
  TOMORROW_DEMO_ACTOR: actor,
  TOMORROW_AUTHN_ENABLED: '0',
  TOMORROW_EXTRACT_MODEL: '0',
});

const root = fileURLToPath(new URL('../../', import.meta.url));
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'next/server') return next('next/server.js', context);
  if (specifier.startsWith('@/')) {
    const base = path.join(root, specifier.slice(2));
    for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
    return { url: pathToFileURL(base).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
after(() => { hooks.deregister(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* sqlite 句柄未释放时留待系统清理 */ } });

const { addPending, listPending, clearPending } = await import('./extractStore.js');
const route = await import('../../app/api/tomorrow/extract/route.js');
const { issueSession } = await import('../p5/auth.js');
const { ownerMemory } = await import('./application/memory.js');

const headersFor = (name) => ({ 'x-p5-session': issueSession(name), 'content-type': 'application/json' });
const patchReq = (name, body) => new Request('http://local/api/tomorrow/extract', { method: 'PATCH', headers: headersFor(name), body: JSON.stringify(body) });
const callPatch = async (name, body) => {
  const res = await route.PATCH(patchReq(name, body));
  return { status: res.status, json: await res.json() };
};
const callGet = async (name, url = 'http://local/api/tomorrow/extract') => {
  const res = await route.GET(new Request(url, { headers: { 'x-p5-session': issueSession(name) } }));
  return { status: res.status, json: await res.json() };
};
const memoryTexts = (name) => ownerMemory(name).list({ scope: 'global' }).items.map((f) => f.text);
const pendingByText = (name) => Object.fromEntries(listPending(name).map((p) => [p.text, p]));
const fact = (text) => ({ text, scope: 'global', subject: 'self', type: 'fact' });

test('批量 PATCH：混合成功/失败逐项回执；跨 owner/版本冲突/无效项拒绝；成功项落库或移除', async () => {
  addPending(actor, [fact('记住：批量确认甲'), fact('记住：批量不对乙'), fact('记住：版本冲突丙')]);
  const mine = pendingByText(actor);
  const ackId = mine['记住：批量确认甲'].id;
  const ackAt = mine['记住：批量确认甲'].at;
  const rejectId = mine['记住：批量不对乙'].id;
  const versionId = mine['记住：版本冲突丙'].id;
  addPending(other, [fact('记住：别人的候选')]);
  const foreignId = pendingByText(other)['记住：别人的候选'].id;

  const { status, json } = await callPatch(actor, { batch: [
    { id: ackId, decision: 'ack', at: ackAt },
    { id: rejectId, decision: 'reject', at: mine['记住：批量不对乙'].at },
    { id: versionId, decision: 'ack', at: '2000-01-01T00:00:00.000Z' },
    { id: foreignId, decision: 'ack' },
    { id: 'ex-nonexistent', decision: 'reject' },
    { id: 42, decision: 'ack' },
    { id: 'ex-bad-decision', decision: 'maybe' },
  ] });

  assert.equal(status, 200);
  assert.equal(json.object, 'extract-batch');
  const byId = Object.fromEntries(json.results.map((r) => [r.id, r]));
  assert.equal(json.results.length, 7);

  // ack 成功：写记忆 + 移出候选
  assert.equal(byId[ackId].ok, true);
  assert.equal(byId[ackId].status, 'done');
  assert.equal(byId[ackId].saved, 'fact');
  // reject 成功：移出候选
  assert.equal(byId[rejectId].ok, true);
  assert.equal(byId[rejectId].status, 'done');
  // 版本冲突：拒绝且保留
  assert.equal(byId[versionId].ok, false);
  assert.equal(byId[versionId].code, 'extract.version_mismatch');
  // 跨 owner：拒绝且不落库
  assert.equal(byId[foreignId].ok, false);
  assert.equal(byId[foreignId].code, 'extract.owner_mismatch');
  // 不存在的 id：幂等成功（已处理/不存在），不重复写
  assert.equal(byId['ex-nonexistent'].ok, true);
  assert.equal(byId['ex-nonexistent'].status, 'already');
  // 无效项：逐项回执失败（id 非法 → 回执 id 为 null），不影响其他项
  const invalidIdRow = json.results.find((r) => r.id === null && r.decision === 'ack');
  assert.equal(invalidIdRow.ok, false);
  assert.equal(invalidIdRow.code, 'demo.invalid_input');
  assert.equal(byId['ex-bad-decision'].ok, false);
  assert.equal(byId['ex-bad-decision'].code, 'demo.invalid_input');

  assert.deepEqual(json.summary, { requested: 7, ok: 3, failed: 4, acked: 1, rejected: 1, already: 1 });

  // 落库/保留状态核验
  assert.ok(memoryTexts(actor).includes('记住：批量确认甲'));
  assert.equal(listPending(actor).some((p) => p.text === '记住：批量不对乙'), false);
  assert.equal(listPending(actor).some((p) => p.text === '记住：版本冲突丙'), true);
  assert.equal(listPending(other).some((p) => p.text === '记住：别人的候选'), true);
  assert.equal(memoryTexts(other).includes('记住：别人的候选'), false);

  clearPending(actor); clearPending(other);
});

test('重试幂等：已处理的 ack/reject 重试返回 already 且不重复写；半完成状态重试只补移出', async () => {
  addPending(actor, [fact('记住：幂等确认丁'), fact('记住：幂等不对戊'), fact('记住：部分失败己')]);
  const mine = pendingByText(actor);
  const ackId = mine['记住：幂等确认丁'].id;
  const rejectId = mine['记住：幂等不对戊'].id;
  const partialId = mine['记住：部分失败己'].id;

  // 第一次：全部处理
  const first = await callPatch(actor, { batch: [{ id: ackId, decision: 'ack' }, { id: rejectId, decision: 'reject' }] });
  assert.equal(first.status, 200);
  assert.equal(first.json.summary.ok, 2);
  assert.equal(memoryTexts(actor).filter((t) => t === '记住：幂等确认丁').length, 1);

  // 重试同一批：already，不再写入、不报错
  const retry = await callPatch(actor, { batch: [{ id: ackId, decision: 'ack' }, { id: rejectId, decision: 'reject' }] });
  assert.equal(retry.status, 200);
  assert.equal(retry.json.summary.ok, 2);
  assert.equal(retry.json.summary.already, 2);
  assert.equal(memoryTexts(actor).filter((t) => t === '记住：幂等确认丁').length, 1);

  // 模拟半完成状态：第 1 步（写记忆）已成功、候选仍在队列（第 2 步失败后的现场）
  const pre = ownerMemory(actor).save(undefined, {
    text: '记住：部分失败己', scope: 'global', subject: 'self', certainty: 'confirmed', source: '对话抽取 · 你确认的',
  }, true);
  assert.equal(pre.ok, true);
  assert.equal(listPending(actor).some((p) => p.id === partialId), true);

  // 重试批量 ack：记忆按同文去重（duplicate），只补移出候选，不产生第二条记忆
  const fix = await callPatch(actor, { batch: [{ id: partialId, decision: 'ack' }] });
  assert.equal(fix.status, 200);
  assert.equal(fix.json.results[0].ok, true);
  assert.equal(fix.json.results[0].saved, 'duplicate');
  assert.equal(listPending(actor).some((p) => p.id === partialId), false);
  assert.equal(memoryTexts(actor).filter((t) => t === '记住：部分失败己').length, 1);

  clearPending(actor);
});

test('跨 owner 拒绝：别人的候选 ack/reject 都逐项拒绝，队列与记忆均不受影响', async () => {
  addPending(actor, [fact('记住：隔离候选庚')]);
  const victimId = pendingByText(actor)['记住：隔离候选庚'].id;

  // M0 单 owner 边界：路由层只放行 TOMORROW_DEMO_ACTOR。模拟侵入者请求时临时切换预期 owner，
  // 会话 actor 与候选 owner 不同 → 逐项 owner_mismatch。结束后恢复。
  const previous = process.env.TOMORROW_DEMO_ACTOR;
  process.env.TOMORROW_DEMO_ACTOR = other;
  try {
    const ackTry = await callPatch(other, { batch: [{ id: victimId, decision: 'ack' }] });
    assert.equal(ackTry.status, 200);
    assert.equal(ackTry.json.results[0].ok, false);
    assert.equal(ackTry.json.results[0].code, 'extract.owner_mismatch');

    const rejectTry = await callPatch(other, { batch: [{ id: victimId, decision: 'reject' }] });
    assert.equal(rejectTry.status, 200);
    assert.equal(rejectTry.json.results[0].ok, false);
    assert.equal(rejectTry.json.results[0].code, 'extract.owner_mismatch');
  } finally {
    process.env.TOMORROW_DEMO_ACTOR = previous;
  }

  assert.equal(listPending(actor).some((p) => p.id === victimId), true);
  assert.equal(memoryTexts(other).includes('记住：隔离候选庚'), false);

  clearPending(actor);
});

test('批量失败口径：批形状非法 400；队列文件损坏 503 且字节保全，修复后恢复', async () => {
  for (const bad of [{}, { batch: [] }, { batch: 'x' }, { batch: Array.from({ length: 101 }, (_, i) => ({ id: 'ex-' + i, decision: 'ack' })) }]) {
    const r = await callPatch(actor, bad);
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'demo.invalid_input');
  }
  const noBody = await callPatch(actor, { id: 'x' });
  assert.equal(noBody.status, 200);
  assert.equal(noBody.json.object, 'extract-removed');

  // 损坏现场：批量 PATCH 同样 fail-closed（与单条/GET/POST 同口径）
  addPending(actor, [fact('记住：损坏备份辛')]);
  const backup = fs.readFileSync(file);
  for (const raw of ['{', '{"version":3,"pending":[]}', '{"version":1,"pending":[null]}']) {
    fs.writeFileSync(file, raw);
    const r = await callPatch(actor, { batch: [{ id: 'ex-1', decision: 'ack' }] });
    assert.equal(r.status, 503);
    assert.equal(r.json.code, 'extract.storage_error');
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
  }
  fs.writeFileSync(file, backup);
  assert.equal(addPending(actor, [fact('记住：恢复后新增壬')]).ok, true);
  assert.equal(pendingByText(actor)['记住：恢复后新增壬'] !== undefined, true);
  clearPending(actor);
});

test('GET ?limit 扩容：默认 20，limit=100 读全量（33 条堆积场景），非法值回落默认', async () => {
  addPending(actor, Array.from({ length: 33 }, (_, i) => fact('记住：堆积候选' + i)));
  const full = await callGet(actor, 'http://local/api/tomorrow/extract?limit=100');
  assert.equal(full.status, 200);
  assert.equal(full.json.items.length, 33);
  const def = await callGet(actor);
  assert.equal(def.json.items.length, 20);
  const junk = await callGet(actor, 'http://local/api/tomorrow/extract?limit=999999');
  assert.equal(junk.json.items.length, 20);
  clearPending(actor);
});

test('taboo 候选批量确认：落禁提规则（不是记忆事实），重试幂等不重复建规则', async () => {
  const { createSuppressionStore } = await import('./suppression.js');
  const topic = '别再提批量话题癸';
  addPending(actor, [{ text: topic, scope: 'global', subject: 'self', type: 'taboo' }], { originText: topic });
  const id = pendingByText(actor)[topic].id;
  const rulesFor = () => createSuppressionStore().list(actor, { includeRevoked: false }).active
    .filter((r) => r.topic === topic).length;

  const r1 = await callPatch(actor, { batch: [{ id, decision: 'ack' }] });
  assert.equal(r1.status, 200);
  assert.equal(r1.json.results[0].ok, true);
  assert.equal(r1.json.results[0].saved, 'taboo');
  assert.equal(listPending(actor).some((p) => p.id === id), false);
  assert.equal(rulesFor(), 1);
  assert.equal(memoryTexts(actor).includes(topic), false);

  // 重试：候选已处理 → already，禁提规则不重复建（create 幂等 + 已移出不重写）
  const r2 = await callPatch(actor, { batch: [{ id, decision: 'ack' }] });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.results[0].ok, true);
  assert.equal(r2.json.results[0].status, 'already');
  assert.equal(rulesFor(), 1);

  clearPending(actor);
});
