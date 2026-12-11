// 模型降级上下文（G2 · 能力层 · 模型降级链，2026-12-11）【shared-contract】
//
// 为什么需要它：降级发生在 lib/llm.js（L1）内部，但「降级」这件事要记到运行账本（L3）
// 和用量账（L3）上——那两本账按 owner + runId 归属。L1 不能反向 import L3（五层闸门），
// 所以用 AsyncLocalStorage 把「这一轮是谁的 run、记到哪」带进调用栈：
//   · 聊天入口 application/chat.js（L4）在 runChat 外面用 runWithModelFallback 挂上记录器；
//   · lib/llm.js（L1）在真正发生降级时调 reportModelFallback(event)；
//   · 记录器（application/modelFallback.js，L4）拿到 owner/runId，写运行账 + 用量账。
// 没有上下文（后台任务、脚本、单测直接调 llm）时 reportModelFallback 返回 false，只降级不记账，
// 绝不因为记账失败影响模型结果。
//
// 本文件是纯契约：只依赖 node:async_hooks，不读写存储、不发网络。
import { AsyncLocalStorage } from 'node:async_hooks';

const storage = new AsyncLocalStorage();

/**
 * 在「模型降级记录器」上下文中执行 fn。
 * handler(event) 返回 false 表示「这条不记」；抛错被吞掉（记账失败不影响模型主链）。
 */
export function runWithModelFallback(handler, fn) {
  if (typeof handler !== 'function') return fn();
  return storage.run(handler, fn);
}

/** 当前上下文的记录器（没有则 null）。主要给测试/诊断用。 */
export function currentModelFallbackHandler() {
  return storage.getStore() || null;
}

/**
 * 报告一次降级（成功或失败）。event 形状：
 *   { from, to, role, reason, ok, ms, at, inputTokens, outputTokens }
 * 返回 true = 已交给记录器；false = 没有上下文或记录器未处理。
 */
export function reportModelFallback(event) {
  const handler = storage.getStore();
  if (typeof handler !== 'function' || !event) return false;
  try {
    return handler(event) !== false;
  } catch {
    return false;
  }
}
