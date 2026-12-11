// 泳道F：feed dismiss 可逆 + 禁忌读口（task-states GET）+ 界面配套 回归测试。
// 语义：dismiss 不再让卡片消失——feed 仍返回该卡（decision='skip'、reason 含「你之前忽略过」、
// feedbackKinds 带 dismiss、feedbackItems 带 feedbackId），撤回（DELETE /api/tomorrow/feedback/[id]）恢复原决策。
// 隔离：临时目录（sqlite + tomorrow-state.json），不启服务、不联网、不读写 .data/；路由用 Next 解析钩子直接调用。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// muse 页脚本已拆到 public/js/muse-core.js / muse-chat.js / muse-pages.js（HTML 只留结构）：
// 静态断言改读「整页源码」= HTML + 按 <script src> 顺序拼接的脚本正文，断言口径不变。
const readMusePageSource = (root) => {
  const publicDir = path.join(root, 'public');
  const html = fs.readFileSync(path.join(publicDir, 'tomorrow-muse.html'), 'utf8');
  const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)]
    .map((m) => fs.readFileSync(path.join(publicDir, m[1].replace(/^\/+/, '')), 'utf8'));
  return [html, ...scripts].join('\n');
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feedlane-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.P5_SESSION_SECRET = 'feedlane-test-secret';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

// 路由文件用 `next/server` 与 `@/` 别名（Next 打包期解析）；纯 node 测试用解析钩子映射。
const hasRegisterHooks = typeof module.registerHooks === 'function';
if (hasRegisterHooks) {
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

const { store } = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'index.js')).href);
const feedback = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'feedback.js')).href);
const shadowMod = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'feedbackShadow.js')).href);
const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const feedRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'feed', 'route.js')).href);
const stateRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'task-states', 'route.js')).href);
const feedbackRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'feedback', 'route.js')).href);
const feedbackIdRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'feedback', '[id]', 'route.js')).href);

const ACTOR = 'demo-operator';
const TOKEN = auth.issueSession(ACTOR);
const fb = feedback.defaultFeedbackStore();

test.after(() => {
  // 尽力清理：sqlite 句柄由 node:sqlite 持有，Windows 上可能仍占用临时目录（不影响断言）。
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const skipNoHooks = hasRegisterHooks ? false : 'Node 缺少 module.registerHooks，无法解析 next/server 与 @/ 别名';
const req = (body) => ({
  method: body === undefined ? 'GET' : 'POST',
  headers: { get: (k) => (String(k).toLowerCase() === 'x-p5-session' ? TOKEN : undefined) },
  async json() { return body; },
});
const call = async (res) => ({ status: res.status, body: await res.json() });

// 造一条「已保存成果」的 plan 任务：claim→finishRun(succeeded, result)，与 worker 落库路径一致。
function seedTask(id, title) {
  store.tasks.remove(id);
  store.tasks.create({ id, name: title, description: '明天上午整理' + title, status: 'queued', taskType: 'plan' });
  const claimed = store.tasks.claimQueued({ now: Date.now(), leaseMs: 60000, workerId: 'w-feedlane', taskId: id });
  assert.ok(claimed && claimed.lease_token, '任务应可被认领');
  store.tasks.finishRun({
    taskId: id, leaseToken: claimed.lease_token, status: 'succeeded',
    result: { title, items: [{ what: '整理' + title }], uncertainties: [], evidence: { sourceText: '明天上午整理' + title, quotes: ['整理' + title] }, runId: 'run-' + id },
  });
}

async function feedOf(id) {
  const { status, body } = await call(await feedRoute.GET(req()));
  assert.equal(status, 200);
  return { body, item: (body.items || []).find((x) => x.id === id) || null };
}

test('F1 dismiss 不再隐藏卡片：feed 仍返回（skip + 你之前忽略过 + dismiss 反馈 id）', { skip: skipNoHooks }, async () => {
  const id = 'plan-f1';
  seedTask(id, '供应商报价');
  const before = await feedOf(id);
  assert.ok(before.item, '基线：卡片存在');
  assert.equal(before.item.decision, 'give_now');
  assert.deepEqual(before.item.feedbackItems, []);

  const posted = await call(await feedbackRoute.POST(req({ taskId: id, kind: 'dismiss' })));
  assert.equal(posted.status, 200, '记录 dismiss 成功');
  const feedbackId = posted.body.feedback.feedbackId;
  assert.ok(feedbackId);

  const after = await feedOf(id);
  assert.ok(after.item, 'dismiss 后卡片必须仍在（可撤回是前提）');
  assert.equal(after.item.decision, 'skip', 'dismiss 对应 decision=skip');
  assert.match(after.item.reason, /你之前忽略过/, '理由说明忽略过');
  assert.deepEqual(after.item.feedbackKinds, ['dismiss']);
  assert.ok((after.item.feedbackItems || []).some((f) => f.id === feedbackId && f.kind === 'dismiss'), 'feedbackItems 回带 id');
});

test('F2 撤回可逆：DELETE 后恢复原决策（give_now），不影响其他任务', { skip: skipNoHooks }, async () => {
  const id = 'plan-f2';
  const other = 'plan-f2-other';
  seedTask(id, '客户回访');
  seedTask(other, '周报汇总');
  const posted = await call(await feedbackRoute.POST(req({ taskId: id, kind: 'dismiss' })));
  const feedbackId = posted.body.feedback.feedbackId;
  assert.equal((await feedOf(id)).item.decision, 'skip');
  const otherBefore = (await feedOf(other)).item.decision;

  const removed = await call(await feedbackIdRoute.DELETE(req(), { params: Promise.resolve({ id: feedbackId }) }));
  assert.equal(removed.status, 200);
  assert.equal(removed.body.removed, true);
  const restored = await feedOf(id);
  assert.equal(restored.item.decision, 'give_now', '撤回后恢复原决策');
  assert.deepEqual(restored.item.feedbackKinds, []);
  assert.deepEqual(restored.item.feedbackItems, []);
  assert.equal((await feedOf(other)).item.decision, otherBefore, '其他任务不受影响');
});

test('F3 禁忌优先：muted 仍不出现（即使有 dismiss）；deferred 显示 later', { skip: skipNoHooks }, async () => {
  const mutedId = 'plan-f3-muted';
  const deferId = 'plan-f3-defer';
  seedTask(mutedId, '保密项目');
  seedTask(deferId, '竞品调研');
  await call(await feedbackRoute.POST(req({ taskId: mutedId, kind: 'dismiss' })));
  const s1 = fb.setTaskState({ taskId: mutedId, actor: ACTOR, state: 'muted' });
  assert.equal(s1.ok, true);
  const s2 = fb.setTaskState({ taskId: deferId, actor: ACTOR, state: 'deferred' });
  assert.equal(s2.ok, true);

  const feed = await call(await feedRoute.GET(req()));
  assert.equal(feed.body.items.some((x) => x.id === mutedId), false, 'muted 卡片不出现');
  assert.equal(feed.body.items.find((x) => x.id === deferId).decision, 'later', 'deferred 显示稍后');
  assert.match(feed.body.items.find((x) => x.id === deferId).reason, /稍后/);
});

test('F4 shadow 不变量：dismiss 不进影子（仅 not_interested 驱动）', { skip: skipNoHooks }, async () => {
  const id = 'plan-f4';
  seedTask(id, '市场活动');
  await call(await feedbackRoute.POST(req({ taskId: id, kind: 'dismiss' })));
  const task = store.tasks.get(id);
  const shadow = shadowMod.shadowFor({ store: fb, actor: ACTOR, task });
  assert.equal(shadow.downgraded, false, 'dismiss 单独不触发影子降级');
  const { item } = await feedOf(id);
  assert.equal(item.shadow.downgraded, false);
});

test('F5 禁忌读口：task-states GET 显式返回 muted + deferred（taskId/state/deferredUntil）', { skip: skipNoHooks }, async () => {
  const mutedId = 'plan-f5-muted';
  const deferId = 'plan-f5-defer';
  seedTask(mutedId, '禁提事项');
  seedTask(deferId, '稍后事项');
  fb.setTaskState({ taskId: mutedId, actor: ACTOR, state: 'muted' });
  fb.setTaskState({ taskId: deferId, actor: ACTOR, state: 'deferred' });

  const { status, body } = await call(await stateRoute.GET(req()));
  assert.equal(status, 200);
  assert.equal(body.object, 'list');
  assert.ok(Array.isArray(body.items), '向后兼容：items 全量列表仍在');
  const muted = body.muted.find((x) => x.taskId === mutedId);
  const deferred = body.deferred.find((x) => x.taskId === deferId);
  assert.ok(muted, 'muted 读口命中');
  assert.equal(muted.state, 'muted');
  assert.equal(muted.deferredUntil, null);
  assert.ok(deferred, 'deferred 读口命中');
  assert.equal(deferred.state, 'deferred');
  assert.ok(Number.isFinite(deferred.deferredUntil), 'deferredUntil 为 epoch-ms');
  assert.deepEqual(body.counts, { muted: body.muted.length, deferred: body.deferred.length });
});

test('F6 契约不扩：FEEDBACK_KINDS 冻结不变 + 源码守卫（可逆/读口/界面标记）', () => {
  // 2026-11-30 圆桌有意扩契约：统一反馈模型——卡片 not_interested/dismiss + 消息 rating/reaction（修反馈信道断链，此前 rating/reaction 被 400 丢弃=独立信道违宪）
  assert.deepEqual(feedback.FEEDBACK_KINDS, ['not_interested', 'dismiss', 'rating', 'reaction'], '统一反馈模型四类 kind');
  const feedSrc = fs.readFileSync(path.join(ROOT, 'app', 'api', 'tomorrow', 'feed', 'route.js'), 'utf8');
  assert.doesNotMatch(feedSrc, /kinds\.includes\('dismiss'\)\)\s*continue/, 'dismiss 不得再 continue 隐藏卡片');
  // judge4（2026-11-30）：判断链收敛到 server/tomorrow/judge/decide.js，理由文案进理由码目录（有意更新，语义不变）
  assert.match(feedSrc, /readTodayFeed\(v\.actor,/, 'HTTP 使用本会话的 feed 服务');
  const serviceSrc = fs.readFileSync(path.join(ROOT, 'server', 'tomorrow', 'application', 'feed.js'), 'utf8');
  assert.match(serviceSrc, /readJudgedFeed\(input, brakeReviews\)/, 'feed 服务获取经过判断的读模型');
  const modelSrc = fs.readFileSync(path.join(ROOT, 'server', 'tomorrow', 'readModels', 'feed.js'), 'utf8');
  assert.match(modelSrc, /decideFeed\(tasks, ctx\)/, '读模型调用统一判断入口');
  const decideSrc = fs.readFileSync(path.join(ROOT, 'server', 'tomorrow', 'judge', 'decide.js'), 'utf8');
  assert.doesNotMatch(decideSrc, /kinds\.includes\('dismiss'\)\)\s*(continue|return null)/, 'dismiss 不得隐藏卡片');
  const catSrc = fs.readFileSync(path.join(ROOT, 'server', 'tomorrow', 'judge', 'reasons', 'catalog.js'), 'utf8');
  assert.match(catSrc, /你之前忽略过/, 'reason 标记忽略过');
  const stateSrc = fs.readFileSync(path.join(ROOT, 'app', 'api', 'tomorrow', 'task-states', 'route.js'), 'utf8');
  assert.match(stateSrc, /muted/, '读口含 muted');
  assert.match(stateSrc, /deferred/, '读口含 deferred');
  assert.match(stateSrc, /listTaskStates/, '读口复用 feedback.js listTaskStates');
  const museSrc = readMusePageSource(ROOT);
  assert.match(museSrc, /恢复提醒/, 'muse 禁忌区提供恢复提醒（新 UI 可撤回机制）');
  assert.match(museSrc, /\/api\/tomorrow\/taboos/, 'muse 禁忌区接 taboos 读口（替代旧 /task-states）');
});
