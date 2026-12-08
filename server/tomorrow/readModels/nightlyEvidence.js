// 方式：复用记忆当前版本、亲述规则和条件引擎，准备两个状态点。
// 类型：本人自述证据与有来源的推断记录。
// 时间：服务端自然日和既有早晚时间窗，推断保留至观察日的次日 24:00（够用户醒来确认）。
// 权重：仅接纳当前、有效、全局范围的亲述，单维/冲突由 L2 拒绝。
// 呈现：仅保存带「我猜」的待核对描述及证据 ID，不复制原文。
import { createHash } from 'node:crypto';
import { inferSpan } from '../application/gapInfer.js';
import { evaluateCondition } from '../conditionEngine.js';
import { localDayKey } from '../events/identity.js';
import { bodyStateOf, moodOf } from '../events/state.js';
import { currentNightlySources, memoryEvidenceAt, nightlySourceFingerprint } from '../memory.js';

const POSITIVE_MOOD = new Set(['开心', '高兴', '兴奋', '心情好']);
const LABELS = { straining: '持续吃力', recovering: '压力有所缓解', worsening: '压力有所增加' };
const EXPLICIT = {
  body: /^(?:我|我现在)(?:休息充分|睡得好|不觉得累)$/u,
  bodyStrain: /^(?:我|我现在|我今天)(?:还是)?(?:很|有点)累(?:了)?$/u,
  activity: /^(?:我|我今天)(?:已经活动过|已经出门活动)$/u,
  activityStrain: /^(?:我|我今天)(?:没力气活动|完全动不了)$/u,
  task: /^(?:我|我今天)(?:已完成计划|完成了任务)$/u,
  taskStrain: /^(?:我|我今天)(?:没能完成计划|任务没有进展)$/u,
};

function pointSignals(text, at) {
  // Quote and reported-speech boundaries must be checked before splitting sentences.
  if (/[「」『』“”"']|(?:说|告诉我)[：:]/u.test(text)) return {};
  const hour = new Date(at).getHours();
  const levels = new Map();
  for (const sentence of text.split(/[。！!\n]+/u)) {
    const note = sentence.trim();
    if (/昨天|昨晚|前天|上(?:周|个月|个月份)|明天|后天/u.test(note) ||
        (hour < 12 ? /今晚|今天晚上|下午/u : /今早|今天早上|上午/u).test(note)) continue;
    const mood = moodOf(note);
    const entries = {
      body: bodyStateOf(note) || EXPLICIT.bodyStrain.test(note) ? 1 : EXPLICIT.body.test(note) ? 0 : undefined,
      emotion: mood ? Number(!POSITIVE_MOOD.has(mood)) : undefined,
      activity: EXPLICIT.activityStrain.test(note) ? 1 : EXPLICIT.activity.test(note) ? 0 : undefined,
      task: EXPLICIT.taskStrain.test(note) ? 1 : EXPLICIT.task.test(note) ? 0 : undefined,
    };
    for (const [dimension, level] of Object.entries(entries)) {
      if (level === undefined) continue;
      if (levels.has(dimension) && levels.get(dimension) !== level) return { conflict: true };
      levels.set(dimension, level);
    }
  }
  return Object.fromEntries(levels);
}

export function buildNightlyInference({ state, actor, now }) {
  // The post-midnight window reviews the previous observation day. Both anchors
  // still have to fall on that same day and within the existing windows.
  const day = new Date(now);
  if (day.getHours() < 6) day.setDate(day.getDate() - 1);
  const dayKey = localDayKey(+day);
  const cutoff = new Date(day);
  // 按 Today「我猜的，等你确认」：推断要活到用户醒来能看见、能点对/不对的时候。
  // 原口径次日 06:00 过期，而推断在凌晨 3 点生成——用户起床前就没了，确认环节形同虚设（cc 2026-12-07 交叉验证）。
  // 改为次日 24:00（观察日后一整天）；推断始终只进索引、不常驻，用户点「不对」即撤下。
  cutoff.setHours(48, 0, 0, 0);
  const factId = 'nightly-span-' + createHash('sha256').update(JSON.stringify([actor, dayKey])).digest('hex').slice(0, 32);
  if (state.facts.some(fact => fact.factId === factId) ||
      state.nightlyRuns?.some(run => run.actor === actor && run.inferenceId === factId)) return null;
  const points = currentNightlySources(state, actor, now).flatMap(fact => {
    if (!['stated', 'confirmed'].includes(fact.certainty || 'stated') || typeof fact.text !== 'string') return [];
    const at = Date.parse(memoryEvidenceAt(state, fact));
    if (!Number.isFinite(at) || at > now || localDayKey(at) !== dayKey) return [];
    const signals = pointSignals(fact.text, at);
    if (!Object.keys(signals).length) return [];
    return [{ at, signals, fact }];
  }).sort((a, b) => b.at - a.at);
  const inWindow = (point, name) =>
    evaluateCondition({ actor, condition: 'nightly.' + name, now: point.at }).satisfied;
  const before = points.filter(point => inWindow(point, 'morning'));
  const after = points.filter(point => inWindow(point, 'evening') ||
    (new Date(point.at).getHours() >= 22 && inWindow(point, 'night')));
  if (!before.length || !after.length || before[0].at === before[1]?.at || after[0].at === after[1]?.at) return null;
  const first = before[0], last = after[0];
  if (first.signals.conflict || last.signals.conflict) return null;
  const inferred = inferSpan({ before: first, after: last });
  if (inferred.trajectory === 'unclear') return null;
  const stamp = new Date(now).toISOString();
  return {
    factId, actor, text: '（我猜）' + dayKey + '早晚自述提示当天可能' + LABELS[inferred.trajectory] + '，中间过程待核对。',
    scope: 'global', theme: null, taskId: null, domain: '状态复盘', type: 'fact', subject: 'self',
    certainty: 'inferred', provenance: 'nightly_inference', source: 'nightly:' + dayKey,
    expiresAt: Math.min(+cutoff, first.fact.expiresAt ?? Infinity, last.fact.expiresAt ?? Infinity),
    version: 1, createdAt: stamp, updatedAt: stamp, evidenceAt: null,
    inferenceBasis: { ...inferred.basis, trajectory: inferred.trajectory, confidence: inferred.confidence,
      sourceIds: [first.fact.factId, last.fact.factId],
      fingerprints: [first.fact, last.fact].map(source => nightlySourceFingerprint(state, source)) },
  };
}
