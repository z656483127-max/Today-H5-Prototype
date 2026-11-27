import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 隔离约定（与 server/tomorrow/*.test.mjs 一致）：静态 import 前固定存储环境，
// 再动态 import 被测模块。被测模块本身是纯函数，不触碰存储/网络/真实 .env。
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retryPolicy-test-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = dir;
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
const rp = await import('./retryPolicy.js');

const { RETRYABLE_STATUS, RETRY_DELAYS_MS, MAX_ATTEMPTS, shouldRetry, retryDelayMs, classifyRetry } = rp;

test('常量：白名单 / 退避序列 / 尝试上限', () => {
  assert.deepEqual(RETRYABLE_STATUS, [429, 502, 503, 504]);
  assert.deepEqual(RETRY_DELAYS_MS, [500, 1500, 3000]);
  assert.equal(MAX_ATTEMPTS, 3);
});

test('shouldRetry：白名单状态码可重试；400/500/408/provider_error 不重试', () => {
  for (const status of RETRYABLE_STATUS) {
    assert.equal(shouldRetry({ code: 'upstream_http_' + status, attempt: 1 }), true, String(status));
  }
  assert.equal(shouldRetry({ code: 'upstream_http_400', attempt: 1 }), false);
  assert.equal(shouldRetry({ code: 'upstream_http_500', attempt: 1 }), false);
  assert.equal(shouldRetry({ code: 'upstream_http_408', attempt: 1 }), false);
  assert.equal(shouldRetry({ code: 'provider_error', attempt: 1 }), false);
  assert.equal(shouldRetry({ code: 'request_not_sent', attempt: 1 }), true);
});

test('shouldRetry：attempt 上限（1、2 可重试；>=3 或 <1 或非整数不重试）', () => {
  assert.equal(shouldRetry({ code: 'upstream_http_429', attempt: 1 }), true);
  assert.equal(shouldRetry({ code: 'upstream_http_429', attempt: 2 }), true);
  assert.equal(shouldRetry({ code: 'upstream_http_429', attempt: 3 }), false);
  assert.equal(shouldRetry({ code: 'upstream_http_429', attempt: 4 }), false);
  assert.equal(shouldRetry({ code: 'upstream_http_429', attempt: 0 }), false);
  assert.equal(shouldRetry({ code: 'upstream_http_429', attempt: 1.5 }), false);
});

test('shouldRetry：流已建立后绝不重试（含 request_not_sent 也被短路）', () => {
  assert.equal(shouldRetry({ code: 'upstream_http_429', attempt: 1, streamEstablished: true }), false);
  assert.equal(shouldRetry({ code: 'request_not_sent', attempt: 1, streamEstablished: true }), false);
});

test('retryDelayMs：序列与 min(attempt-1,2) 封顶', () => {
  assert.equal(retryDelayMs(1), 500);
  assert.equal(retryDelayMs(2), 1500);
  assert.equal(retryDelayMs(3), 3000);
  assert.equal(retryDelayMs(4), 3000);
  assert.equal(retryDelayMs(0), null);
  assert.equal(retryDelayMs(1.5), null);
});

test('classifyRetry：可重试 → retry + 退避（reason 为原 code）', () => {
  assert.deepEqual(classifyRetry({ error: { code: 'upstream_http_503' }, attempt: 2 }), {
    retry: true,
    delayMs: 1500,
    reason: 'upstream_http_503',
  });
  assert.deepEqual(classifyRetry({ error: { code: 'request_not_sent' }, attempt: 1 }), {
    retry: true,
    delayMs: 500,
    reason: 'request_not_sent',
  });
});

test('classifyRetry：含 code 但不可重试的三类原因', () => {
  assert.deepEqual(classifyRetry({ error: { code: 'upstream_http_400' }, attempt: 1 }), {
    retry: false,
    delayMs: null,
    reason: 'code_not_retryable',
  });
  assert.deepEqual(classifyRetry({ error: { code: 'upstream_http_429' }, attempt: 3 }), {
    retry: false,
    delayMs: null,
    reason: 'attempts_exhausted',
  });
  assert.deepEqual(classifyRetry({ error: { code: 'upstream_http_429' }, attempt: 1, streamEstablished: true }), {
    retry: false,
    delayMs: null,
    reason: 'stream_established',
  });
});

test('classifyRetry：无 code（含 error 缺失）→ not_retryable', () => {
  assert.deepEqual(classifyRetry({ error: { message: 'boom' }, attempt: 1 }), {
    retry: false,
    delayMs: null,
    reason: 'not_retryable',
  });
  assert.deepEqual(classifyRetry({ error: null, attempt: 1 }), {
    retry: false,
    delayMs: null,
    reason: 'not_retryable',
  });
  assert.deepEqual(classifyRetry({ attempt: 1 }), {
    retry: false,
    delayMs: null,
    reason: 'not_retryable',
  });
});
