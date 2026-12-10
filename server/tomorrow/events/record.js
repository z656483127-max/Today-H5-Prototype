import { recentEventKeys, previousMemoryEvent, appendObservation, appendFeedbackEvent, eventsForTarget, deleteEvent } from '../../store/eventJournal.js';
import { eventIdOf, identityKeyOf, refineLink, localDayKey, personKeyOf, hash16 } from './identity.js';
import { bumpDayState, moodOf, bodyStateOf } from './state.js';
import { eventObservation } from './observation.js';
import { normalizeEventContract } from './contract.js';
import { eventContractV2Enabled } from '../pipelineFlags.js';
import { candidatePipelineEnabled, getPublishedSource, publishCandidate } from '../candidatePipeline.js';
import { behaviorTagsOf } from '../judge/behaviorTag.js';
import { chatTurnSourceKey, voiceTurnSourceKey } from '../judge/eventSource.js';
import { validNewFeedbackId } from '../feedbackId.js';
import { computeFourHashes } from '../fourHashes.js';
export { deleteEvent, retireFeedbackProjection } from '../../store/eventJournal.js';

const candidateEvent = input => !input.forceNew && ['chat','voice','calendar','relation','memory'].includes(input.channel);
const nowIso = () => new Date().toISOString();

function publishSource(actor, channel, eventId, {payload, tags, contract}) {
  const prior = getPublishedSource({actor, sourceKind:'event', sourceId:eventId});
  if (!prior.ok) return prior;
  if (prior.publication) return prior.publication;
  return publishCandidate({actor, sourceKind:'event', sourceId:eventId, source:{id:eventId,name:'本机事件观察',channel}, payload,
    routeHints:{suppressed:tags.T4?.trust === 'denied' || tags.T4?.certainty === 'denied'}, target:{type:'event',id:eventId}, contract});
}

function updateDayState(actor, channel, text, tags, recordedAt) {
  // 期三：事件自动更新全局状态（落库 G4-G6，仅亲口说，不推测）
  // 自查修正：relationRecent 与订阅表口径一致——含人即更新，不限深度（relation.recent 订阅 persons 非空）
  const persons = tags.T2 && Array.isArray(tags.T2.value) ? tags.T2.value : [];
  if (persons.length) {
    try { bumpDayState({ actor, field: 'relationRecent', value: { persons: persons.map((p) => (p && p.name) || p), channel, at: String(recordedAt) } }); } catch(_) {}
  }
  // Reversible product feedback must not create an independent, irreversible day-state inference.
  // Memory health is projected from its current, owner-scoped fact on read.
  // A task, an old version or a third-party quotation cannot assert the owner's state.
  const selfReport = channel === 'chat' || channel === 'voice' ? text : null;
  const mood = moodOf(selfReport);
  if (mood) { try { bumpDayState({ actor, field: 'mood', value: { value: mood, at: String(recordedAt) } }); } catch(_) {} }
  const body = bodyStateOf(selfReport);
  if (body) { try { bumpDayState({ actor, field: 'bodyState', value: { value: body, at: String(recordedAt) } }); } catch(_) {} }

}

export function recordEvent(input = {}, { planRunText, links = {} } = {}) {
  const { actor, channel, occurredAt, recordedAt = nowIso(), text = null, depth = 'shallow', project = [], forceNew = false, sourceKey = null, memoryId = null } = input;
  if (!actor || !channel) return { ok: false, error: 'actor/channel required' };
  const tags = behaviorTagsOf(input, planRunText);
  if (input.type === 'Event') tags.collection = {type:'Event', source:'collect', why:'explicit collection type',...(typeof input.collectionSource==='string'?{originSource:input.collectionSource}:{}),...(Array.isArray(input.collectionEntities)?{entityRefs:input.collectionEntities}:{})};
  const t1 = (tags.T1 && tags.T1.value) || '';
  const t2 = (tags.T2 && Array.isArray(tags.T2.value)) ? personKeyOf(tags.T2.value) : '';
  const t3 = (tags.T3 && tags.T3.dayKey) || '';
  const t5 = (tags.T5 && tags.T5.value) || '';
  // 规则1 序号：四项全空（纯寒暄）时各自独立——seq 用文本 hash + 时间毫秒（同天同句同毫秒才会撞，可忽略）
  const seq = (!t1 && !t2 && !t3 && !t5) ? hash16(String(text || '') + '|' + String(recordedAt)) : '';
  const identityKey = sourceKey || (memoryId
    ? [t1,t2,t3,t5,'memory:' + memoryId].join('|')
    : identityKeyOf({ topicKey: t1, personKey: t2, dayKey: t3, intentKey: t5, recordedDay: localDayKey(recordedAt), seq }));
  const eventId = forceNew
    ? 'evt-' + hash16('evt|' + String(actor || '') + '|' + identityKey + '|' + String(recordedAt) + '|' + Math.random().toString(36).slice(2, 8))
    : eventIdOf(actor, identityKey);


  try {
    const prior = recentEventKeys(actor);
    const link = refineLink({ newKey: identityKey, existingEvents: prior, now: Date.now(), topicKey: t1, personKey: t2 });
    const previous = links.previousMemory && previousMemoryEvent(actor, text, links.previousMemory);
    const supersedes = input.supersedes || previous || link.supersedes;
    const observation = eventObservation(input, recordedAt);
    // G3 ①：事件对象 23 字段（开关默认关；关时 contract=null，落库列保持 NULL/0）。
    const contract = eventContractV2Enabled()
      ? normalizeEventContract({
        ...input, eventId, identityKey, fact: text == null ? '' : String(text), occurredAt,
        createdAt: recordedAt, freshUntil: observation.freshUntil, channel,
        sourceId: input.sourceId ?? channel,
      }, { now: Date.parse(recordedAt) })
      : null;
    const publish = input.publish !== false && candidatePipelineEnabled() && candidateEvent(input);
    // A5 四哈希：新建事件 content=text（null→''）、parentContent=null、version=1、at=recorded_at 的 epoch ms。
    const eventAt = Date.parse(String(recordedAt));
    const computed = Number.isFinite(eventAt)
      ? computeFourHashes({ content: text == null ? '' : String(text), parentContent: null, version: 1, actor, at: eventAt })
      : null;
    const hashes = computed && computed.ok ? computed.hashes : null;
    const appended = appendObservation({ eventId, actor, identityKey, channel, occurredAt, recordedAt, text, tags,
      depth, supersedes, observation, project, taskId: links.taskId, hashes, collectType:input.type, contract }, {
      publish: publish ? source => publishSource(actor, channel, eventId, { ...source, contract }) : undefined,
      updateState: () => updateDayState(actor, channel, text, tags, recordedAt),
    });
    const persisted = appended && appended.hashes ? appended.hashes : hashes;
    return { ok: true, eventId, identityKey, supersedes, linkMode: link.mode,
      ...(persisted ? { hashes: persisted } : {}),
      ...(contract ? { eventContract: contract } : {}),
      ...(publish ? {candidateAdmission: appended && appended.candidateAdmission} : {}) };
  } catch (error) {
    return { ok: false, code: error.code==='collect.event_conflict'?'collect.event_conflict':error instanceof RangeError ? 'invalid_input' : 'event_write_failed', error: String(error?.message || error) };
  }
}

// 已确认语音笔记的转写 → 事件层（163 版实现，保留给语音笔记入口 application/voiceNotes.js）。
// @deprecated 聊天轮：不要再用本函数写聊天/实时语音轮事件（R-01 双写根因）。聊天轮唯一入口是
// application/chat.js → store/eventCommands.recordChatTurn/recordVoiceTurn（158 主链，带 T1-T9 标签、
// anchor 锚点、行为/日状态投影、候选管线接线）。本函数仅保留给已确认语音笔记（voice-note id 幂等）。
// 两套并存的后果是同一句话两行、sourceKey 不同：chat|<conv>|<turnId>|user（158）与
// utterance:chat:<conv>:<messageId>（本函数）；历史存量仍会被 retireChatTurnEvents 两代一起墓碑。
// sourceKey 绑定消息号/语音笔记 id，同一原文重试/重放幂等（同 eventId 不重复插行）；写失败不阻断入口。
export function recordUtteranceEvent({ actor, channel = 'chat', text, messageId, conversationId = null, occurredAt } = {}) {
  const ch = channel === 'voice' ? 'voice' : 'chat';
  if (typeof actor !== 'string' || !actor.trim() || typeof text !== 'string' || !text.trim()
    || typeof messageId !== 'string' || !messageId || messageId.length > 200) {
    return { ok: false, code: 'invalid_input' };
  }
  const at = Number.isFinite(occurredAt) ? new Date(occurredAt).toISOString()
    : (typeof occurredAt === 'string' && Number.isFinite(Date.parse(occurredAt)) ? new Date(Date.parse(occurredAt)).toISOString() : nowIso());
  const sourceKey = 'utterance:' + ch + ':' + (conversationId ? String(conversationId) + ':' : '') + String(messageId);
  try {
    // publish:false —— 先把聊天/语音写进事件层（行为标签/维度/日状态可消费）；是否把每句聊天再派生成
    // candidatePipeline 候选由该管线自身批次决定（默认关），不在本 P2 修复里顺带改变推送侧候选面。
    const result = recordEvent({ actor: actor.trim(), channel: ch, text: text.trim(), occurredAt: at, recordedAt: at, sourceKey, publish: false });
    if (!result || result.ok !== true) return { ok: false, code: (result && (result.code || result.error)) || 'event_write_failed' };
    return { ok: true, eventId: result.eventId, channel: ch };
  } catch {
    return { ok: false, code: 'event_write_failed' };
  }
}

export function recordFeedbackEvent({ actor, feedbackId, allowReplay = true, ...event }) {
  const digest = event.tags?.T4?.feedbackDigest;
  if (!actor || !validNewFeedbackId(feedbackId) || !digest) return { ok:false, code:'invalid_input' };
  const sourceKey = '||||feedback:' + hash16(feedbackId);
  return appendFeedbackEvent({ actor, feedbackId, allowReplay, digest, recordedAt:event.recordedAt, eventId:eventIdOf(actor,sourceKey) }, () =>
    recordEvent({ ...event, actor, channel:'feedback', sourceKey, project:[{target:'judgment', targetId:feedbackId}] }));
}

// 「删除原话」同步事件层（P0-1 配套 / R-02 修正）：聊天/语音事件带原文，消息被就地墓碑后事件正文也必须可删。
// 事件 id 由轮级 sourceKey 确定性派生，这里无需扫表即可精确墓碑该轮（id 不存在时幂等无操作）。
//
// R-02（事件层 P1，2026-12-09）：事件层存在两代 sourceKey 形状，删除原话必须两代一起墓碑——
//   158 主链（现行）：chatTurnSourceKey = chat|<conv>|<turnId>|user；voiceTurnSourceKey = voice|<conv>|<turnId>|user
//   163 旧写入器（已从 chat/turn.js 移除，但线上存量仍在）：utterance:chat:<conv>:<messageId> / utterance:voice:<conv>:<messageId>
// 旧实现只按 158 两键删除，163 的 utterance: 行原文继续留在事件层（线上 136 轮双写 → 删原话后仍可读回全文，
// 隐私承诺不成立）。这里把 163 形状也纳入确定性删除，存量与新写都能清干净。
export function retireChatTurnEvents({ actor, conversationId, messageId } = {}) {
  if (!actor || typeof messageId !== 'string') return { ok: false, error: 'actor/messageId required' };
  const turnId = messageId.startsWith('user-') ? messageId.slice('user-'.length) : null;
  if (!turnId) return { ok: true, removed: [] };
  const convPrefix = conversationId ? String(conversationId) + ':' : '';
  const removed = [];
  for (const sourceKey of [
    chatTurnSourceKey({ conversationId, turnId, role: 'user' }),
    voiceTurnSourceKey({ conversationId, turnId }),
    'utterance:chat:' + convPrefix + messageId,
    'utterance:voice:' + convPrefix + messageId,
  ]) {
    if (!sourceKey) continue;
    const eventId = eventIdOf(actor, sourceKey);
    const result = deleteEvent({ actor, eventId, reason: 'user_forgot_raw' });
    if (result.ok) removed.push(eventId);
  }
  return { ok: true, removed };
}

// 真删级联（施工任务书 §四）：删除某条记忆/任务/关系 →
//   projections 反查 event_id → 墓碑（text 置 NULL + deleted_at）→ 级联删投影 → 删除动作记 system 事件
export function cascadeDelete({ actor, target, targetId, reason = 'user_explicit' } = {}) {  if (!actor || !target || targetId == null) return { ok: false, error: 'actor/target/targetId required' };
  const removed = [];
  try {
    const projs = eventsForTarget(actor, target, targetId);
    for (const p of projs) {
      const r = deleteEvent({ actor, eventId: p.event_id, reason });
      if (r.ok) removed.push(p.event_id);
    }
    // 删除动作本身记一条 system 事件（墓碑外的审计痕迹）
    recordEvent({
      actor, channel: 'system', occurredAt: nowIso(),
      text: '删除：' + target + '/' + String(targetId),
      tags: {}, depth: 'shallow', forceNew: true,
    });
    return { ok: true, removed };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}
