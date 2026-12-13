// 提醒时机反馈存储（cc 2026-12-09，Today wasTimingRight）：每人最近 300 条，同一目标以最后一次为准。
// 读写 JSON 域 timing-feedback.json（注销清除 / 导出覆盖）。口径计算见 timingProfile.js（纯函数）。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from '../../lib/atomicJson.js';
import { TIMING_VERDICTS, TIMING_REASONS, TIMING_TARGETS } from './timingProfile.js';

export const TIMING_FEEDBACK_CAP = 300;
export function timingFeedbackPath(env = process.env) {
  return env.TOMORROW_TIMING_FEEDBACK_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'timing-feedback.json');
}
const fail = (code, message) => ({ ok: false, code, message });
const validActor = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;
const validId = (v) => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(v);

function readState(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return s && s.version === 1 && Array.isArray(s.items) ? { ok: true, state: s } : fail('storage_error', '时机反馈记录格式不对');
  } catch (e) { return e && e.code === 'ENOENT' ? { ok: true, state: { version: 1, items: [] } } : fail('storage_error', '时机反馈记录读不了'); }
}

export function createTimingFeedbackStore({ env = process.env, now = () => Date.now() } = {}) {
  const file = timingFeedbackPath(env);
  // 显式读结果：区分「存储读不了（fail-closed）」与「从没有反馈（空）」。list() 保持旧口径（返回数组、读失败为空）
  // 供导出/推送判断/管理指标等既有调用方维持契约；查询入口用 listResult() 才能把存储故障如实上抛。
  const readItems = (actor) => {
    if (!validActor(actor)) return fail('invalid_input', 'actor 不合法');
    const cur = readState(file);
    if (!cur.ok) return cur;
    return { ok: true, items: cur.state.items.filter((x) => x.actor === actor) };
  };
  return {
    listResult(actor) { return readItems(actor); },
    record(actor, { targetKind, targetId, verdict, reason = null, deliveredAt = null } = {}) {
      if (!validActor(actor) || !TIMING_TARGETS.includes(targetKind) || !validId(targetId) || !TIMING_VERDICTS.includes(verdict)
        || (reason != null && !TIMING_REASONS.includes(reason)) || (reason != null && verdict === 'well')
        || (deliveredAt != null && (typeof deliveredAt !== 'string' || !Number.isFinite(Date.parse(deliveredAt))))) {
        return fail('invalid_input', 'targetKind/targetId/verdict(well|poor)/reason(too_early|too_late|bad_moment，仅 poor)/deliveredAt(ISO) 不合法');
      }
      // B1（2026-12-13 DSH）：targetKind 跨端统一口径 canonical='task'。
      // 经典版发 task、工作台发 card，同一目标曾因 kind 不同被计两条；这里在存储边界归一，
      // 去重键统一为 (actor, 'task', targetId)，响应 item 也回 canonical 值（前端只校验 id/verdict）。
      const canonicalKind = targetKind === 'card' ? 'task' : targetKind;
      const at = new Date(now()).toISOString();
      const delivered = deliveredAt != null ? new Date(Date.parse(deliveredAt)).toISOString() : at;
      if (Date.parse(delivered) > now() + 60e3) return fail('invalid_input', 'deliveredAt 不能在将来');
      try {
        return withFileLock(file, () => {
          const cur = readState(file);
          if (!cur.ok) return cur;
          const mine = cur.state.items.filter((x) => x.actor === actor && !(x.targetKind === canonicalKind && x.targetId === targetId));
          const others = cur.state.items.filter((x) => x.actor !== actor);
          const item = { actor, targetKind: canonicalKind, targetId, verdict, reason: verdict === 'poor' ? reason : null, deliveredAt: delivered, at };
          cur.state.items = [...others, ...mine.slice(-(TIMING_FEEDBACK_CAP - 1)), item];
          const w = persistStateAtomic(file, cur.state);
          return w.ok ? { ok: true, item } : fail('storage_error', w.message || '写入失败');
        });
      } catch (e) { return fail('storage_error', String((e && e.message) || e)); }
    },
    list(actor) {
      if (!validActor(actor)) return [];
      const cur = readState(file);
      return cur.ok ? cur.state.items.filter((x) => x.actor === actor) : [];
    },
  };
}
