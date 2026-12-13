// 契约测试：时机反馈存储故障必须 fail-closed（Codex 报风险）。
//   根因：timingFeedbackStore.list() 读取失败时返回 []，learnedTiming() 把「存储读不了」渲染成 n:0，
//   GET /api/tomorrow/timing/feedback 返回 200 + n:0，与「用户从未反馈」无法区分。
// 覆盖：
//   ① 存储文件不存在（从未反馈）→ 200 + n:0（正常空，可区分）；
//   ② 存储 JSON 损坏 → 查询接口 503 timing.storage_error（不返回 n:0），写入仍 503 且不覆盖损坏文件；
//   ③ 存储恢复为合法空数据 → 再次 200 + n:0（故障与空数据可区分）；
//   ④ 有数据 → 200 且 n/分桶计数正确（正常契约不变）。
// 隔离：mkdtemp 临时目录 + demo 会话（x-p5-session），不读仓内 data/、不联网、不起 Next 进程。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'timing-fb-contract-'));
const timingPath = path.join(dir, 'timing-feedback.json');
Object.assign(process.env, {
  STORE_DATA_DIR: dir,
  TOMORROW_TIMING_FEEDBACK_PATH: timingPath,
  P5_SESSION_SECRET: 'timing-fb-contract-secret',
  TOMORROW_DEMO_SESSION: '1',
  SCHEDULER_ENABLED: '0',
});
delete process.env.TOMORROW_AUTHN_ENABLED;
delete process.env.TOMORROW_DEMO_ACTOR;

const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'next/server') return next('next/server.js', context);
  if (specifier.startsWith('@/')) {
    const base = path.join(root, specifier.slice(2));
    const filename = [base + '.js', path.join(base, 'index.js'), base].find((f) => fs.existsSync(f));
    if (filename) return { url: pathToFileURL(filename).href, shortCircuit: true };
  }
  return next(specifier, context);
} });

const { createTimingFeedbackStore } = await import(pathToFileURL(path.join(root, 'server', 'tomorrow', 'timingFeedbackStore.js')).href);
const { learnedTiming } = await import(pathToFileURL(path.join(root, 'server', 'tomorrow', 'application', 'timingFeedback.js')).href);
const { issueSession } = await import(pathToFileURL(path.join(root, 'server', 'p5', 'auth.js')).href);
const timingFeedbackRoute = await import(pathToFileURL(path.join(root, 'app', 'api', 'tomorrow', 'timing', 'feedback', 'route.js')).href);

const TOKEN = issueSession('demo-operator');
const get = async (url = '/api/tomorrow/timing/feedback') => {
  const response = await timingFeedbackRoute.GET(new Request('http://local' + url, { headers: { 'x-p5-session': TOKEN } }));
  return { status: response.status, body: await response.json().catch(() => null) };
};
const post = async (body) => {
  const response = await timingFeedbackRoute.POST(new Request('http://local/api/tomorrow/timing/feedback', {
    method: 'POST',
    headers: { 'x-p5-session': TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
  return { status: response.status, body: await response.json().catch(() => null) };
};
const writeRaw = (text) => fs.writeFileSync(timingPath, text, 'utf8');

test.after(() => {
  hooks.deregister();
  try { globalThis.__todaySqlite?.close?.(); } catch (_) { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

test('① 从未反馈（存储文件不存在）：200 + n:0，正常空口径可读', async () => {
  assert.equal(fs.existsSync(timingPath), false, '起始不应有存储文件');
  const empty = await get();
  assert.equal(empty.status, 200);
  assert.equal(empty.body.object, 'timing.learned');
  assert.equal(empty.body.n, 0);
  assert.deepEqual(empty.body.avoid, []);
  assert.equal(empty.body.buckets.length, 7);
});

test('② 存储 JSON 损坏：查询 503 timing.storage_error（不伪装成 n:0），写入仍 503 且不覆盖损坏文件', async () => {
  const corrupt = '{"version":1,"items":[{"actor":"demo-operator",  <<< corrupted >>>';
  writeRaw(corrupt);

  // 存储层：显式结果读口能区分故障；list() 旧口径保留（导出/推送判断/管理指标等既有路径契约不变）
  const store = createTimingFeedbackStore();
  assert.equal(store.listResult('demo-operator').ok, false);
  assert.equal(store.listResult('demo-operator').code, 'storage_error');
  assert.deepEqual(store.list('demo-operator'), [], 'list() 保持旧口径（读失败为空数组）');
  assert.throws(() => learnedTiming('demo-operator'), (err) => err.code === 'storage_error', 'L4 读门面必须上抛存储故障，不得渲染 n:0');

  // 查询接口：503 明确信封，不再 200 + n:0
  const failed = await get();
  assert.equal(failed.status, 503);
  assert.equal(failed.body.object, 'error');
  assert.equal(failed.body.code, 'timing.storage_error');
  assert.equal(failed.body.n, undefined, '故障响应不得携带 n:0（会与「从未反馈」混淆）');
  assert.ok(String(failed.body.message || '').length > 0);

  // 写入失败响应保持现状：503 + code timing.storage_error；且失败不覆盖损坏文件（写入路径零改动）
  const write = await post({ targetKind: 'push', targetId: 'push-contract-1', verdict: 'well' });
  assert.equal(write.status, 503);
  assert.equal(write.body.code, 'timing.storage_error');
  assert.equal(fs.readFileSync(timingPath, 'utf8'), corrupt, '写失败不得改写存储文件');

  // 故障恢复后，同一接口恢复 200（故障与空数据可区分）
  writeRaw('{"version":1,"items":[]}');
  const recovered = await get();
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.n, 0);
});

test('③ 合法空数据：仍 200 + n:0（与损坏 503 可区分）', async () => {
  writeRaw(JSON.stringify({ version: 1, items: [] }));
  const empty = await get();
  assert.equal(empty.status, 200);
  assert.equal(empty.body.object, 'timing.learned');
  assert.equal(empty.body.n, 0);
  assert.equal(empty.body.buckets.length, 7);
});

test('④ 有数据：POST 契约不变，GET 返回正确 n 与分桶计数', async () => {
  writeRaw(JSON.stringify({ version: 1, items: [] }));
  const poor = await post({ targetKind: 'push', targetId: 'push-contract-1', verdict: 'poor', reason: 'too_late' });
  assert.equal(poor.status, 200, JSON.stringify(poor.body));
  assert.equal(poor.body.ok, true);
  assert.equal(poor.body.object, 'timing.feedback');
  assert.equal(poor.body.item.verdict, 'poor');
  assert.equal(poor.body.learned.object, 'timing.learned');
  const well = await post({ targetKind: 'task', targetId: 'task-contract-1', verdict: 'well' });
  assert.equal(well.status, 200);

  const learned = await get();
  assert.equal(learned.status, 200);
  assert.equal(learned.body.n, 2, '两条有效反馈都应计入');
  const tally = learned.body.buckets.reduce((acc, b) => ({ well: acc.well + b.well, poor: acc.poor + b.poor }), { well: 0, poor: 0 });
  assert.deepEqual(tally, { well: 1, poor: 1 }, '分桶计数与写入一致');
  assert.ok(Array.isArray(learned.body.avoid), 'avoid 仍为数组（形状不变）');
  assert.ok(learned.body.buckets.every((b) => b.name && Number.isInteger(b.from) && Number.isInteger(b.to)), '分桶形状不变');
});
