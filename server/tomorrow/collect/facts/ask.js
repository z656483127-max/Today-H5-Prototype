// collect/facts/ask.js —— QA 卡 v2 提问-答复记录 → TCK 卡片素材（L4，QA-ANSWER-PROTOCOL-20261206 第五节 2）。
// answered → Fact kind 'qa_answer'，text = 问题 + 答案（"提了已解决"，一般不再出卡，除非结论变了）；
// skipped / expired → Fact kind 'qa_unanswered'（"提了没解决"的强信号）。
// 只读 askStore；读失败抛错（注册表统一捕获 → sourceRuns，不拖垮整体）。
import { createAskStore, asksStorePath } from '../../askStore.js';
import { answerTextOf } from '../../contracts/askCardV2.js';

export const ASK_FACT_SOURCE = 'ask';
export const ASK_FACT_TEXT_MAX = 2000;

export function askFacts({ actor, now = new Date(), limit = 50, env = process.env, store = null } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) throw new TypeError('askFacts: actor 必填（非空字符串）');
  const s = store || createAskStore({ filePath: asksStorePath(env) });
  const list = s.rawForActor({ actor, limit });
  if (!list.ok || !Array.isArray(list.items)) throw new Error('提问记录不可读');
  return list.items
    .filter((r) => r.status === 'answered' || r.status === 'skipped' || r.status === 'expired')
    .map((r) => {
    const title = (r.ask && Array.isArray(r.ask.questions) && r.ask.questions[0] && r.ask.questions[0].title) || '';
    if (r.status === 'answered') {
      return {
        id: 'ask:' + r.askId,
        source: ASK_FACT_SOURCE,
        kind: 'qa_answer',
        text: String(answerTextOf(r.ask, r.answers || []) || title).slice(0, ASK_FACT_TEXT_MAX),
        occurredAt: r.answeredAt || r.createdAt,
        ref: { askId: r.askId },
        meta: { conversationId: r.conversationId, status: r.status },
      };
    }
    const suffix = r.status === 'skipped' ? '（用户跳过）' : '（已过期）';
    return {
      id: 'ask:' + r.askId,
      source: ASK_FACT_SOURCE,
      kind: 'qa_unanswered',
      text: String('提问未回答：「' + title + '」' + suffix).slice(0, ASK_FACT_TEXT_MAX),
      occurredAt: r.answeredAt || r.createdAt,
      ref: { askId: r.askId },
      meta: { conversationId: r.conversationId, status: r.status },
    };
  });
}
