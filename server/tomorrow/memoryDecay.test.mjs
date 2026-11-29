// B1a 记住域测试：#46 遗忘衰减（memoryDecay 纯函数）+ #47 三档删除（memoryTaboo 纯函数 + memory 路由三档闭环）。
// 隔离：临时目录（STORE_DATA_DIR → memory.json），不启服务、不联网、不读写 .data/；路由用 Next 解析钩子直接调用。
// 既有 CAS 语义回归：PATCH 无 mode 走原更正、DELETE 带 version 走原 CAS 删除（用例覆盖）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b1a-memory-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.P5_SESSION_SECRET = 'b1a-test-secret';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

// 路由文件用 `next/server` 与 `@/` 别名（Next 打包期解析）；纯 node 测试用解析钩子映射。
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

const { createMemoryStore } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'memory.js')).href);
const { decayScore, shouldRefresh, DECAY_THRESHOLD, DAY_MS } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'memoryDecay.js')).href);
const { tabooize, restoreFact, correctFact, clearAll } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'memoryTaboo.js')).href);
const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const memoryRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'memory', 'route.js')).href);
const memoryIdRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'memory', '[id]', 'route.js')).href);

const ACTOR = 'demo-operator';
const TOKEN = auth.issueSession(ACTOR);
const H = { 'x-p5-session': TOKEN, 'content-type': 'application/json' };
const req = (method, url, body) => new Request('http://test.local' + url, {
  method, headers: H, body: body === undefined ? undefined : JSON.stringify(body),
});

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });

// ── #46 遗忘衰减（纯函数） ──
test('decay：taboo 永不衰减、无系数/无刷新时间不衰减、非法输入 null', () => {
  assert.equal(decayScore({ fact: { type: 'taboo', decay: 2, lastRefreshedAt: 0 }, now: 1e9 }), 1, 'taboo 恒 1');
  assert.equal(decayScore({ fact: { type: 'fact', decay: null, lastRefreshedAt: 0 }, now: 1e9 }), 1, '无系数不衰减');
  assert.equal(decayScore({ fact: { type: 'fact', decay: 1 }, now: 1e9 }), 1, '无刷新时间不衰减');
  assert.equal(decayScore({ fact: null, now: 1e9 }), null);
  assert.equal(decayScore({ fact: { type: 'fact', decay: 0, lastRefreshedAt: 0 }, now: 1e9 }), 1, '系数<=0 不衰减');
});

test('decay：指数衰减数值与 shouldRefresh 阈值（关键语义）', () => {
  const fact = { type: 'fact', decay: Math.log(2), lastRefreshedAt: 0 };
  assert.ok(Math.abs(decayScore({ fact, now: 1 * DAY_MS }) - 0.5) < 1e-9, '1 天衰减到 0.5');
  assert.equal(shouldRefresh({ fact, now: 1 * DAY_MS }), false, '0.5 不触发（严格小于阈值）');
  assert.ok(Math.abs(decayScore({ fact, now: 2 * DAY_MS }) - 0.25) < 1e-9, '2 天衰减到 0.25');
  assert.equal(shouldRefresh({ fact, now: 2 * DAY_MS }), true, '低于阈值触发刷新');
  assert.equal(DECAY_THRESHOLD, 0.5);
});

test('decay：确定性（同输入多次输出一致）', () => {
  const f = { type: 'fact', decay: 0.3, lastRefreshedAt: 1000 };
  const a = JSON.stringify({ s: decayScore({ fact: f, now: 5000 }), r: shouldRefresh({ fact: f, now: 5000 }) });
  const b = JSON.stringify({ s: decayScore({ fact: f, now: 5000 }), r: shouldRefresh({ fact: f, now: 5000 }) });
  assert.equal(a, b);
});

// ── #47 三档（store 层纯函数） ──
function memStore() { return createMemoryStore({ filePath: path.join(dir, 'memory-' + Math.random().toString(36).slice(2) + '.json') }); }

test('tabooize→restoreFact 可逆（CAS）', () => {
  const s = memStore();
  const f = s.save(ACTOR, { text: '不要提旧项目', scope: 'global' }).fact;
  const t = tabooize(s, ACTOR, f.factId, f.version);
  assert.equal(t.ok, true);
  assert.equal(t.fact.type, 'taboo');
  assert.equal(t.fact.version, f.version + 1, 'CAS 版本 +1');
  assert.equal(s.list({ actor: ACTOR, scope: 'global', type: 'taboo' }).items.length, 1, 'type=taboo 过滤命中');
  assert.equal(s.list({ actor: ACTOR, scope: 'global', type: 'fact' }).items.length, 0, 'fact 过滤不含 taboo');
  const r = restoreFact(s, ACTOR, f.factId, t.fact.version);
  assert.equal(r.ok, true);
  assert.equal(r.fact.type, 'fact', '恢复为 fact');
});

test('tabooize 陈旧版本 → conflict；错误 owner → forbidden', () => {
  const s = memStore();
  const f = s.save(ACTOR, { text: 'x', scope: 'global' }).fact;
  assert.equal(tabooize(s, ACTOR, f.factId, f.version + 99).code, 'conflict');
  assert.equal(tabooize(s, 'other-actor', f.factId, f.version).code, 'forbidden');
});

test('correctFact：既有版本更正，type 保持（taboo 更正后仍 taboo）', () => {
  const s = memStore();
  const f = s.save(ACTOR, { text: '旧文本', scope: 'global' }).fact;
  const t = tabooize(s, ACTOR, f.factId, f.version).fact;
  const c = correctFact(s, ACTOR, f.factId, t.version, '更正后的文本');
  assert.equal(c.ok, true);
  assert.equal(c.fact.text, '更正后的文本');
  assert.equal(c.fact.type, 'taboo', '更正不改变 taboo 状态');
  assert.equal(correctFact(s, ACTOR, f.factId, c.fact.version, '').code, 'invalid_input');
});

test('clearAll：显式真删（无版本门禁），删除后 not_found，错误 owner forbidden', () => {
  const s = memStore();
  const a = s.save(ACTOR, { text: 'a', scope: 'global' }).fact;
  const b = s.save(ACTOR, { text: 'b', scope: 'global' }).fact;
  const r = clearAll(s, ACTOR, [a.factId, b.factId]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.removed, [a.factId, b.factId]);
  assert.equal(clearAll(s, ACTOR, [a.factId]).code, 'not_found');
  const c = s.save(ACTOR, { text: 'c', scope: 'global' }).fact;
  assert.equal(clearAll(s, 'other-actor', [c.factId]).code, 'forbidden');
  assert.equal(clearAll(s, ACTOR, []).code, 'invalid_input');
});

// ── 路由三档闭环（Next 解析钩子直接调用） ──
test('路由：POST 建 → type 默认 fact；?type=taboo 读口初空', async () => {
  const post = await memoryRoute.POST(req('POST', '/api/tomorrow/memory', { text: '路由测试事实', scope: 'global' }));
  assert.equal(post.status, 200);
  const f = (await post.json()).fact;
  assert.equal(f.type, 'fact');
  assert.ok(Number.isFinite(f.lastRefreshedAt), 'lastRefreshedAt 落库');
  assert.equal(f.decay, null, '默认不衰减');
  const list = await memoryRoute.GET(req('GET', '/api/tomorrow/memory?scope=global&type=taboo'));
  assert.equal(list.status, 200);
  assert.equal((await list.json()).counts.total, 0, 'taboo 读口初空');
});

test('路由：PATCH taboo→fact 可逆；陈旧版本 409；correct 更正', async () => {
  const post = await memoryRoute.POST(req('POST', '/api/tomorrow/memory', { text: '将被转禁忌', scope: 'global' }));
  const f = (await post.json()).fact;
  const t = await memoryIdRoute.PATCH(req('PATCH', '/api/tomorrow/memory/' + f.factId, { mode: 'taboo', version: f.version }), { params: Promise.resolve({ id: f.factId }) });
  assert.equal(t.status, 200);
  const tf = (await t.json()).fact;
  assert.equal(tf.type, 'taboo');
  const taboos = await memoryRoute.GET(req('GET', '/api/tomorrow/memory?scope=global&type=taboo'));
  assert.equal((await taboos.json()).counts.total, 1, 'taboo 读口命中');
  const stale = await memoryIdRoute.PATCH(req('PATCH', '/api/tomorrow/memory/' + f.factId, { mode: 'taboo', version: f.version }), { params: Promise.resolve({ id: f.factId }) });
  assert.equal(stale.status, 409, '陈旧版本 409');
  const back = await memoryIdRoute.PATCH(req('PATCH', '/api/tomorrow/memory/' + f.factId, { mode: 'fact', version: tf.version }), { params: Promise.resolve({ id: f.factId }) });
  assert.equal(back.status, 200);
  const backJson = await back.json();
  assert.equal(backJson.fact.type, 'fact', '恢复 fact');
  const cor = await memoryIdRoute.PATCH(req('PATCH', '/api/tomorrow/memory/' + f.factId, { mode: 'correct', version: backJson.fact.version, text: '更正后' }), { params: Promise.resolve({ id: f.factId }) });
  assert.equal(cor.status, 200);
  const cf = (await cor.json()).fact;
  assert.equal(cf.text, '更正后');
  const noVer = await memoryIdRoute.PATCH(req('PATCH', '/api/tomorrow/memory/' + f.factId, { mode: 'taboo' }), { params: Promise.resolve({ id: f.factId }) });
  assert.equal(noVer.status, 400, '缺 version 的 mode 操作 400');
});

test('路由：DELETE 无 mode 无 version 拒绝；version CAS 删除保持；mode:clear 真删', async () => {
  const post = await memoryRoute.POST(req('POST', '/api/tomorrow/memory', { text: 'CAS 删除对象', scope: 'global' }));
  const f = (await post.json()).fact;
  const bare = await memoryIdRoute.DELETE(req('DELETE', '/api/tomorrow/memory/' + f.factId), { params: Promise.resolve({ id: f.factId }) });
  assert.equal(bare.status, 400, '无 mode 无 version 的 DELETE 拒绝（防误删）');
  const jb = await bare.json();
  assert.equal(jb.object, 'error');
  assert.match(jb.message, /mode/);
  const cas = await memoryIdRoute.DELETE(req('DELETE', '/api/tomorrow/memory/' + f.factId, { version: f.version }), { params: Promise.resolve({ id: f.factId }) });
  assert.equal(cas.status, 200, '既有 CAS DELETE（version）语义保持');
  const post2 = await memoryRoute.POST(req('POST', '/api/tomorrow/memory', { text: '真删对象', scope: 'global' }));
  const f2 = (await post2.json()).fact;
  const clear = await memoryIdRoute.DELETE(req('DELETE', '/api/tomorrow/memory/' + f2.factId, { mode: 'clear' }), { params: Promise.resolve({ id: f2.factId }) });
  assert.equal(clear.status, 200, 'mode:clear 真删（无需版本）');
  const again = await memoryIdRoute.DELETE(req('DELETE', '/api/tomorrow/memory/' + f2.factId, { mode: 'clear' }), { params: Promise.resolve({ id: f2.factId }) });
  assert.equal(again.status, 404, '已删后 404');
});
