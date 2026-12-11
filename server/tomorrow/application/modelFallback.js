// 模型降级的记账口（G2 · 能力层 · 2026-12-11）【L4 应用层】
//
// lib/llm.js 只负责「主型号失败 → 次级型号再试一次」；「降级发生过」这件事由聊天入口在这里落两本账：
//   ① 运行账（runtime/runLedger，L3）：追加 step.name='model.fallback'，带 from/to/role/reason/ms；
//      管理员按 runId 就能看到这一轮中途降级过，不用翻日志。
//   ② 用量账（usageLedger，L3）：追加一条带 fallback 归因的 chat 事件（from/to/role/reason）。
//      **不重复计 token/费用**：这一轮真正成功的备用型号回执仍由 chat/turn.js 的 onUsage 按原口径记一次；
//      这里只补「发生了降级」的归因（0 token、0 元），避免同一批 token 被记两遍。
// 记账失败一律吞掉：降级是可用性保障路径，不能因为账本写不进去把回复弄丢。
import { createRunLedger } from '../runtime/runLedger.js';
import { recordUsage } from '../usageLedger.js';

export const MODEL_FALLBACK_STEP = 'model.fallback';

function clip(value, max) {
  return typeof value === 'string' && value ? value.slice(0, max) : null;
}

/**
 * 造一个「降级记录器」（给 contracts/modelFallback.runWithModelFallback 用）。
 * actor/runId 是本轮归属；surface 与 runLedger 口径一致（chat / agent）。
 */
export function createModelFallbackRecorder({ actor, runId, surface = 'chat', ledger = null, env = process.env, now = () => Date.now() } = {}) {
  const runLedger = ledger || createRunLedger({ env });
  return (event) => {
    if (!event || typeof event !== 'object') return false;
    const ok = event.ok !== false;
    const at = Number.isFinite(event.at) ? event.at : now();
    const tokens = (Number(event.inputTokens) || 0) + (Number(event.outputTokens) || 0);
    try {
      runLedger.append({
        actor, runId, surface,
        step: {
          name: MODEL_FALLBACK_STEP,
          ok,
          code: clip(event.reason || (ok ? 'fallback_succeeded' : 'fallback_failed'), 64),
          ms: Number(event.ms) || 0,
          units: ok ? tokens : 0,
          costYuan: 0,
        },
      });
    } catch { /* 账本失败不影响模型主链 */ }
    if (ok) {
      try {
        recordUsage({
          actor, kind: 'chat', model: clip(event.to, 40) || '',
          inputTokens: 0, outputTokens: 0, env, now: at,
          fallback: {
            from: clip(event.from, 40),
            to: clip(event.to, 40),
            role: clip(event.role, 20),
            reason: clip(event.reason, 64),
          },
        });
      } catch { /* 用量账失败不影响模型主链 */ }
    }
    return true;
  };
}
