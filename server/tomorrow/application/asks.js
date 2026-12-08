// application/asks.js —— QA 卡 v2 答案回传编排（L4，QA-ANSWER-PROTOCOL-20261206 第四/五节）。
// 方式：规范化（L2 askUser）→ 落提问记录（L3 askStore）；答案对照存储校验，不信前端。
// 时间：askId 服务端生成（AI 不提供）；只有 pending 能答；同内容幂等 200，不同内容 409。
// 归属：askId 不属于本人 → 404（不泄露存在性）。
import { createAskStore, newAskId, asksStorePath, qaCardV2Enabled } from '../askStore.js';
import { normalizeAskInput, validateAskAnswers, legacyAsksToV2 } from '../contracts/askCardV2.js';
import { validMessageKey } from '../messageStore.js';

export { qaCardV2Enabled };

const invalid = (message) => ({ ok: false, code: 'invalid_input', message });

// 生成入口：规范化提问结构（过"结构闸门"）→ 生成 askId → 落 pending 记录。
// input 三种形态都收：已是 v2（version===2）· 新形状 {questions} · 旧选项卡数组 {asks}。
export function recordAsk({ actor, conversationId, input, id, store = null } = {}) {
  if (typeof actor !== 'string' || !actor) return invalid('actor 必填');
  if (typeof conversationId !== 'string' || !conversationId) return invalid('conversationId 必填');
  let normalized;
  if (input && input.version === 2 && Array.isArray(input.questions)) {
    normalized = { ok: true, ask: input };
  } else if (input && Array.isArray(input.asks)) {
    normalized = legacyAsksToV2(input.asks);
  } else {
    normalized = normalizeAskInput(input || {});
  }
  if (!normalized.ok) return normalized;
  const s = store || createAskStore({ filePath: asksStorePath() });
  return s.record({ askId: id || newAskId(), actor, conversationId, ask: normalized.ask });
}

// 答案回传：结构校验（协议第四节表格）→ messageId 格式校验 → 存储裁决（幂等/409/404）。
export function answerAsk({ actor, askId, body, store = null } = {}) {
  if (typeof actor !== 'string' || !actor) return invalid('actor 必填');
  if (typeof askId !== 'string' || !/^ask_[0-9a-f]{16}$/.test(askId)) return invalid('askId 非法');
  if (!body || typeof body !== 'object' || Array.isArray(body)) return invalid('请求体必须是对象');
  const skipped = body.skipped === true;
  const messageId = body.messageId === undefined || body.messageId === null ? null : body.messageId;
  if (messageId !== null && !validMessageKey(messageId)) {
    return { ok: false, code: 'ask.invalid_answer', message: 'messageId 格式不合法' };
  }
  const s = store || createAskStore({ filePath: asksStorePath() });
  if (skipped) {
    if (body.answers !== undefined && body.answers !== null) return { ok: false, code: 'ask.invalid_answer', message: '跳过时不得带 answers' };
    return s.answer({ askId, actor, answers: null, messageId, skipped: true });
  }
  const current = s.get({ askId, actor });
  if (!current.ok) return current;
  if (!current.record) return { ok: false, code: 'ask.not_found', message: '提问不存在' };
  const validated = validateAskAnswers(current.record.ask, body.answers);
  if (!validated.ok) return validated;
  return s.answer({ askId, actor, answers: body.answers, messageId, skipped: false });
}

// 会话内最近提问记录（前端刷新恢复卡片状态；读时计算过期）。
export function listAsks({ actor, conversationId, limit, store = null } = {}) {
  if (typeof actor !== 'string' || !actor) return invalid('actor 必填');
  if (typeof conversationId !== 'string' || !conversationId) return invalid('conversationId 必填');
  const s = store || createAskStore({ filePath: asksStorePath() });
  return s.list({ actor, conversationId, limit });
}
