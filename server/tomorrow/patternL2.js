// patternL2.js — B3 #53 预判 L2 模式识别（规则版，OWN）
//
// 概念依据：B1 §6b.3「预判：给信号，不给结论」（B1:476-497）：
//   L2 模式识别 = 同类事件的历史序列 →「你每次换工作前，都会先失眠两周」（置信低，有数据就能）；
//   预判四层里 L3 是上限，L4（替他决策）永远不做（B1:494-496、1433、1445）。
// 本模块只做规则版基线：同主题 + 同时段共现 ≥3 次 → 一条低置信模式记录；
//   **只陈述「你通常在 X 时段处理 Y」，不加建议/不推断动机/不给结论**。
// 真实模型路径（modelPath）默认禁用：mode 只接受 'rule'，传 model/未知 mode 一律 fail-closed，
//   不静默回退 mock（B3 需真实验收）。
//
// 迁移 029_patterns.sql 为 SQLite 模式/预警表预留；本模块纯函数无副作用（端点只读）。
import { topicKey, topicTextOfTask } from './feedbackShadow.js';

export const PATTERN_VERSION = 1;
export const PATTERN_CONFIDENCE = 'low';
export const PATTERN_MIN_OBSERVATIONS = 3;
export const PATTERN_RULE = 'L2 模式识别（规则版）· 低置信，仅陈述共现，不加建议';
export const PATTERN_MODEL_PATH_ENABLED = false; // 真实模型路径默认禁用（B3 需真实验收，不静默 mock）
export const PATTERN_MODEL_DISABLED_REASON = '真实模型路径默认禁用：B3 需真实验收，禁止静默 mock 回退';

// 时段（规则版固定桶；只做共现陈述，不推断作息质量）
export const TIME_SLOTS = Object.freeze([
  { key: 'night', label: '深夜', from: 22, to: 5 },
  { key: 'early', label: '清晨', from: 5, to: 9 },
  { key: 'morning', label: '上午', from: 9, to: 12 },
  { key: 'afternoon', label: '下午', from: 12, to: 18 },
  { key: 'evening', label: '晚上', from: 18, to: 22 },
]);

function fail(code, message, extra = {}) {
  return { ok: false, error: { code, message, ...extra } };
}

/** 小时 → 时段（0–23）。非法小时返回 null（调用方跳过该观测，不伪造）。 */
export function slotOfHour(hour) {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  for (const s of TIME_SLOTS) {
    if (s.from < s.to) { if (hour >= s.from && hour < s.to) return s; }
    else if (hour >= s.from || hour < s.to) return s; // night 跨零点
  }
  return null;
}

export function ensureRuleMode(mode) {
  const m = mode === undefined ? 'rule' : String(mode);
  if (m === 'rule') return { ok: true, mode: 'rule', modelPath: { enabled: false, reason: PATTERN_MODEL_DISABLED_REASON } };
  if (m === 'model' || m === 'fake' || m === 'mock') {
    return fail('pattern.model_disabled', '模式识别真实模型路径默认禁用；规则版仅支持 mode=rule', { mode: m });
  }
  return fail('pattern.invalid_input', '非法 mode：' + m);
}

/**
 * 模式识别人（纯函数）：
 * @param {{tasks?:Array, now?:number|Function, minObservations?:number, mode?:string, maxPatterns?:number}} input
 * @returns {ok:true, patterns, counts, mode, confidence, threshold, rule} | {ok:false,error}
 */
export function inferPatterns(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('pattern.invalid_input', '输入必须是对象');
  const modeCheck = ensureRuleMode(input.mode);
  if (!modeCheck.ok) return modeCheck;
  const tasks = input.tasks === undefined ? [] : input.tasks;
  if (!Array.isArray(tasks)) return fail('pattern.invalid_input', 'tasks 必须是数组');
  const minObservations = input.minObservations === undefined ? PATTERN_MIN_OBSERVATIONS : Number(input.minObservations);
  if (!Number.isInteger(minObservations) || minObservations < 2) return fail('pattern.invalid_input', 'minObservations 必须是 ≥2 的整数');
  const maxPatterns = input.maxPatterns === undefined ? 20 : Number(input.maxPatterns);
  if (!Number.isInteger(maxPatterns) || maxPatterns < 1) return fail('pattern.invalid_input', 'maxPatterns 必须是正整数');
  const nowMs = typeof input.now === 'function' ? input.now() : (Number.isFinite(input.now) ? input.now : Date.now());

  const groups = new Map();
  let usable = 0;
  let skipped = 0;
  for (const task of tasks) {
    if (!task || typeof task !== 'object') { skipped += 1; continue; }
    const when = task.completedAt || task.updatedAt || task.updated_at || task.createdAt || task.created_at;
    const at = new Date(when);
    if (!Number.isFinite(at.getTime())) { skipped += 1; continue; }
    let topic = '';
    let topicText = '';
    try {
      topicText = String(topicTextOfTask(task) || task.name || task.title || '').trim();
      topic = topicKey(topicText);
    } catch {
      topic = '';
    }
    if (!topic) { skipped += 1; continue; }
    const slot = slotOfHour(at.getHours());
    if (!slot) { skipped += 1; continue; }
    usable += 1;
    const key = slot.key + '|' + topic;
    const g = groups.get(key) || { key, slot, topic, topicText, observations: [] };
    g.observations.push({ taskId: typeof task.id === 'string' ? task.id : '', at: at.toISOString(), title: String(task.name || task.title || '').slice(0, 60) });
    if (!g.topicText && topicText) g.topicText = topicText;
    groups.set(key, g);
  }

  const patterns = [];
  for (const g of groups.values()) {
    if (g.observations.length < minObservations) continue;
    g.observations.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    patterns.push({
      pattern: g.slot.key + '|' + g.topic,
      patternKey: g.key,
      slot: { key: g.slot.key, label: g.slot.label },
      topic: g.topic,
      topicText: g.topicText || null,
      observations: g.observations.length,
      confidence: PATTERN_CONFIDENCE,
      statement: '你通常在「' + g.slot.label + '」时段处理「' + (g.topicText || g.topic) + '」类事项（共 ' + g.observations.length + ' 次，规则版共现，低置信）',
      evidence: g.observations.slice(0, 20).map((o) => ({ type: 'task', id: o.taskId, at: o.at })),
      // 只陈述共现：不提供建议/结论/动机推断（L3 上限、L4 永不做）
      advisory: null,
    });
  }
  patterns.sort((a, b) => (b.observations - a.observations) || (a.patternKey < b.patternKey ? -1 : 1));
  return {
    ok: true,
    version: PATTERN_VERSION,
    mode: 'rule',
    modelPath: { enabled: false, reason: PATTERN_MODEL_DISABLED_REASON },
    rule: PATTERN_RULE,
    confidence: PATTERN_CONFIDENCE,
    threshold: minObservations,
    patterns: patterns.slice(0, maxPatterns),
    counts: { tasks: tasks.length, usable, skipped, patterns: patterns.length },
    now: new Date(nowMs).toISOString(),
  };
}

export const PATTERN = Object.freeze({
  PATTERN_CONFIDENCE,
  PATTERN_MIN_OBSERVATIONS,
  PATTERN_MODEL_PATH_ENABLED,
  TIME_SLOTS,
  slotOfHour,
  ensureRuleMode,
  inferPatterns,
});
