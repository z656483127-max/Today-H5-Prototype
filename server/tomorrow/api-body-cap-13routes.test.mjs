// ② 13 个直读 request.json() 的写路由统一改 parseJsonObject 后的契约测试（agent-68）
// 口径：超大请求体 413（envelope demo.invalid_input，含无 content-length 的流式截停）、
//   非法 JSON 400 demo.invalid_json、非对象体 400 demo.invalid_input、
//   optional 路由空体仍放行、有效小体不被解析层拦截（业务层自行裁决）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-13routes-'));
Object.assign(process.env, {
  STORE_DATA_DIR: dir,
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  STORE_BACKEND: 'sqlite',
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
  MANAGE_BYPASS: '0',
  P5_SESSION_SECRET: 'synthetic-13routes-secret',
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
});

module.registerHooks({
  resolve(s, c, next) {
    if (s === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules/next/server.js')).href, shortCircuit: true };
    if (s.startsWith('@/')) {
      let p = path.join(ROOT, s.slice(2));
      for (const f of [p + '.js', path.join(p, 'index.js'), p]) if (fs.existsSync(f)) return { url: pathToFileURL(f).href, shortCircuit: true };
    }
    return next(s, c);
  },
});

const { issueSession } = await import('@/server/p5/auth.js');
const { provisionAccount, loginAccount, sessionCookie } = await import('@/server/tomorrow/authn/index.js');
const { updateAccountRole, withAuthDatabase } = await import('@/server/tomorrow/authn/store.js');
const { closeP5Store } = await import('@/server/p5/persist.js');

const postUsers = (await import('../../app/api/admin/users/route.js')).POST;
const postPassword = (await import('../../app/api/admin/users/[ownerId]/password/route.js')).POST;
const postStatus = (await import('../../app/api/admin/users/[ownerId]/status/route.js')).POST;
const postObjectFeedbacks = (await import('../../app/api/object-feedbacks/route.js')).POST;
const patchFeedback = (await import('../../app/api/object-feedbacks/[feedbackId]/route.js')).PATCH;
const postDecide = (await import('../../app/api/p5/loop/decide/route.js')).POST;
const postLoopFeedback = (await import('../../app/api/p5/loop/feedback/route.js')).POST;
const postProposals = (await import('../../app/api/p5/loop/proposals/route.js')).POST;
const putBriefEnabled = (await import('../../app/api/today-pages/v2/briefs/[param]/enabled/route.js')).PUT;
const putBriefPreference = (await import('../../app/api/today-pages/v2/briefs/[param]/preference/route.js')).PUT;
const putBriefSchedule = (await import('../../app/api/today-pages/v2/briefs/[param]/schedule/route.js')).PUT;
const postBriefGenerate = (await import('../../app/api/today-pages/v2/briefs/generate/route.js')).POST;
const postWidgetFeedback = (await import('../../app/api/today-pages/v2/widgets/[widgetId]/feedback/route.js')).POST;

const base = 'https://fixture.test';
const ADMIN_LIMIT = 64 * 1024;
const DEFAULT_LIMIT = 1024 * 1024;

test.after(() => {
  try { globalThis.__todaySqlite?.close(); } catch { /* ignore */ }
  try { closeP5Store(); } catch { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

async function adminFixture() {
  const password = 'admin-13routes-password';
  const env = { TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite') };
  const admin = await provisionAccount({ username: 'root-13routes', password }, { env });
  assert.ok(admin.ok, '夹具：管理员账号应创建成功');
  withAuthDatabase(env, (db) => updateAccountRole(db, admin.ownerId, 'admin'));
  const login = await loginAccount({ username: 'root-13routes', password }, { env });
  assert.ok(login.ok, '夹具：管理员应能登录');
  const cookie = sessionCookie(new Request(base + '/admin/users'), login.token, { env }).split(';')[0];
  return { cookie };
}

function mk(method, url, { cookie, token, headers = {}, body, rawBody } = {}) {
  const hasBody = body !== undefined || rawBody !== undefined;
  return new Request(base + url, {
    method,
    headers: {
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(token ? { 'x-p5-session': token } : {}),
      ...headers,
    },
    body: rawBody !== undefined ? rawBody : (hasBody ? JSON.stringify(body) : undefined),
  });
}

// 无 content-length 的流式体（transfer-encoding chunked）：验证 parseJsonObject 流式计数截停。
function chunkedRequest(url, { method = 'POST', chunks = 40, chunkBytes = 32 * 1024 } = {}) {
  let i = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (i >= chunks) { controller.close(); return; }
      i += 1;
      controller.enqueue(new Uint8Array(chunkBytes));
    },
  });
  return new Request(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: stream, duplex: 'half' });
}

const p5Token = issueSession('p5-13routes-tester');

// B7（2026-12-13 DSH）：遗留 fixture 路由在账号模式 404；其解析层 body-cap 契约需在 demo 模式验证。
const inDemoMode = async (fn) => {
  const prev = process.env.TOMORROW_AUTHN_ENABLED;
  process.env.TOMORROW_AUTHN_ENABLED = '0';
  try { return await fn(); } finally { process.env.TOMORROW_AUTHN_ENABLED = prev; }
};

// 13 路由清单：handler / 调用上下文 / 鉴权（admin cookie 或 p5 会话）/ 体上限。
const ROUTES = [
  { name: 'admin/users POST', method: 'POST', call: (req) => postUsers(req), admin: true, limit: ADMIN_LIMIT },
  { name: 'admin/users/[ownerId]/password POST', method: 'POST', call: (req) => postPassword(req, { params: { ownerId: 'own-nobody' } }), admin: true, limit: ADMIN_LIMIT },
  { name: 'admin/users/[ownerId]/status POST', method: 'POST', call: (req) => postStatus(req, { params: { ownerId: 'own-nobody' } }), admin: true, limit: ADMIN_LIMIT },
  { name: 'object-feedbacks POST', method: 'POST', call: (req) => postObjectFeedbacks(req), limit: DEFAULT_LIMIT },
  { name: 'object-feedbacks/[feedbackId] PATCH', method: 'PATCH', call: (req) => patchFeedback(req, { params: { feedbackId: 'fb-none' } }), limit: DEFAULT_LIMIT },
  { name: 'p5/loop/decide POST', method: 'POST', call: (req) => postDecide(req), p5: true, limit: DEFAULT_LIMIT },
  { name: 'p5/loop/feedback POST', method: 'POST', call: (req) => postLoopFeedback(req), p5: true, limit: DEFAULT_LIMIT },
  { name: 'p5/loop/proposals POST', method: 'POST', call: (req) => postProposals(req), p5: true, limit: DEFAULT_LIMIT },
  // 遗留全局 fixture 路由（B7 后账号模式 404）：body-cap 契约只在 demo 模式有意义，标注 legacy 由用例切环境。
  { name: 'briefs/[param]/enabled PUT', method: 'PUT', legacy: true, call: (req) => putBriefEnabled(req, { params: { param: 'morning_brief' } }), limit: DEFAULT_LIMIT },
  { name: 'briefs/[param]/preference PUT', method: 'PUT', legacy: true, call: (req) => putBriefPreference(req, { params: { param: 'morning_brief' } }), limit: DEFAULT_LIMIT },
  { name: 'briefs/[param]/schedule PUT', method: 'PUT', legacy: true, call: (req) => putBriefSchedule(req, { params: { param: 'morning_brief' } }), limit: DEFAULT_LIMIT },
  { name: 'briefs/generate POST', method: 'POST', legacy: true, call: (req) => postBriefGenerate(req), limit: DEFAULT_LIMIT },
  { name: 'widgets/[widgetId]/feedback POST', method: 'POST', legacy: true, call: (req) => postWidgetFeedback(req, { params: { widgetId: 'w-none' } }), limit: DEFAULT_LIMIT },
];

test('13 路由超大请求体（content-length 声明超限）→ 413 + demo.payload_too_large 信封', async () => {
  const { cookie } = await adminFixture();
  for (const r of ROUTES) {
    const big = JSON.stringify({ pad: 'x'.repeat(r.limit + 4096) });
    const fire = () => r.call(mk(r.method, '/x', {
      cookie: r.admin ? cookie : undefined,
      token: r.p5 ? p5Token : undefined,
      headers: r.admin ? { 'X-Requested-With': 'fetch' } : {},
      rawBody: big,
    }));
    const res = r.legacy ? await inDemoMode(fire) : await fire();
    assert.equal(res.status, 413, r.name + ' 应 413');
    const data = await res.json();
    assert.equal(data.object, 'error', r.name);
    assert.equal(data.code, 'demo.payload_too_large', r.name);
    assert.match(data.message, /请求体过大/, r.name);
  }
});

test('流式体（无 content-length）超限截停 → 413（widgets feedback）', async () => {
  const res = await inDemoMode(() => postWidgetFeedback(chunkedRequest('/api/today-pages/v2/widgets/w-none/feedback'), { params: { widgetId: 'w-none' } }));
  assert.equal(res.status, 413);
  const data = await res.json();
  assert.equal(data.code, 'demo.payload_too_large');
  assert.match(data.message, /请求体过大/);
});

test('非法 JSON → 400 demo.invalid_json（object-feedbacks POST）', async () => {
  const res = await postObjectFeedbacks(mk('POST', '/api/object-feedbacks', { rawBody: '{not json' }));
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.object, 'error');
  assert.equal(data.code, 'demo.invalid_json');
});

test('非对象 JSON 体（数组）→ 400 demo.invalid_input', async () => {
  const res = await postObjectFeedbacks(mk('POST', '/api/object-feedbacks', { rawBody: '[1,2]' }));
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.code, 'demo.invalid_input');
});

test('非 optional 路由空体 → 400（object-feedbacks POST）', async () => {
  const res = await postObjectFeedbacks(mk('POST', '/api/object-feedbacks'));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'demo.invalid_json');
});

test('optional 路由空体仍放行：briefs/generate 与 widgets/feedback', async () => {
  const gen = await inDemoMode(() => postBriefGenerate(mk('POST', '/api/today-pages/v2/briefs/generate')));
  assert.equal(gen.status, 200, 'briefs/generate 空体应放行');
  const genBody = await gen.json();
  assert.ok(genBody.data && typeof genBody.data.batchId === 'string', 'briefs/generate 应产出 batchId');
  const wf = await inDemoMode(() => postWidgetFeedback(mk('POST', '/api/today-pages/v2/widgets/w-none/feedback'), { params: { widgetId: 'w-none' } }));
  assert.equal(wf.status, 200, 'widgets/feedback 空体应放行');
});

test('有效小体不被解析层拦截（业务层自行裁决）', async () => {
  // object-feedbacks：合法创建 → 201
  const created = await postObjectFeedbacks(mk('POST', '/api/object-feedbacks', { body: { objectType: 'card', objectId: 'c1', rating: 5 } }));
  assert.equal(created.status, 201);
  // briefs preference：合法写入 → 200
  const pref = await inDemoMode(() => putBriefPreference(mk('PUT', '/api/today-pages/v2/briefs/morning_brief/preference', { body: { text: '简短一点' } }), { params: { param: 'morning_brief' } }));
  assert.equal(pref.status, 200);
  // briefs enabled：目标不存在 → 404 brief.not_found（证明已过解析层）
  const en = await inDemoMode(() => putBriefEnabled(mk('PUT', '/api/today-pages/v2/briefs/morning_brief/enabled', { body: { enabled: true } }), { params: { param: 'morning_brief' } }));
  assert.equal(en.status, 404);
  assert.equal((await en.json()).code, 'brief.not_found');
  // p5 proposals：缺 text → 400 p5.invalid（证明已过解析层与鉴权）
  const prop = await postProposals(mk('POST', '/api/p5/loop/proposals', { token: p5Token, body: {} }));
  assert.equal(prop.status, 400);
  assert.equal((await prop.json()).code, 'p5.invalid');
});
