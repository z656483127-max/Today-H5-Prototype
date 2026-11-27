// H7 模型重试白名单（own 命名，语义对齐 XAgent）：纯函数，接真模型时使用。
// 本模块不读写存储、不发网络；全部导出为确定性纯函数。
//
// 口径（与 ports/plannerGateway.js 的 H2 错误契约一致）：
//  - retryable 状态码白名单：429/502/503/504（code 形态 upstream_http_<status>）。
//  - request_not_sent（传输未发出）可重发。
//  - 流已建立（streamEstablished）后失败绝不盲目重放。
//  - attempt 为 1 起算的已完成尝试次数：attempt 1、2 允许再试；第 3 次后
//    （attempt >= MAX_ATTEMPTS）不重试。
//  - retryDelayMs(attempt) = RETRY_DELAYS_MS[min(attempt-1,2)]；
//    attempt<1 或非整数 → null（规格未定义，保守不重试）。

export const RETRYABLE_STATUS = [429, 502, 503, 504];
export const RETRY_DELAYS_MS = [500, 1500, 3000];
export const MAX_ATTEMPTS = 3;

const RETRYABLE_CODE_RE = /^upstream_http_(429|502|503|504)$/;

export function shouldRetry({ code, attempt, streamEstablished = false } = {}) {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt >= MAX_ATTEMPTS) return false;
  if (streamEstablished) return false;
  return typeof code === 'string' && (RETRYABLE_CODE_RE.test(code) || code === 'request_not_sent');
}

export function retryDelayMs(attempt) {
  if (!Number.isInteger(attempt) || attempt < 1) return null;
  return RETRY_DELAYS_MS[Math.min(attempt - 1, 2)];
}

export function classifyRetry({ error, attempt, streamEstablished = false } = {}) {
  if (error && typeof error.code === 'string') {
    if (shouldRetry({ code: error.code, attempt, streamEstablished })) {
      return { retry: true, delayMs: retryDelayMs(attempt), reason: error.code };
    }
    let reason = 'code_not_retryable';
    if (streamEstablished) reason = 'stream_established';
    else if (Number.isInteger(attempt) && attempt >= MAX_ATTEMPTS) reason = 'attempts_exhausted';
    return { retry: false, delayMs: null, reason };
  }
  return { retry: false, delayMs: null, reason: 'not_retryable' };
}
