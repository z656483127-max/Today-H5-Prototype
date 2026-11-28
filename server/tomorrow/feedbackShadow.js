// H3 影子回流（OWN 规则版，非 user_state）：actor+topic 作用域 + TTL + 版本。
// 影子 = 计算建议（shadow）；是否叠加到呈现由 feedbackDecision.applyFeedbackDecision 决定——
// 当前对 give_now 生效（降为 give_brief，撤回反馈即恢复），不再是"只建议不生效"（口径修正：以代码为准）。
// 作用域：actor + theme(=topicKey) 精确匹配；仅 kind='not_interested' 驱动（dismiss 只作用于单卡，不进影子）。
// 撤回 = feedback 记录删除后影子自动不再命中（读实时 feedback 列表，无独立影子状态）。
import { createHash } from 'node:crypto';

export const SHADOW_VERSION = 2;
export const DEFAULT_SHADOW_TTL_MS = 7 * 24 * 3600 * 1000;

// 规范化：去掉时间表达/联系方式长数字/标点空白，保留核心名词与动作 → 同类输入归一同主题
export function normalizeTopicText(text) {
  return String(text || '')
    .replace(/(大后天|今天|明天|后天|下周|本周|这周|下个月|本月|月底|周一|周二|周三|周四|周五|周六|周日|星期[一二三四五六日天])/g, ' ')
    .replace(/(上午|下午|晚上|中午|早晨|凌晨|傍晚|夜里|早上)/g, ' ')
    .replace(/\b\d{1,2}[:：]\d{2}\b/g, ' ')
    .replace(/\d+(\.\d+)?(点|时|分|秒|日|月|年)/g, ' ')
    .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, ' ')
    .replace(/[，。！？、,.!?;；:：'"“”‘’()（）【】\[\]·\-—_/\\]/g, ' ')
    .replace(/\s+/g, '')
    .toLowerCase();
}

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
    return { version: SHADOW_VERSION, downgraded: false, reason: 'no_active_shadow_feedback', matchedFeedbackIds: [], expiresAt: null };
  }
  const oldest = active.reduce((a, b) => (new Date(a.createdAt) < new Date(b.createdAt) ? a : b));
  const expiresAt = new Date(new Date(oldest.createdAt).getTime() + ttlMs).toISOString();
  return {
    version: SHADOW_VERSION,
    downgraded: true,
    reason: '同主题反馈生效（' + active.length + ' 条 not_interested 在有效期内）：已调整呈现，可撤回',
    matchedFeedbackIds: active.map((f) => f.feedbackId),
    expiresAt,
  };
}
