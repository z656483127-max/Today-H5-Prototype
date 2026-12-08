// H3 影子回流（OWN 规则版，非 user_state）：actor+topic 作用域 + TTL + 版本。
// 影子 = 计算建议（shadow）；是否叠加到呈现由 feedbackDecision.applyFeedbackDecision 决定——
// 当前对 give_now 生效（降为 give_brief，撤回反馈即恢复），不再是"只建议不生效"（口径修正：以代码为准）。
// 作用域：actor + theme(=topicKey) 精确匹配；仅 kind='not_interested' 驱动（dismiss 只作用于单卡，不进影子）。
// 撤回 = feedback 记录删除后影子自动不再命中（读实时 feedback 列表，无独立影子状态）。
import { createHash } from 'node:crypto';

export const SHADOW_VERSION = 2;
export const DEFAULT_SHADOW_TTL_MS = 7 * 24 * 3600 * 1000;

import { normalizeTopicText } from './judge/topicText.js';
import { feedbackAttributionOf, FEEDBACK_AXIS_LABEL } from './judge/feedbackSignals.js';
export { normalizeTopicText };

// 主题键：规范化文本的 sha256 前 16 位；无有效内容 → null（不参与影子）
export function topicKey(text) {
  const n = normalizeTopicText(text);
  if (!n || n.length < 2) return null;
  return createHash('sha256').update('topic-v2|'+n).digest('hex').slice(0, 16);
}

// 从 task 提取主题文本：result.items[].what 连接（优先）；无则回退原文 description
export function topicTextOfTask(task) {
  const r = task && task.result ? task.result : null;
  const items = r && Array.isArray(r.items) ? r.items.map((i) => (i && typeof i.what === 'string' ? i.what : '')).filter(Boolean) : [];
  if (items.length) return items.join(' ');
  return (task && typeof task.description === 'string' && task.description) || '';
}

// 影子判定：只读 feedback 列表 + 计算建议，不写任何状态
export function shadowFor({ store, actor, task, now = Date.now, ttlMs = DEFAULT_SHADOW_TTL_MS }) {
  const key = topicKey(topicTextOfTask(task));
  if (!key) return { version: SHADOW_VERSION, downgraded: false, reason: 'no_topic', matchedFeedbackIds: [], expiresAt: null };
  const nowMs = typeof now === 'function' ? now() : now;
  if (typeof actor !== 'string' || !actor.trim() || !Number.isFinite(nowMs) || !Number.isFinite(ttlMs) || ttlMs < 0) return { version:SHADOW_VERSION, downgraded:false, reason:'invalid_shadow_context', matchedFeedbackIds:[], expiresAt:null };
  const active = store
    .listFeedback({ actor, theme: key })
    .filter((f) => {
      const age=nowMs-new Date(f.createdAt).getTime();
      return f.actor===actor && f.theme===key && f.kind==='not_interested' && Number.isFinite(age) && age>=0 && age<ttlMs;
    });
  if (!active.length) {
    return { version: SHADOW_VERSION, downgraded: false, reason: 'no_active_shadow_feedback', matchedFeedbackIds: [], expiresAt: null, attribution: null, push: 'none' };
  }
  const oldest = active.reduce((a, b) => (new Date(a.createdAt) < new Date(b.createdAt) ? a : b));
  const expiresAt = new Date(new Date(oldest.createdAt).getTime() + ttlMs).toISOString();
  // P0-5：原因码（12 类）决定这条反馈"归属谁、还推不推"——内容/相关性/选量偏多 → 降档；
  // 表述/紧急程度 → 降档（内容本身不判错）；嫌少/产品问题类 → 不改内容推送（归因到产品，别误杀内容）。
  const attribution = feedbackAttributionOf(active.map((f) => f.reasonCode));
  if (attribution && attribution.action === 'none') {
    return {
      version: SHADOW_VERSION,
      downgraded: false,
      reason: '同主题反馈归因「' + (FEEDBACK_AXIS_LABEL[attribution.axis] || '反馈') + '」（不是内容问题）：不压内容推送，可撤回',
      matchedFeedbackIds: active.map((f) => f.feedbackId),
      expiresAt,
      attribution,
      push: 'none',
    };
  }
  const reason = attribution
    ? '同主题反馈归因「' + (FEEDBACK_AXIS_LABEL[attribution.axis] || '反馈') + '」' +
      (attribution.action === 'skip' ? '：该主题本次不再推，可撤回' : '：已调整呈现，可撤回') +
      '（' + active.length + ' 条在有效期内）'
    : '同主题反馈生效（' + active.length + ' 条 not_interested 在有效期内）：已调整呈现，可撤回';
  return {
    version: SHADOW_VERSION,
    downgraded: true,
    reason,
    matchedFeedbackIds: active.map((f) => f.feedbackId),
    expiresAt,
    attribution,
    push: attribution ? attribution.action : 'brief',
  };
}
