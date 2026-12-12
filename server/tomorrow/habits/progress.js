// P1 习惯/目标（2026-12-12）：目标进度纯计算 + 目标入参校验。
// 【shared-contract】零依赖、零 IO、不读 env、不碰库：只做数值口径与字段校验，被 L4 service 消费。
// 进度口径：ratio = min(1, current/target)（进度条不溢出）；pct = round(ratio*100) 且封顶 100；
// done = current >= target；over = current > target（超额完成，UI 仍按满格画但可标「超额」）。
export const MAX_GOAL_NAME = 40;
export const MAX_GOAL_UNIT = 12;
export const MAX_TARGET = 1e9;
export const MAX_CURRENT = 1e9;
export const GOAL_CREATE_KEYS = Object.freeze(['name', 'target', 'current', 'unit', 'deadline']);
export const GOAL_PATCH_KEYS = GOAL_CREATE_KEYS;

const DAY_MS = 86400000;

function isValidDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/** 数值进度投影；非法/缺省 target 退化为「未开始」（不抛错，便于读旧行）。 */
export function progressOf(value = {}) {
  const target = Number(value && value.target);
  const current = Number(value && value.current);
  const safeTarget = Number.isFinite(target) && target > 0 ? target : 0;
  const safeCurrent = Number.isFinite(current) && current > 0 ? current : 0;
  if (!safeTarget) return { ratio: 0, pct: 0, remaining: 0, done: false, over: false };
  const ratio = Math.min(1, safeCurrent / safeTarget);
  const remaining = Number(Math.max(0, safeTarget - safeCurrent).toFixed(6));
  return {
    ratio,
    pct: Math.round(ratio * 100),
    remaining,
    done: safeCurrent >= safeTarget,
    over: safeCurrent > safeTarget,
  };
}

/** 截止日剩余天数：无/非法截止日 → null；今天到期 = 0；已过期 = 负数。 */
export function daysLeftOf(deadline, today) {
  if (deadline == null || deadline === '') return null;
  if (!isValidDay(deadline) || !isValidDay(today)) return null;
  return Math.round((Date.parse(deadline + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / DAY_MS);
}

function fail(message) {
  return { ok: false, code: 'goal.invalid_input', message };
}

function isObject(input) {
  return !!input && typeof input === 'object' && !Array.isArray(input);
}

function nameOf(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  if (!name || name.length > MAX_GOAL_NAME) return null;
  return name;
}

function targetOf(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_TARGET) return null;
  return n;
}

function currentOf(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > MAX_CURRENT) return null;
  return n;
}

function unitOf(value) {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false };
  const unit = value.trim();
  if (!unit || unit.length > MAX_GOAL_UNIT) return { ok: false };
  return { ok: true, value: unit };
}

function deadlineOf(value) {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== 'string' || !isValidDay(value)) return { ok: false };
  return { ok: true, value };
}

/** 新建目标：{name, target, current?, unit?, deadline?}。 */
export function validateGoalCreate(input) {
  if (!isObject(input)) return fail('请求体必须是 JSON 对象');
  const name = nameOf(input.name);
  if (!name) return fail('name 必须是 1–' + MAX_GOAL_NAME + ' 字的文字');
  if (input.target === undefined) return fail('缺少 target');
  const target = targetOf(input.target);
  if (target == null) return fail('target 必须是 (0, ' + MAX_TARGET + '] 内的数字');
  const current = input.current === undefined ? 0 : currentOf(input.current);
  if (current == null) return fail('current 必须是 [0, ' + MAX_CURRENT + '] 内的数字');
  let unit = null;
  if (input.unit !== undefined) {
    const parsed = unitOf(input.unit);
    if (!parsed.ok) return fail('unit 必须是 1–' + MAX_GOAL_UNIT + ' 字，或 null');
    unit = parsed.value;
  }
  let deadline = null;
  if (input.deadline !== undefined) {
    const parsed = deadlineOf(input.deadline);
    if (!parsed.ok) return fail('deadline 必须是 YYYY-MM-DD 的真实日期，或 null');
    deadline = parsed.value;
  }
  return { ok: true, value: { name, target, current, unit, deadline } };
}

/** 改目标：任意子集（至少一个）；未提供的字段保持原值。 */
export function validateGoalPatch(input) {
  if (!isObject(input)) return fail('请求体必须是 JSON 对象');
  const value = {};
  if (input.name !== undefined) {
    const name = nameOf(input.name);
    if (!name) return fail('name 必须是 1–' + MAX_GOAL_NAME + ' 字的文字');
    value.name = name;
  }
  if (input.target !== undefined) {
    const target = targetOf(input.target);
    if (target == null) return fail('target 必须是 (0, ' + MAX_TARGET + '] 内的数字');
    value.target = target;
  }
  if (input.current !== undefined) {
    const current = currentOf(input.current);
    if (current == null) return fail('current 必须是 [0, ' + MAX_CURRENT + '] 内的数字');
    value.current = current;
  }
  if (input.unit !== undefined) {
    const parsed = unitOf(input.unit);
    if (!parsed.ok) return fail('unit 必须是 1–' + MAX_GOAL_UNIT + ' 字，或 null');
    value.unit = parsed.value;
  }
  if (input.deadline !== undefined) {
    const parsed = deadlineOf(input.deadline);
    if (!parsed.ok) return fail('deadline 必须是 YYYY-MM-DD 的真实日期，或 null');
    value.deadline = parsed.value;
  }
  if (!Object.keys(value).length) return fail('PATCH 至少需要一个可改字段：' + GOAL_PATCH_KEYS.join('/'));
  return { ok: true, value };
}
