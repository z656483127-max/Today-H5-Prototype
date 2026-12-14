// W1 语义检索 · embedding 客户端（2026-12-14）
// 复用既有 capabilities/embed（DashScope text-embedding-v3，密钥口径 DASHSCOPE_API_KEY 只在 embed/index.js 读，这里不新造读取方式）；
// 本文件只做：开关/密钥探测、批量与超时竞速、响应校验、可注入 fake（测试不联网）。
// 失败一律返回 { ok:false, code }，绝不抛——调用方 fail-open 回退纯 FTS。
import { embedCapability } from '../capabilities/embed/index.js';

export const SEMANTIC_MODEL = 'text-embedding-v3';
export const EMBED_BATCH_MAX = 25; // capabilities/embed 单次上限（1–25 条）
export const EMBED_TIMEOUT_MS = 8000;
export const DEFAULT_TOP_K = 5;
export const DEFAULT_MIN_SCORE = 0.45;

// 语义召回总开关（默认开；'0'/'false'/'off' 关 = 只走原 FTS/词面）。注意：没有 DASHSCOPE_API_KEY 时即使开着也自动 fail-open。
export function semanticSwitchOn(env = process.env) {
  const raw = String(env.TOMORROW_SEMANTIC_RECALL ?? '1').trim().toLowerCase();
  return !['0', 'false', 'off'].includes(raw);
}

// 只判存在，不读值、不打印；真正调用仍走 embedCapability.run（它自己读 DASHSCOPE_API_KEY）。
export function hasEmbeddingKey(env = process.env) {
  return !!String(env.DASHSCOPE_API_KEY || '').trim();
}

function normalizeVectors(res, texts) {
  const invalid = { ok: false, code: 'embed.invalid_response', message: '向量响应缺项、维度无效或不是有限数' };
  if (!res || res.ok !== true) {
    return { ok: false, code: (res && res.code) || 'embed.upstream_error', message: String((res && res.message) || 'embedding 调用失败').slice(0, 200) };
  }
  const vectors = res.data && res.data.embeddings;
  if (!Array.isArray(vectors) || vectors.length !== texts.length) return invalid;
  let dim = 0;
  for (const vec of vectors) {
    if (!Array.isArray(vec) || vec.length < 2 || vec.length > 8192 || !vec.every(Number.isFinite)) return invalid;
    if (!dim) dim = vec.length;
    else if (vec.length !== dim) return invalid;
  }
  if (res.data.dim != null && Number(res.data.dim) !== dim) return invalid;
  return {
    ok: true,
    vectors,
    dim,
    model: typeof res.data.model === 'string' && res.data.model ? res.data.model : SEMANTIC_MODEL,
  };
}

// embedTexts(texts, { embed?, timeoutMs?, env? }) → { ok:true, vectors:number[][], dim, model } | { ok:false, code, message }
// embed 缺省 = capabilities/embed 的 embedCapability.run（DashScope，不新增密钥读取方式）；测试可注入 fake（同 run 契约：{texts} → {ok,data:{embeddings}}）。
// 超时用 Promise.race 兜底：即使注入的 embed 永不 resolve，也在 timeoutMs 内返回 { ok:false, code:'embed.timeout' }，不阻断检索/对话。
export async function embedTexts(texts, { embed = null, timeoutMs = EMBED_TIMEOUT_MS, env = process.env } = {}) {
  if (!Array.isArray(texts) || !texts.length || texts.length > EMBED_BATCH_MAX || !texts.every((t) => typeof t === 'string' && t.trim())) {
    return { ok: false, code: 'embed.invalid_input', message: '需要 1–' + EMBED_BATCH_MAX + ' 条非空文本' };
  }
  const run = typeof embed === 'function' ? embed : (args) => embedCapability.run(args);
  const limit = Number.isFinite(Number(timeoutMs)) ? Math.min(30000, Math.max(1, Math.round(Number(timeoutMs)))) : EMBED_TIMEOUT_MS;
  let timer = null;
  try {
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ __timeout: true }), limit);
      if (timer && typeof timer.unref === 'function') timer.unref();
    });
    const res = await Promise.race([Promise.resolve().then(() => run({ texts, env })), timeout]);
    if (res && res.__timeout) return { ok: false, code: 'embed.timeout', message: 'embedding 超时（' + limit + 'ms）' };
    return normalizeVectors(res, texts);
  } catch (error) {
    const name = String((error && (error.name || error.code)) || '');
    const timedOut = /timeout|abort/i.test(name) || /timeout|timed out|超时/i.test(String((error && error.message) || ''));
    return {
      ok: false,
      code: timedOut ? 'embed.timeout' : 'embed.upstream_error',
      message: String((error && error.message) || error || 'embedding 调用失败').slice(0, 200),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
