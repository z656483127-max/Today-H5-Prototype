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
export function createLabelFacts({ env = process.env, transport, model, maxCache = LABEL_FACTS_CACHE_MAX } = {}) {
  const okCache = new Map(); // textHash -> 四轴标签（只缓存成功；不缓存失败与置信度）
  return async function labelFacts(facts) {
    if (env.LABEL_PRODUCER_ENABLED !== '1') return {};
    const out = {};
    for (const f of Array.isArray(facts) ? facts : []) {
      if (!f || typeof f.id !== 'string' || typeof f.text !== 'string' || !f.text.trim()) continue;
      const key = textKey(f.text);
      let labels = okCache.get(key);
      if (!labels) {
        let r;
        try {
          r = await produceLabels({ text: f.text, env, ...(transport ? { transport } : {}), ...(model ? { model } : {}) });
        } catch { r = { ok: false }; }
        if (r && r.enabled === true && r.ok === true && r.labels && typeof r.labels === 'object') {
          labels = { domain: r.labels.domain, kind: r.labels.kind, intent: r.labels.intent, urgency: r.labels.urgency };
          if (okCache.size >= maxCache) okCache.clear();
          okCache.set(key, labels);
        }
      }
      if (labels) out[f.id] = labels;
    }
    return out;
  };
}
