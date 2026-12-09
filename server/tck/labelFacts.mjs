// server/tck/labelFacts.mjs —— 模型标签口胶水（任务卡十四 DSH 接入，2026-12-06）。
// 应用层 tckCards.withModelLabels 的 deps.labelFacts 注入工厂：生成路由（L5）与预生成入口注入，
// 本模块只做接线与进程内缓存，不改变标签规则（规则标签路径在 application/tckCards.classifyFacts 逐字不变）：
//   1) LABEL_PRODUCER_ENABLED !== '1' → 直接返回 {}，零模型调用（开关关 = 现有规则标签路径逐字回退）；
//   2) 逐条 produceLabels({ text })（labelProducer 旁路），只取 ok 的结果，失败/disabled 一律跳过、不抛、不影响生成；
//   3) 结果只透出四轴 {domain,kind,intent,urgency}——confidence/unknownFlags/sources 一律不进入卡片与缓存；
//   4) 进程内缓存：按 text 哈希（sha256）复用同一条素材的结果（同一批内重复文本同样只打一次），
//      只缓存成功结果，失败下次重试；缓存只存四轴标签，不存置信度。
// 归层：external-domain（同 feature/pregenerate）——直接桥接 L2 labelProducer 属外部域接线，
// 应用层（application/tckCards/tckPregen）与 HTTP 路由均不新增跨级边（archtest/fiveLayers.mjs 已登记）。
import { createHash } from 'node:crypto';
import { produceLabels } from '../tomorrow/judge/classify/labelProducer.js';

export const LABEL_FACTS_CACHE_MAX = 2000;

const textKey = (text) => createHash('sha256').update(String(text ?? '').trim()).digest('hex');

/**
 * labelFacts 工厂（进程内缓存）。返回 async (facts) => { [factId]: {domain,kind,intent,urgency} }。
 * 只透四轴标签（无 confidence/unknownFlags/sources）；只取 produceLabels ok 的结果；
 * 同 text 哈希命中缓存即复用，不再调模型。
 */
export const LABEL_FACTS_CONCURRENCY = 4;
// 第 6 项（cc 2026-12-06）：原实现逐条串行 await，无截止、无取消——20 条 × 单次超时可把整次生成拖住。
// 现在：opts.deadlineAt 过点不再发起新调用；opts.signal 透传给 produceLabels（中止在途）；并发 4。
// 过点/中止后已拿到的照常返回（部分结果），没拿到的走规则标签——与"失败一律跳过"口径一致。
export function createLabelFacts({ env = process.env, transport, model, maxCache = LABEL_FACTS_CACHE_MAX, concurrency = LABEL_FACTS_CONCURRENCY, now = () => Date.now() } = {}) {
  const okCache = new Map(); // textHash -> 四轴标签（只缓存成功；不缓存失败与置信度）
  return async function labelFacts(facts, { signal, deadlineAt = null } = {}) {
    if (env.LABEL_PRODUCER_ENABLED !== '1') return {};
    const startedAt = now();
    const out = {};
    const list = (Array.isArray(facts) ? facts : []).filter((f) => f && typeof f.id === 'string' && typeof f.text === 'string' && f.text.trim());
    const late = () => (signal && signal.aborted) || (deadlineAt != null && now() >= deadlineAt);
    const inflight = new Map(); // 同批同文本只打一次
    // 截止闸：传输层不理 signal 时也不等——过点/中止即以 null 收尾（在途调用后台自行结束，结果仍会进缓存）
    let stopTimer = null;
    const stop = new Promise((resolve) => {
      if (signal) { if (signal.aborted) resolve(null); else signal.addEventListener('abort', () => resolve(null), { once: true }); }
      if (deadlineAt != null) stopTimer = setTimeout(() => resolve(null), Math.max(0, deadlineAt - now()));
    });
    const one = async (f) => {
      const key = textKey(f.text);
      let labels = okCache.get(key);
      if (!labels) {
        if (late()) return;
        let p = inflight.get(key);
        if (!p) {
          p = (async () => {
            let r;
            try {
              r = await produceLabels({ text: f.text, env, ...(signal ? { signal } : {}), ...(transport ? { transport } : {}), ...(model ? { model } : {}) });
            } catch { r = { ok: false }; }
            if (r && r.enabled === true && r.ok === true && r.labels && typeof r.labels === 'object') {
              const l = { domain: r.labels.domain, kind: r.labels.kind, intent: r.labels.intent, urgency: r.labels.urgency };
              if (okCache.size >= maxCache) okCache.clear();
              okCache.set(key, l);
              return l;
            }
            return null;
          })();
          inflight.set(key, p);
        }
        labels = await Promise.race([p, stop]);
      }
      if (labels) out[f.id] = labels;
    };
    let i = 0;
    const worker = async () => { while (i < list.length) { const f = list[i++]; if (late()) return; await one(f); } };
    try { await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, list.length)) }, worker)); }
    finally { if (stopTimer) clearTimeout(stopTimer); }
    // 可观测性（2026-12-09 清单受管化）：开关打开时每批一行聚合日志（只记数量/耗时，不记素材文本与标签内容）。
    // 上线后 `view-out.log` 出现 [tck.labels] = 该键在活进程里真的走到了模型标签口（-Check 只在 env 层核对）。
    if (list.length) {
      try {
        console.info('[tck.labels] ' + JSON.stringify({ enabled: true, need: list.length, ok: Object.keys(out).length, failed: list.length - Object.keys(out).length, ms: Math.max(0, now() - startedAt) }));
      } catch { /* 日志失败不影响生成 */ }
    }
    return out;
  };
}
