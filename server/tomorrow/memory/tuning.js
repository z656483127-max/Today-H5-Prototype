// 动态调配底座（2026-12-13，对齐总纲「动态调配」）【shared-contract，纯函数零 IO】：
// 把记忆注入的写死阈值（常驻上限/索引行数/单行字数/动态段字数/检索条数）收成一个可运行时可调的配置面。
// 读法：TOMORROW_MEMORY_TUNING = JSON（例 {"residentAboutYou":16,"indexLines":30}）；未配 = 默认值（行为逐字不变）；
// 非法/越界一律夹到边界并标记 clamped（不静默吞、不崩）。变更审计由调用方记录（审计即功能）。
export const TUNING_DEFAULTS = Object.freeze({
  residentAboutYou: 12, // 常驻「关于你」条数上限
  residentAgent: 8,     // 常驻「关于我自己」条数
  residentTools: 8,     // 常驻「工具偏好」条数
  indexLines: 40,       // 记忆索引行数上限
  indexLineChars: 50,   // 索引单行字数上限
  dynamicChars: 3500,   // system 动态段总硬闸（字符）
  retrieveLimit: 5,     // 按需检索条数上限
});

export const TUNING_BOUNDS = Object.freeze({
  residentAboutYou: [1, 50],
  residentAgent: [1, 50],
  residentTools: [1, 50],
  indexLines: [5, 200],
  indexLineChars: [20, 200],
  dynamicChars: [800, 20000],
  retrieveLimit: [1, 20],
});

function clampInt(raw, [min, max], fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return { value: fallback, clamped: raw !== undefined && raw !== null && raw !== '' };
  const v = Math.round(n);
  if (v < min) return { value: min, clamped: true };
  if (v > max) return { value: max, clamped: true };
  return { value: v, clamped: false };
}

/** 读取生效的调配值。返回 { ...values, clamped:boolean, source:'default'|'env' }。 */
export function readTuning(env = process.env) {
  const out = { ...TUNING_DEFAULTS };
  const raw = env && env.TOMORROW_MEMORY_TUNING;
  let clamped = false;
  let source = 'default';
  if (typeof raw === 'string' && raw.trim()) {
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      source = 'env';
      for (const key of Object.keys(TUNING_DEFAULTS)) {
        const r = clampInt(parsed[key], TUNING_BOUNDS[key], TUNING_DEFAULTS[key]);
        out[key] = r.value;
        if (r.clamped) clamped = true;
      }
    } else {
      clamped = true; // 非法 JSON：按默认值并标记（可观测，不静默）
    }
  }
  return { ...out, clamped, source };
}

/** 面板只读快照：值 + 默认 + 边界（谁在改、改到哪都由调用方审计）。 */
export function tuningSnapshot(env = process.env) {
  const cur = readTuning(env);
  return {
    ok: true,
    source: cur.source,
    clamped: cur.clamped,
    values: Object.fromEntries(Object.keys(TUNING_DEFAULTS).map((k) => [k, cur[k]])),
    defaults: { ...TUNING_DEFAULTS },
    bounds: Object.fromEntries(Object.entries(TUNING_BOUNDS).map(([k, [min, max]]) => [k, { min, max }])),
  };
}
