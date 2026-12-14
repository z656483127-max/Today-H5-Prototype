// E-01（全局审查 2026-12-06，P1 OOM）：memory POST 预读绕过 1 MiB 上限的回归契约。
// 旧实现：认证前 clone().text() + 认证后 clone().json() 全量预读 body（两个 clone 均无上限），
//   之后 memoryRequest → parseJsonObject 才做 1 MiB 计数（已晚）——认证用户发超大 body 可先打爆内存。
// 现契约：认证/限流 → parseJsonObject 单次流式读（默认 1 MiB，超限 413 统一信封）→ 动力学事件与 turn
//   回执都取自这次解析结果，memoryRequest 复用同一份 body；请求体不再 clone 全量预读。
// 覆盖：content-length 声明超限 413、无 content-length 流式体超限 413 且读取停在 1 MiB 附近（不读满流，
//   旧实现会读完整个流）、非法 JSON 400 demo.invalid_json、非对象 400 demo.invalid_input、空体 400、
//   小体正常写入 200（证明单次解析后复用而非二次读空）、带 turn 的指令轮 turnRecorded:true + 会话账本
//   两条（预读用途改为解析后处理）、未认证 + 超大流 401 且不读满 body、源码静态锁（请求体禁 clone 预读）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-body-cap-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(dir, 'store'),
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  P5_SESSION_SECRET: 'memory-body-cap-test-secret',
  TOMORROW_AUTHN_ENABLED: '0',
  TOMORROW_DEMO_ACTOR: 'memory-body-cap',
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  RATE_LIMIT_MAX: '500',
  SCHEDULER_ENABLED: '0',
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
const { POST } = await import('../../app/api/tomorrow/memory/route.js');
const { createMessageStore } = await import('@/server/tomorrow/messageStore.js');

const ACTOR = process.env.TOMORROW_DEMO_ACTOR;
const TOKEN = issueSession(ACTOR);
const base = 'https://fixture.test';
const LIMIT = 1024 * 1024;

test.after(() => {
  try { globalThis.__todaySqlite?.close(); } catch { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

function mk({ token = TOKEN, body, rawBody } = {}) {
  const hasBody = body !== undefined || rawBody !== undefined;
  return new Request(base + '/api/tomorrow/memory', {
    method: 'POST',
    headers: { ...(hasBody ? { 'Content-Type': 'application/json' } : {}), ...(token ? { 'x-p5-session': token } : {}) },
    body: rawBody !== undefined ? rawBody : (hasBody ? JSON.stringify(body) : undefined),
  });
}

// 惰性分块流：只有被读时才产出下一块，记录实际被拉取的块数/字节数。
function trackedStream({ chunkBytes = 256 * 1024, chunks = 64 } = {}) {
  const state = { pulledChunks: 0, pulledBytes: 0 };
  let i = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (i >= chunks) { controller.close(); return; }
      i += 1;
      state.pulledChunks += 1;
      state.pulledBytes += chunkBytes;
      controller.enqueue(new Uint8Array(chunkBytes));
    },
  });
  return { stream, state };
}

async function streamingPost({ token = TOKEN, ...opts } = {}) {
  const { stream, state } = trackedStream(opts);
  const req = new Request(base + '/api/tomorrow/memory', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { 'x-p5-session': token } : {}) },
    body: stream,
    duplex: 'half',
  });
  try {
    const res = await POST(req);
    return { res, state, req };
  } catch (error) {
    try { await req.body?.cancel(); } catch { /* ignore */ }
    throw error;
  }
}

test('E-01 超大请求体（content-length 声明超限）→ 413 统一信封', async () => {
  const rawBody = JSON.stringify({ text: 'E01 超大请求体', pad: 'x'.repeat(LIMIT + 4096) });
  const res = await POST(mk({ rawBody }));
  assert.equal(res.status, 413);
  const data = await res.json();
  assert.equal(data.object, 'error');
  assert.equal(data.code, 'demo.payload_too_large');
  assert.match(data.message, /请求体过大/);
});

test('E-01 无 content-length 流式体超限 → 413 且读取停在 1 MiB 附近（不再全量预读）', async () => {
  const { res, state, req } = await streamingPost({ chunkBytes: 256 * 1024, chunks: 64 }); // 16 MiB 可用
  try {
    assert.equal(res.status, 413);
    const data = await res.json();
    assert.equal(data.object, 'error');
    assert.equal(data.code, 'demo.payload_too_large');
    assert.match(data.message, /请求体过大/);
    // 旧实现 clone().text()/json() 会把 64 块全读完（16 MiB）；上限生效时应在 ~1.25 MiB 处截停。
    assert.ok(state.pulledChunks < 16, '流式读取应在 1 MiB 上限处截停，实际拉取 ' + state.pulledChunks + '/64 块');
    assert.ok(state.pulledBytes <= LIMIT + 512 * 1024, '实际读取 ' + state.pulledBytes + ' 字节，应 ≤ 1.5 MiB');
  } finally {
    try { await req.body?.cancel(); } catch { /* ignore */ }
  }
});

test('E-01 未认证 + 超大流式体 → 401 且不读满 body（认证先于读体，未认证路径不再预读）', async () => {
  const { res, state, req } = await streamingPost({ token: null, chunkBytes: 256 * 1024, chunks: 64 });
  try {
    assert.equal(res.status, 401);
    const data = await res.json();
    assert.equal(data.code, 'demo.unauthorized');
    assert.ok(state.pulledBytes <= 512 * 1024, '401 不应读取 body，实际 ' + state.pulledBytes + ' 字节');
  } finally {
    try { await req.body?.cancel(); } catch { /* ignore */ }
  }
});

test('E-01 非法 JSON → 400 demo.invalid_json（信封不变）', async () => {
  const res = await POST(mk({ rawBody: '{not json' }));
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.object, 'error');
  assert.equal(data.code, 'demo.invalid_json');
});

test('E-01 非对象 JSON 体（数组）→ 400 demo.invalid_input', async () => {
  const res = await POST(mk({ rawBody: '[1,2]' }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'demo.invalid_input');
});

test('E-01 空体 → 400 demo.invalid_json（保持原口径）', async () => {
  const res = await POST(mk());
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'demo.invalid_json');
});

test('E-01 合法小体正常写入 200（单次解析后复用，不二次读空请求流）', async () => {
  const res = await POST(mk({ body: { text: 'E01 正常写入', scope: 'global' } }));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.fact.text, 'E01 正常写入');
  assert.equal(data.turnRecorded, undefined, '无 turn 时不额外返回 turnRecorded');
});

test('E-01 带 turn 的指令轮：回执落账 turnRecorded:true（原 clone().json() 用途改为解析后处理）', async () => {
  const text = 'E01 回执落账';
  const turn = { turnId: 'e01-turn-1', utterance: '记住：' + text };
  const res = await POST(mk({ body: { text, scope: 'global', turn } }));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.turnRecorded, true, '带 turn 的写入应把用户原话+服务端回执落进会话账本');
  const list = createMessageStore().list({ actor: ACTOR });
  assert.equal(list.ok, true);
  const user = list.items.find((item) => item.id === 'user-e01-turn-1');
  const assistant = list.items.find((item) => item.id === 'assistant-e01-turn-1');
  assert.ok(user, '会话账本应有用户原话');
  assert.equal(user.text, turn.utterance);
  assert.ok(assistant, '会话账本应有服务端回执');
  assert.match(assistant.text, /记下了：/);
  assert.match(assistant.text, new RegExp(text));
});

test('E-01 静态锁：memory POST 源码不再对请求做 clone 全量预读', () => {
  const src = fs.readFileSync(path.join(ROOT, 'app/api/tomorrow/memory/route.js'), 'utf8');
  assert.ok(!/r\.clone\(\)/.test(src), '请求体不得再 clone() 全量预读（E-01）');
  assert.match(src, /parseJsonObject/, '必须走 parseJsonObject 的 1 MiB 流式上限');
});
