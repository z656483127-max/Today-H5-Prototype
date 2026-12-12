// 契约测试（Codex 风险一）：反馈写入失败不得污染学习/刹车信号。
//   根因：POST /api/tomorrow/feedback 曾在参数校验与持久化之前发布动力学事件，
//   导致 404/400/409 等失败请求仍给 learning.feedback / learning.disposition / brake.userDismissed 计数。
// 覆盖：
//   ① 失败路径（404 任务不存在 / 400 非法 feedbackId / 400 缺锚点 / 400 kind 非法）零信号；
//   ② 成功且确为新增 → learning.feedback +1，dismiss/not_interested 再 +learning.disposition（dismiss 另 +brake.userDismissed）；
//   ③ 同一 feedbackId 重复提交（409 conflict）不重复计数；
//   ④ 写入成功但非新增（reaction 重放 created:false）不重复计数。
// 隔离：mkdtemp 临时目录 + demo 会话（x-p5-session），不读仓内 data/、不联网、不起 Next 进程。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feedback-signal-'));
const dynamicsPath = path.join(dir, 'dynamics-state.json');
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(dir, 'store'),
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_STATE_PATH: path.join(dir, 'tomorrow-state.json'),
  TOMORROW_DYNAMICS_PATH: dynamicsPath,
  P5_SESSION_SECRET: 'feedback-signal-contract-secret',
  TOMORROW_DEMO_SESSION: '1',
  SCHEDULER_ENABLED: '0',
});
delete process.env.TOMORROW_AUTHN_ENABLED;
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.TOMORROW_SQLITE_PATH;
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.LEGACY_STORE_DIR, { recursive: true });

const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'next/server') return next('next/server.js', context);
  if (specifier.startsWith('@/')) {
    const base = path.join(root, specifier.slice(2));
    const filename = [base + '.js', path.join(base, 'index.js'), base].find((f) => fs.existsSync(f));
    if (filename) return { url: pathToFileURL(filename).href, shortCircuit: true };
  }
  return next(specifier, context);
} });

const { ensureSqlite } = await import(pathToFileURL(path.join(root, 'server', 'store', 'sqlite.js')).href);
ensureSqlite(); // 反馈事件的 SQLite 投影需要表结构先迁移
const { issueSession } = await import(pathToFileURL(path.join(root, 'server', 'p5', 'auth.js')).href);
const feedbackRoute = await import(pathToFileURL(path.join(root, 'app', 'api', 'tomorrow', 'feedback', 'route.js')).href);

const TOKEN = issueSession('demo-operator');
const ACTOR = 'demo-operator';
const FEEDBACK_URL = '/api/tomorrow/feedback';
const post = async (body) => {
  const request = new Request('http://local' + FEEDBACK_URL, {
    method: 'POST',
    headers: { 'x-p5-session': TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const response = await feedbackRoute.POST(request);
  return { status: response.status, body: await response.json().catch(() => null) };
};
// 读动力学信号权威文件（register.js 每次 bump 后同步落盘，await 返回时已可读）
function signals() {
  try {
    const state = JSON.parse(fs.readFileSync(dynamicsPath, 'utf8'));
    return (state.actors && state.actors[ACTOR] && state.actors[ACTOR].signals) || {};
  } catch {
    return {};
  }
}
const EMPTY = {};

test.after(() => {
  hooks.deregister();
  try { globalThis.__todaySqlite?.close?.(); } catch (_) { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

test('① 失败路径零副作用：404/400 不产生任何 learning/brake 信号', async () => {
  assert.deepEqual(signals(), EMPTY, '起始不应有信号');

  // 失效/不存在卡片：回 404（此前这里已经 learning.feedback +1）
  const missing = await post({ feedbackId: 'fb-fail-missing-card', taskId: 'card-does-not-exist', kind: 'dismiss' });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'demo.not_found');
  assert.deepEqual(signals(), EMPTY, '404 后不得产生信号');

  const notInterested = await post({ feedbackId: 'fb-fail-missing-card-2', taskId: 'card-does-not-exist-2', kind: 'not_interested' });
  assert.equal(notInterested.status, 404);
  assert.deepEqual(signals(), EMPTY, 'not_interested 404 后不得产生信号');

  // 非法 feedbackId（超过 128 字符）：400（此前路由先发事件后校验 ID）
  const badId = await post({ feedbackId: 'x'.repeat(129), taskId: 'card-x', kind: 'dismiss' });
  assert.equal(badId.status, 400);
  assert.deepEqual(signals(), EMPTY, '400（非法 ID）后不得产生信号');

  // 缺锚点（无 taskId/theme/msgId）：400
  const noAnchor = await post({ feedbackId: 'fb-fail-no-anchor', kind: 'dismiss' });
  assert.equal(noAnchor.status, 400);
  assert.deepEqual(signals(), EMPTY, '400（缺锚点）后不得产生信号');

  // kind 非法：400
  const badKind = await post({ feedbackId: 'fb-fail-bad-kind', theme: 'topic-x', kind: 'bad-kind' });
  assert.equal(badKind.status, 400);
  assert.deepEqual(signals(), EMPTY, '400（kind 非法）后不得产生信号');
});

test('② 写入成功且确为新增：只计一次，且信号分类正确', async () => {
  const ok = await post({ feedbackId: 'fb-ok-dismiss-1', theme: 'topic-contract-1', kind: 'dismiss' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.object, 'feedback');
  assert.equal(ok.body.created, true);
  assert.equal(ok.body.feedback.feedbackId, 'fb-ok-dismiss-1');
  assert.deepEqual(signals(), {
    'learning.feedback': 1,
    'learning.disposition': 1,
    'brake.userDismissed': 1,
  }, '成功新增一次 = 学习 +1、处置 +1、刹车 +1');

  const second = await post({ feedbackId: 'fb-ok-not-interested-1', theme: 'topic-contract-2', kind: 'not_interested' });
  assert.equal(second.status, 200);
  assert.equal(second.body.created, true);
  assert.deepEqual(signals(), {
    'learning.feedback': 2,
    'learning.disposition': 2,
    'brake.userDismissed': 1,
  }, 'not_interested 只加学习/处置，不加 userDismissed（decision 不在 drop/skip/dismiss）');
});

test('③ 重复提交同一 feedbackId：409 且不重复计数（幂等）', async () => {
  const before = signals();
  const duplicate = await post({ feedbackId: 'fb-ok-dismiss-1', theme: 'topic-contract-1', kind: 'dismiss' });
  assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
  assert.equal(duplicate.body.code, 'demo.conflict');
  assert.deepEqual(signals(), before, '重复记录不得再计信号');
});

test('④ 写入成功但非新增（reaction 重放 created:false）：不重复计数', async () => {
  const reaction = { feedbackId: 'fb-ok-reaction-1', kind: 'reaction', msgId: 'msg-contract-1', reactionCode: 'heart' };
  const first = await post(reaction);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.created, true);
  const afterFirst = signals();
  assert.equal(afterFirst['learning.feedback'], 3, 'reaction 新增也只算一次学习信号');

  // 完全相同的重放 → 存储层返回 created:false（200），不得再计数
  const replay = await post(reaction);
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.created, false);
  assert.deepEqual(signals(), afterFirst, 'created:false 的重放不得再计信号');
});
