import { billingEnabled, beginUsageDispatch, settleUsageDispatch } from '../usageLedger.js';

export class BillingDispatchError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function requireSuccess(result) {
  if (!result.ok) throw new BillingDispatchError(result.code, result.error);
  return result;
}

// One reservation per operation. More than one model call can belong to a chat run.
export function createProviderDispatch({ actor, requestId, dimension, units, env = process.env }) {
  if (!billingEnabled(env)) return null;

  let reserved = false;
  let settled = false;
  const calls = new Map();
  return {
    beforeFetch(phase, signal) {
      signal?.throwIfAborted();
      if (settled || calls.has(phase) || [...calls.values()].some((confirmed) => !confirmed)) {
        throw new BillingDispatchError('billing.reconciliation_required', '上次调用的结果待核对，已停止再次派发');
      }
      if (!reserved) {
        const started = requireSuccess(beginUsageDispatch({ actor, requestId, dimension, units, env }));
        if (!started.shouldDispatch) {
          const pending = started.usage?.state === 'dispatching' || started.usage?.state === 'unknown';
          throw new BillingDispatchError(
            pending ? 'billing.reconciliation_required' : 'billing.duplicate_dispatch',
            pending ? '上次调用的结果待核对，已停止再次派发' : '此请求已处理，请勿重复派发',
          );
        }
        reserved = true;
      }
      // If cancelled before the first call, finish() records not_sent.
      signal?.throwIfAborted();
      calls.set(phase, false);
    },
    confirmFetch(phase) {
      calls.set(phase, true);
    },
    hasDispatched() {
      return calls.size > 0;
    },
    finish(actualUnits = units) {
      if (!reserved || settled) return;
      // Only one finalization attempt. Over-reported usage or a storage error must retain
      // the original hold, without a fallback settlement using the reservation amount.
      settled = true;
      const pending = [...calls.values()].some((confirmed) => !confirmed);
      const state = pending ? 'unknown' : calls.size ? 'confirmed' : 'not_sent';
      requireSuccess(settleUsageDispatch({
        actor, requestId, state, ...(state === 'confirmed' ? { actualUnits } : {}), env,
      }));
    },
  };
}
