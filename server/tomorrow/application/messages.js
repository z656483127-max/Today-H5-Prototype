// 消息会话应用服务（L4）：消息页读取与表情叠加；入口只调本服务。
import { createMessageStore, MAIN_CONVERSATION, validMessageKey } from '../messageStore.js';
export { createMessageStore, MAIN_CONVERSATION };
export { defaultFeedbackStore } from '../feedback.js';
export { withMessageReactions } from '../messageReactions.js';

// 指令型对话轮落账（cc 2026-12-06，DSH 代码审计 ⑥）：「记住：X」「X 别再提了」前端直写记忆/禁忌口，
// 不经 /api/chat——这一轮不进消息账本，聊天记录与记忆账本对不上（换设备/刷新后这轮对话消失）。
// 写成功后由服务端把"用户原话 + 服务端拼的回执"按同一 turnId 落进会话（回执 mode=rule，不是模型说的）。
// 尽力而为：落账失败不回滚已成功的记忆写入，结果里如实带 turnRecorded:false。
export function recordCommandTurn(actor, turn, replyText) {
  if (!turn || typeof turn !== 'object') return null;
  const conversationId = turn.conversationId ?? MAIN_CONVERSATION;
  const turnId = typeof turn.turnId === 'string' ? turn.turnId : '';
  const utterance = typeof turn.utterance === 'string' ? turn.utterance.trim().slice(0, 2000) : '';
  if (!validMessageKey(conversationId) || !validMessageKey('user-' + turnId) || !turnId || !utterance) return { ok: false, code: 'messages.invalid_input' };
  try {
    const store = createMessageStore();
    const user = store.append({ actor, conversationId, id: 'user-' + turnId, role: 'user', text: utterance });
    if (!user.ok) return user;
    return store.append({ actor, conversationId, id: 'assistant-' + turnId, role: 'assistant', text: replyText, mode: 'rule' });
  } catch { return { ok: false, code: 'messages.storage_error' }; }
}
