// PF-03（呈现→反馈审计 2026-12-08）：记忆候选「不对」负反馈指纹回归。
// 覆盖：归一文本指纹（owner 作用域）/ 抽取入队前过滤 / 单条 PATCH decision=reject 落指纹 /
//       批量 reject 落指纹 / 确认(ack)不落负反馈 / 指纹库损坏 fail-open。
// 隔离：临时目录（STORE_DATA_DIR/TOMORROW_EXTRACT_PATH），直调 route handler（registerHooks 映射 @ 与 next/server），
//       不启服务、不联网。
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf03-negative-test-'));
const file = path.join(dir, 'pending.json');
const negativeFile = path.join(dir, 'extract-negative.json');
const actor = 'pf03-owner';
Object.assign(process.env, {
  STORE_BACKEND: 'json',
  STORE_DATA_DIR: dir,
  LEGACY_STORE_DIR: dir,
  TOMORROW_EXTRACT_PATH: file,
  TOMORROW_EXTRACT_NEGATIVE_PATH: negativeFile,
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
    for (const cand of [base + '.js', path.join(base, 'index.js')]) {
      if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
    }
    return { url: pathToFileURL(base).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
after(() => { hooks.deregister(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

const negative = await import('./extractNegative.js');
const { withoutKnownFacts } = await import('./memory/extractConfirmation.js');
const { listPending, clearPending } = await import('./extractStore.js');
const route = await import('../../app/api/tomorrow/extract/route.js');
const { issueSession } = await import('../p5/auth.js');

const headersFor = (name) => ({ 'x-p5-session': issueSession(name), 'content-type': 'application/json' });
const call = async (method, name, body, url = 'http://local/api/tomorrow/extract') => {
  const res = await route[method](new Request(url, {
    method, headers: headersFor(name), ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
  return { status: res.status, json: await res.json() };
};
const pendingByText = (name) => Object.fromEntries(listPending(name).map((p) => [p.text, p]));

test('PF-03 指纹：NFKC/空白/标点/开头"用户|我"归一后同指纹；不同文本不同指纹；size=64 hex', () => {
  assert.equal(negative.negativeFingerprint('我对花生过敏。'), negative.negativeFingerprint('用户对花生过敏'));
  assert.equal(negative.negativeFingerprint('  用户 对 花生 过敏！'), negative.negativeFingerprint('我对花生过敏'));
  assert.notEqual(negative.negativeFingerprint('我对花生过敏'), negative.negativeFingerprint('我对牛奶过敏'));
  assert.match(negative.negativeFingerprint('我对花生过敏'), /^[0-9a-f]{64}$/);
  assert.equal(negative.negativeFingerprint('   '), '', '空文本不产生指纹');
});

test('PF-03 指纹库：owner 隔离、幂等、过滤；读失败/文件损坏 fail-open 原样放行', () => {
  const a = negative.recordRejections('owner-a', ['用户对花生过敏']);
  assert.equal(a.ok, true);
  assert.equal(a.recorded, 1);
  assert.equal(negative.recordRejections('owner-a', ['我对花生过敏。']).recorded, 0, '同指纹重复拒绝不重复记');
  assert.equal(negative.recordRejections('owner-b', ['用户对花生过敏']).recorded, 1, '不同 owner 各记各的');
  const facts = [{ text: '我对花生过敏' }, { text: '用户喜欢跑步' }];
  assert.deepEqual(negative.filterRejectedFacts('owner-a', facts).facts.map((f) => f.text), ['用户喜欢跑步']);
  assert.deepEqual(negative.filterRejectedFacts('owner-b', facts).facts.map((f) => f.text), ['用户喜欢跑步']);
  assert.deepEqual(negative.filterRejectedFacts('owner-c', facts).facts.map((f) => f.text), ['我对花生过敏', '用户喜欢跑步'], '别人的负反馈不影响本人');
  const saved = fs.readFileSync(negativeFile, 'utf8');
  fs.writeFileSync(negativeFile, '{ broken');
  assert.equal(negative.filterRejectedFacts('owner-a', facts).facts.length, 2, '指纹库读失败 → 原样放行（不吞新信息）');
  assert.equal(withoutKnownFacts('owner-a', facts).facts.length, 2, 'withoutKnownFacts 读失败同样放行');
  fs.writeFileSync(negativeFile, saved);
  assert.equal(withoutKnownFacts('owner-a', facts).facts.length, 1, '恢复后过滤生效');
});

test('PF-03 单条 PATCH decision=reject：落 owner+文本指纹；同一句话再抽取不再入队；确认(ack)不落负反馈', async () => {
  clearPending(actor);
  fs.rmSync(negativeFile, { force: true });
  const first = await call('POST', actor, { text: '记住：我对花生过敏' });
  assert.equal(first.status, 200);
  assert.equal(first.json.enqueued, 1);
  const candidate = pendingByText(actor)['我对花生过敏'];
  assert.ok(candidate, '候选入队');

  const rejected = await call('PATCH', actor, { id: candidate.id, decision: 'reject' });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.json.removed, true);
  assert.deepEqual(rejected.json.negative, { ok: true, recorded: 1 }, '单条「不对」必须落负反馈指纹');
  assert.equal(pendingByText(actor)['我对花生过敏'], undefined, '候选已移出');

  const again = await call('POST', actor, { text: '记住：我对花生过敏。' });
  assert.equal(again.status, 200);
  assert.equal(again.json.enqueued, 0, '同句再抽取不再入队（"不对"持久）');
  assert.ok(again.json.rejectedByFeedback >= 1);
  assert.equal(pendingByText(actor)['我对花生过敏'], undefined, '候选没有被原样重现');

  const other = await call('POST', actor, { text: '记住：我对牛奶过敏' });
  assert.equal(other.json.enqueued, 1, '不同内容不受影响');

  // 确认(ack)不是负反馈：移除候选后同文本仍可被抽到
  clearPending(actor);
  fs.rmSync(negativeFile, { force: true });
  const keep = await call('POST', actor, { text: '记住：我每天七点起床' });
  assert.equal(keep.json.enqueued, 1);
  const c2 = pendingByText(actor)['我每天七点起床'];
  const acked = await call('PATCH', actor, { id: c2.id, decision: 'ack' });
  assert.equal(acked.status, 200);
  assert.equal(acked.json.negative, undefined, 'ack 不落负反馈');
  const afterAck = await call('POST', actor, { text: '记住：我每天七点起床' });
  assert.equal(afterAck.json.enqueued, 1, 'ack 后同文本仍可入队（确认 ≠ 不对）');
  clearPending(actor);
});

test('PF-03 批量 reject：逐项回执带 negativeStored，同句再抽取被过滤；非法 decision 400', async () => {
  clearPending(actor);
  fs.rmSync(negativeFile, { force: true });
  const added = await call('POST', actor, { text: '记住：我养了一只叫团子的猫' });
  assert.equal(added.json.enqueued, 1);
  const id = pendingByText(actor)['我养了一只叫团子的猫'].id;
  const batch = await call('PATCH', actor, { batch: [{ id, decision: 'reject' }] });
  assert.equal(batch.status, 200);
  const row = batch.json.results[0];
  assert.equal(row.ok, true);
  assert.equal(row.status, 'done');
  assert.equal(row.negativeStored, true, '批量「不对」也要落指纹');
  const again = await call('POST', actor, { text: '记住：我养了一只叫团子的猫' });
  assert.equal(again.json.enqueued, 0);

  const bad = await call('PATCH', actor, { id: 'x', decision: 'maybe' });
  assert.equal(bad.status, 400);
  clearPending(actor);
});
