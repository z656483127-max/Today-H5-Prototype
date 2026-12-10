// C 线 · 底座第三期：计划运行状态（DSH 2026-12-10）【L3 存储】
// 只存「这次计划做到哪一步」——为了两件事：① 中途被停/断流时，下一步能接着做（回「继续」）；
// ② 明确说「停」时，把没做的步骤标记为不再执行（而不是下次又自己接着跑）。
// 存计划骨架（含步骤参数，续跑需要）与每步状态（能力名/成败/原因/耗时）；不存执行结果正文的完整副本（避免二次落盘）。
// 每人保留最近 50 个计划、7 天；注销清除见 application/ownerPurge.js（jsonDomains 已追加 plan）。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from '../../fileLock.js';
import { persistStateAtomic } from '../../../../lib/atomicJson.js';

const KEEP_PLANS = 50;
const KEEP_MS = 7 * 86400e3;

export function planStorePath(env = process.env) {
  return env.TOMORROW_PLAN_STORE_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'plan-runs.json');
}

function read(file) {
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    return state && state.version === 1 && Array.isArray(state.plans) ? state : { version: 1, plans: [] };
  } catch {
    return { version: 1, plans: [] };
  }
}

function clip(value, limit) {
  const text = String(value ?? '');
  return text.length > limit ? text.slice(0, limit) : text;
}

export function createPlanStore({ env = process.env, now = () => Date.now() } = {}) {
  const file = planStorePath(env);
  return {
    /** 这次對話最近的一条计划（含已完成/已停的；调用方只看 status）。 */
    latest({ actor, conversationId = 'main' } = {}) {
      if (!actor) return null;
      return read(file).plans
        .filter((row) => row.actor === actor && row.conversationId === (conversationId || 'main'))
        .sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0))[0] || null;
    },
    /** 写一条计划状态（同一 planId 覆盖）。status: running / paused / stopped / completed。 */
    save({ actor, conversationId = 'main', planId, turnId = null, status = 'running', plan = null, results = [] } = {}) {
      if (!actor || !planId || !status) return false;
      try {
        return withFileLock(file, () => {
          const state = read(file);
          const t = now();
          const at = new Date(t).toISOString();
          state.plans = state.plans.filter((row) => t - Date.parse(row.updatedAt || 0) < KEEP_MS && !(row.actor === actor && row.planId === planId));
          state.plans.push({
            actor,
            conversationId: conversationId || 'main',
            planId: clip(planId, 80),
            turnId: turnId ? clip(turnId, 80) : null,
            status,
            plan: plan || null,
            results: (Array.isArray(results) ? results : []).slice(0, 8).map((r) => ({
              n: Number(r.n) || 0,
              capability: clip(r.capability, 64),
              status: clip(r.status, 16),
              attempt: Number(r.attempt) || 0,
              code: r.code ? clip(r.code, 64) : null,
              reason: r.reason ? clip(r.reason, 160) : null,
              evidence: r.evidence ? clip(r.evidence, 600) : null,
              ms: Number(r.ms) || 0,
            })),
            updatedAt: at,
          });
          const mine = state.plans.filter((row) => row.actor === actor);
          if (mine.length > KEEP_PLANS) {
            const drop = new Set(mine.slice(0, mine.length - KEEP_PLANS));
            state.plans = state.plans.filter((row) => !drop.has(row));
          }
          return persistStateAtomic(file, state).ok !== false;
        });
      } catch {
        return false;
      }
    },
  };
}
