// 运行追踪读口（cc 2026-12-10，底座第二期）【L4】：管理员按账号看最近的运行（每次聊天/后台任务用了哪些能力、成败、耗时、花费），
// 按 runId 看一次运行的逐步明细。只读；数据来自 L3 运行账（不含参数原文与结果正文）。
import { createRunLedger } from '../runtime/runLedger.js';

export function adminRuns({ ownerId = null, runId = null, limit = 50, env = process.env } = {}) {
  const ledger = createRunLedger({ env });
  if (runId) {
    if (!ownerId) return { ok: false, status: 400, code: 'runs.invalid_input', error: '按 runId 查要带 ownerId' };
    const run = ledger.get({ actor: ownerId, runId });
    return run ? { ok: true, run } : { ok: false, status: 404, code: 'runs.not_found', error: '没有这次运行' };
  }
  return { ok: true, items: ledger.list({ actor: ownerId || null, limit }) };
}
