// P1 复盘 / 统计（2026-12-12，feature/p1-review-stats）：周报/月报生成服务【L3】。
//
// 「从数据生成」：把统计数字交给模型写复盘；**模型只是润色层，不是必需**——
//   · 没接模型 / mocked / 调用失败 / 空输出 → 回落到确定性规则版（review/report.js#ruleReport），
//     返回 source:'rule' + degraded 原因，绝不返回空报告、也不把失败伪装成成功；
//   · 提示词复用既有「周报生成」结构（prompts/files.js WEEKLY_SYSTEM → WEEKLY_REVIEW_SYSTEM /
//     MONTHLY_REVIEW_SYSTEM），输入改成统计数字（promptPayload），不含任务标题/记忆原文。
// 分层：L3 → L2 judge/roleModel（相邻）→ L1 lib/llm；模型调用经 L1 内核作业登记表 runJob('content.review')
//（kernel/jobs.js：开关/单飞/预算闸/超时/审计统一走内核，archtest「模型调用面封闭」要求写明归属）；本模块不写库。
import { roleComplete } from '../judge/roleModel.js';
import { runJob } from '../kernel/scheduler.js';
import { promptVersion } from '../prompts/index.js';
import { MONTHLY_REVIEW_SYSTEM, WEEKLY_REVIEW_SYSTEM } from '../prompts/files.js';
import { promptPayload, ruleReport } from './report.js';

export const REVIEW_MAX_TOKENS = 1200;
export const REVIEW_TEMPERATURE = 0.2;
export const REVIEW_JOB_KIND = 'content.review';
export const REVIEW_PROMPT_IDS = Object.freeze({ week: 'files.weekly_review', month: 'files.monthly_review' });

/** 报告系统提示词：周报/月报各一条，均沿用周报结构。 */
export function reviewSystemPrompt(kind) {
  return kind === 'month' ? MONTHLY_REVIEW_SYSTEM : WEEKLY_REVIEW_SYSTEM;
}

/** 提示词版本（审计用）：files.weekly_review@1.0.0。 */
export function reviewPromptVersion(kind) {
  const id = REVIEW_PROMPT_IDS[kind === 'month' ? 'month' : 'week'];
  const version = promptVersion(id);
  return version ? id + '@' + version : id;
}

function stripCodeFences(text) {
  const raw = String(text || '').trim();
  const match = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i.exec(raw);
  return (match ? match[1] : raw).trim();
}

function fallback(stats, degraded, detail = null) {
  return {
    ok: true,
    text: ruleReport(stats),
    source: 'rule',
    model: null,
    degraded: degraded || 'model_unavailable',
    ...(detail ? { detail: String(detail).slice(0, 200) } : {}),
  };
}

/**
 * 生成一份复盘报告：模型优先，规则兜底。模型调用经内核作业面（content.review：预算闸/超时/审计）。
 * @param {object} input {kind, stats, transport?, actor?, periodStart?, signal?}
 * @returns {Promise<{ok:true, text, source:'model'|'rule', model, degraded?}>}
 */
export async function generateReviewReport({ kind = 'week', stats, transport = null, actor = '*', periodStart = null, signal } = {}) {
  const normalizedKind = kind === 'month' ? 'month' : 'week';
  if (!stats || typeof stats !== 'object' || !stats.scorecard) {
    return fallback(stats || {}, 'stats_missing');
  }
  const call = transport || roleComplete('chat', process.env, { task: 'reply' });
  const invoke = async (jobSignal) => {
    try {
      return await call({
        messages: [
          { role: 'system', content: reviewSystemPrompt(normalizedKind) },
          { role: 'user', content: promptPayload(stats) },
        ],
        temperature: REVIEW_TEMPERATURE,
        maxTokens: REVIEW_MAX_TOKENS,
        thinking: false,
        ...(jobSignal || signal ? { signal: jobSignal || signal } : {}),
      });
    } catch (error) {
      return { ok: false, code: 'model_error', message: String((error && error.message) || error) };
    }
  };
  let reply;
  try {
    // 字面量作业名调用：kernel archtest 的「入口 → 登记表」按源码里的 runJob 字面量静态核对。
    reply = await runJob('content.review', {
      actor: typeof actor === 'string' && actor.trim() ? actor.trim() : '*',
      key: normalizedKind + ':' + (periodStart || ''),
      trigger: 'review',
      env: process.env,
    }, invoke);
  } catch (error) {
    return fallback(stats, 'model_error', (error && error.message) || error);
  }
  if (!reply) return fallback(stats, 'model_empty_reply');
  if (reply.skipped === 'budget') return fallback(stats, 'budget_exhausted');
  if (reply.skipped) return fallback(stats, 'job_' + reply.skipped);
  if (reply.mocked) return fallback(stats, 'model_not_enabled');
  if (reply.ok === false) return fallback(stats, reply.code || 'model_unavailable', reply.message || reply.code);
  const text = stripCodeFences(reply.content);
  if (!text) return fallback(stats, 'model_empty_output');
  return { ok: true, text, source: 'model', model: typeof reply.model === 'string' ? reply.model : null };
}
