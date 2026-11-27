import { complete as llmComplete, MODEL } from '../../lib/llm.js';
import { gate, CAP, providerConfigured } from './capability.js';

// 统一模型端口（OWN）：复用 lib/llm 的协议与真实调用路径；门禁与 Mock 决策在端口层。
// 关键：关/未配置时绝不触碰 lib/llm（避免 hasKey=true 时真实外呼）。
// H2 错误契约：真实调用失败必须显式透传（ok:false），绝不强制 ok:true 掩盖 provider_error。
const ledger = { requests: 0, realRequests: 0, mockRequests: 0, realErrors: 0, refused: 0, totalTokensEstimate: 0, lastRequestMode: 'none' };
export function modelLedger() { return { ...ledger }; }
export function resetModelLedger() { Object.assign(ledger, { requests: 0, realRequests: 0, mockRequests: 0, realErrors: 0, refused: 0, totalTokensEstimate: 0, lastRequestMode: 'none' }); }

export function modelStatus(env = process.env) {
  return {
    provider: 'deepseek',
    model: MODEL,
    providerConfigured: providerConfigured(env),
    providerEnabled: env.REAL_MODEL_ENABLED === '1',
    gateOpen: gate(CAP.REAL_MODEL, env).ok,
    requestMode: (gate(CAP.REAL_MODEL, env).ok && providerConfigured(env)) ? 'real' : 'mock',
    lastRequestMode: ledger.lastRequestMode,
    budget: modelLedger(),
  };
}

function localMock({ messages, json }) {
  const last = [...messages].reverse().find((m) => m.role === 'user');
  const q = (last && last.content) || '';
  if (json) return { content: JSON.stringify({ memories: [], reply: '（mock）收到：' + q.slice(0, 40) }), toolCalls: [], usage: {}, mocked: true };
  return { content: '（mock）' + q.slice(0, 60), toolCalls: [], usage: {}, mocked: true };
}

// budget: { maxRequests } 硬停；超限 → 拒绝，不调用
export async function modelComplete({ messages, tools, json = false, budget } = {}) {
  const env = process.env;
  const started = Date.now();
  if (budget && budget.maxRequests != null && ledger.requests >= budget.maxRequests) {
    ledger.refused++; ledger.lastRequestMode = 'refused';
    return { ok: false, code: 'budget_exhausted', mode: 'refused', mocked: true };
  }
  const g = gate(CAP.REAL_MODEL, env);
  if (!g.ok) {
    ledger.requests++; ledger.mockRequests++; ledger.lastRequestMode = 'mock';
    const r = localMock({ messages, json });
    return { ...r, ok: true, mode: 'mock', gate: g.code, durationMs: Date.now() - started };
  }
  ledger.requests++; ledger.realRequests++; ledger.lastRequestMode = 'real';
  const r = await llmComplete({ messages, tools, json });
  if (r && r.ok === false) {
    // H2：真实调用失败显式透传（code:'provider_error'），不强制 ok、不回退 mock
    ledger.realErrors++; ledger.lastRequestMode = 'real-error';
    return { ...r, mode: 'real-error', durationMs: Date.now() - started };
  }
  if (r.mocked) { ledger.realRequests--; ledger.mockRequests++; ledger.lastRequestMode = 'mock-fallback'; }
  ledger.totalTokensEstimate += (r.usage && r.usage.total_tokens) || 0;
  return { ...r, ok: true, mode: r.mocked ? 'mock-fallback' : 'real', durationMs: Date.now() - started };
}