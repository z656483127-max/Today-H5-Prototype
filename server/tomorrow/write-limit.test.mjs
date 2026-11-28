// W3-A：写端点限流（ownerWriteSession）单元测试。
// 隔离约定：mkdtemp + 静态 import 前设存储环境；RATE_LIMIT_MAX 必须在 import ownerRead 前设置
// （ownerRead 模块顶层建 apiLimiter，读取一次 env）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'write-limit-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
process.env.RATE_LIMIT_MAX = '3';
process.env.P5_SESSION_SECRET = 'write-limit-test-secret';
process.env.TOMORROW_DEMO_ACTOR = 'wl-alice';

const { issueSession } = await import('../p5/auth.js');
const { ownerWriteSession } = await import('./ownerRead.js');

function req(method, url, token) {
  return new Request('http://localhost' + url, { method, headers: token ? { 'x-p5-session': token } : {} });
}

test('W3-A 写端点：窗口耗尽后 429 + Retry-After + code:rate.limited', async () => {
  const t = issueSession('wl-alice');
  const url = '/api/tomorrow/memory-t1';
  for (let i = 0; i < 3; i++) assert.equal(ownerWriteSession(req('POST', url, t)).ok, true, '前3次放行');
  const r = ownerWriteSession(req('POST', url, t));
  assert.equal(r.ok, false);
  assert.equal(r.response.status, 429);
  assert.ok(Number(r.response.headers.get('retry-after')) >= 1, 'Retry-After 头存在且>=1秒');
  const body = await r.response.json();
  assert.equal(body.object, 'error');
  assert.equal(body.code, 'rate.limited');
  assert.ok(Number.isFinite(body.retryAfterMs) && body.retryAfterMs > 0);
  assert.ok(Number.isFinite(body.retryAfterSeconds) && body.retryAfterSeconds >= 1);
  assert.ok(typeof body.message === 'string' && body.message.length > 0);
});

test('W3-A 每 actor 每端点独立桶（actor×method+path）', () => {
  const tA = issueSession('wl-alice');
  // alice 耗尽 POST /memory-t2
  for (let i = 0; i < 3; i++) assert.equal(ownerWriteSession(req('POST', '/api/tomorrow/memory-t2', tA)).ok, true);
  assert.equal(ownerWriteSession(req('POST', '/api/tomorrow/memory-t2', tA)).ok, false, '第4次 429');
  // 同一 actor 不同端点不受影响（路径不同 / 方法不同）
  assert.equal(ownerWriteSession(req('POST', '/api/tomorrow/feedback-t2', tA)).ok, true, '不同端点独立桶');
  assert.equal(ownerWriteSession(req('DELETE', '/api/tomorrow/memory-t2/fact-1', tA)).ok, true, '不同方法独立桶');
  // 不同 actor 独立桶（切换单 owner 预期后签发他人会话）
  process.env.TOMORROW_DEMO_ACTOR = 'wl-bob';
  const tB = issueSession('wl-bob');
  assert.equal(ownerWriteSession(req('POST', '/api/tomorrow/memory-t2', tB)).ok, true, '不同 actor 独立桶');
  process.env.TOMORROW_DEMO_ACTOR = 'wl-alice';
});

test('W3-A GET 不限：写桶耗尽后 GET 仍放行', () => {
  const t = issueSession('wl-alice');
  const url = '/api/tomorrow/memory-t3';
  for (let i = 0; i < 3; i++) assert.equal(ownerWriteSession(req('POST', url, t)).ok, true);
  assert.equal(ownerWriteSession(req('POST', url, t)).ok, false, '写桶已满');
  for (let i = 0; i < 5; i++) assert.equal(ownerWriteSession(req('GET', url, t)).ok, true, 'GET 不限（第' + (i + 1) + '次）');
});

test('W3-A 401/403 优先于 429 且不记次（未认证不消耗桶）', async () => {
  const t = issueSession('wl-alice');
  const url = '/api/tomorrow/memory-t4';
  for (let i = 0; i < 2; i++) assert.equal(ownerWriteSession(req('POST', url, t)).ok, true, '先消耗2次');
  // 401：伪造 token，不记次
  for (let i = 0; i < 3; i++) {
    const r = ownerWriteSession(req('POST', url, 'forged.token'));
    assert.equal(r.ok, false);
    assert.equal(r.response.status, 401);
  }
  // 403：签名有效但非预期 actor，不记次
  const wrong = issueSession('someone-else');
  for (let i = 0; i < 3; i++) {
    const r = ownerWriteSession(req('POST', url, wrong));
    assert.equal(r.ok, false);
    assert.equal(r.response.status, 403);
  }
  // 合法第3次仍放行（证明 401/403 未消耗桶），第4次才 429
  assert.equal(ownerWriteSession(req('POST', url, t)).ok, true, '401/403 不记次，第3次合法请求仍放行');
  const limited = ownerWriteSession(req('POST', url, t));
  assert.equal(limited.ok, false);
  assert.equal(limited.response.status, 429);
  const body = await limited.response.json();
  assert.equal(body.object, 'error');
  assert.equal(body.code, 'rate.limited');
});
