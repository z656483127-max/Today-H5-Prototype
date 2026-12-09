// server/tck/labelFacts.mjs —— 模型标签口胶水（任务卡十四 DSH 接入，2026-12-06）。
// 应用层 tckCards.withModelLabels 的 deps.labelFacts 注入工厂：生成路由（L5）与预生成入口注入，
// 本模块只做接线与进程内缓存，不改变标签规则（规则标签路径在 application/tckCards.classifyFacts 逐字不变）：
//   1) LABEL_PRODUCER_ENABLED !== '1' → 直接返回 {}，零模型调用（开关关 = 现有规则标签路径逐字回退）；
//   2) 逐条 produceLabels({ text })（labelProducer 旁路），只取 ok 的结果，失败/disabled 一律跳过、不抛、不影响生成；
//   3) 结果只透出四轴 {domain,kind,intent,urgency}——confidence/unknownFlags/sources 一律不进入卡片与缓存；
//   4) 进程内缓存：按 text 哈希（sha256）复用同一条素材的结果（同一批内重复文本同样只打一次），
//      只缓存成功结果，失败下次重试；缓存只存四轴标签，不存置信度。
//   5) 成本可观测（2026-12-09 ccmeth，交叉验证清单-成本项）：每条**真实模型调用**的 provider usage 写 usageLedger
//      （kind='labels'，按账号记 input/output tokens 与成本）；mock/缓存命中不记；失败但有回执 token 的调用照记
//      （失败调用的 token 也是成本）。无 actor（离线评估/直调）不记，避免污染账号账。
//      记账串行队列：本工厂内逐条排队写，避免 usageLedger 文件锁并发 busy 丢账；记账失败不抛、不影响打标/生成
//      （可观测是旁路，不是硬闸——硬上限仍是 20 素材/卡 + 8s 截止 + 并发 4 + 缓存 + TCK_DAILY_LIMIT）。
// 归层：external-domain（同 feature/pregenerate）——直接桥接 L2 labelProducer 属外部域接线，
// 应用层（application/tckCards/tckPregen）与 HTTP 路由均不新增跨级边（archtest/fiveLayers.mjs 已登记）。
import { createHash } from 'node:crypto';
import { produceLabels } from '../tomorrow/judge/classify/labelProducer.js';
import { recordUsage as recordUsageLedger } from '../tomorrow/usageLedger.js';

export const LABEL_FACTS_CACHE_MAX = 2000;
export const LABEL_USAGE_KIND = 'labels'; // usageLedger 成本类：与 chat/search 同为 token 计价，单独归因

const textKey = (text) => createHash('sha256').update(String(text ?? '').trim()).digest('hex');

/**
 * labelFacts 工厂（进程内缓存）。返回 async (facts, { signal, deadlineAt, actor }) => { [factId]: {domain,kind,intent,urgency} }。
 * 只透四轴标签（无 confidence/unknownFlags/sources）；只取 produceLabels ok 的结果；
 * 同 text 哈希命中缓存即复用，不再调模型；真实调用的 token/成本经 recordUsage 写 usageLedger（actor 存在时）。
 */
export const LABEL_FACTS_CONCURRENCY = 4;
// 第 6 项（cc 2026-12-06）：原实现逐条串行 await，无截止、无取消——20 条 × 单次超时可把整次生成拖住。
// 现在：opts.deadlineAt 过点不再发起新调用；opts.signal 透传给 produceLabels（中止在途）；并发 4。
// 过点/中止后已拿到的照常返回（部分结果），没拿到的走规则标签——与"失败一律跳过"口径一致。
export function createLabelFacts({ env = process.env, transport, model, maxCache = LABEL_FACTS_CACHE_MAX, concurrency = LABEL_FACTS_CONCURRENCY, now = () => Date.now(), recordUsage = recordUsageLedger } = {}) {
  const okCache = new Map(); // textHash -> 四轴标签（只缓存成功；不缓存失败与置信度）
  // 记账串行队列（2026-12-09 ccmeth）：逐条排队落 usageLedger；失败只回 false，绝不抛给打标/生成。
  let ledgerChain = Promise.resolve();
  const writeUsage = (entry) => {
    ledgerChain = ledgerChain.then(() => {
      try {
        const result = recordUsage(entry);
        return !!(result && result.ok === true);
      } catch { return false; }
    }).catch(() => false);
    return ledgerChain;
  };
  return async function labelFacts(facts, { signal, deadlineAt = null, actor = null } = {}) {
    if (env.LABEL_PRODUCER_ENABLED !== '1') return {};
    const startedAt = now();
    const out = {};
    const usageAcc = { inputTokens: 0, outputTokens: 0 }; // 批内已完成调用的 token 汇总（日志用；逐条记账不等它）
    const ledgerState = { writes: 0, failed: false }; // 批内记账状态（日志用；只反映本批，不累积历史批）
    const list = (Array.isArray(facts) ? facts : []).filter((f) => f && typeof f.id === 'string' && typeof f.text === 'string' && f.text.trim());
    const late = () => (signal && signal.aborted) || (deadlineAt != null && now() >= deadlineAt);
    const inflight = new Map(); // 同批同文本只打一次
    // 截止闸：传输层不理 signal 时也不等——过点/中止即以 null 收尾（在途调用后台自行结束，结果仍会进缓存并补记账）
    let stopTimer = null;
    const stop = new Promise((resolve) => {
      if (signal) { if (signal.aborted) resolve(null); else signal.addEventListener('abort', () => resolve(null), { once: true }); }
      if (deadlineAt != null) stopTimer = setTimeout(() => resolve(null), Math.max(0, deadlineAt - now()));
    });
    const recordCallUsage = async (r) => {
      if (!r || !r.usage || typeof r.usage !== 'object') return;
      const inputTokens = Math.max(0, Math.trunc(Number(r.usage.inputTokens) || 0));
      const outputTokens = Math.max(0, Math.trunc(Number(r.usage.outputTokens) || 0));
      if (inputTokens + outputTokens <= 0) return; // mock/无回执：不伪造 token
      usageAcc.inputTokens += inputTokens;
      usageAcc.outputTokens += outputTokens;
      const owner = typeof actor === 'string' ? actor.trim() : '';
      if (!owner) return; // 离线评估/直调无账号：不写账号账
      ledgerState.writes += 1;
      const written = await writeUsage({ actor: owner, kind: LABEL_USAGE_KIND, model: String(r.model || model || ''), inputTokens, outputTokens, env });
      if (!written) ledgerState.failed = true;
    };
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
            // 成本账：真实调用的 token（含解析失败的回执）逐条入账；在途调用即使批已超时，收尾后仍补记账。
            await recordCallUsage(r);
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
    // 可观测性（2026-12-09 清单受管化 / ccmeth 成本项）：开关打开时每批一行聚合日志
    // （只记数量/耗时/token/记账状态，不记素材文本与标签内容）。
    // 上线后 `view-out.log` 出现 [tck.labels] = 该键在活进程里真的走到了模型标签口（-Check 只在 env 层核对）；
    // tokens 只在有真实回执时出现（关态/无 usage 时字段形状不变）；ledger=skipped 表示无 actor 未入账。
    if (list.length) {
      try {
        const tokens = usageAcc.inputTokens + usageAcc.outputTokens;
        const ledger = tokens > 0 ? (ledgerState.writes ? (ledgerState.failed ? 'error' : 'ok') : 'skipped') : null;
        console.info('[tck.labels] ' + JSON.stringify({ enabled: true, need: list.length, ok: Object.keys(out).length, failed: list.length - Object.keys(out).length, ms: Math.max(0, now() - startedAt), ...(tokens > 0 ? { tokens, ledger } : {}) }));
      } catch { /* 日志失败不影响生成 */ }
    }
    return out;
  };
}
