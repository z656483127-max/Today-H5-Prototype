import { storeForOwner } from '../authn/ownerStore.js';
import { createMemoryStore } from '../memory.js';
import { injectableFacts } from '../memory/extractConfirmation.js';
import { residentOf } from '../memory/tier.js';
import { assembleSystemDynamic, buildIndexSection, parseRetrievalFactIds } from '../memory/inject.js';
import { retrieveMemory } from '../memory/retrieve.js';
import { listEventsFor } from '../discovery/eventReader.js';
import { createRelationStore } from '../relationGraph.js';
import { getPersona } from '../persona.js';
import { prepareReply } from './reply.js';
import { modelNowText } from '../businessDay.js';
import { createAskStore, asksStorePath, qaCardV2Enabled, ASK_CONTEXT_LIMIT } from '../askStore.js';
import { isOpenTask, sortOpenTasks } from '../taskOpen.js';
import { localTimeText } from '../businessDay.js';

function readOwnerUserName(actor) {
  try {
    const prefs = storeForOwner(actor).explicitPrefs.listByOwner(actor) || [];
    for (const p of prefs) {
      const m = /^称呼：(.+)$/.exec(String(p.text || '').trim());
      if (m && m[1].trim()) return m[1].trim();
    }
  } catch (_) { /* 偏好读失败只影响称呼，退回 '你' */ }
  return '你';
}

// O17 助手人格：助手自称名从 persona 域读（仅用户确认起名后落库）；未起名/读失败退回 'Tomorrow'。
function readAgentPersonaName(actor) {
  try {
    const p = getPersona(storeForOwner(actor), actor);
    if (p && p.ok && p.persona && p.persona.name) return p.persona.name;
  } catch (_) { /* 人格读取失败只影响助手自称名，退回默认 */ }
  return 'Tomorrow';
}

// P0-1 接线：用户选的 4 档 style（persona 域，已落库）读入 reply 动态段。
// 读失败/无记录/空值 → null（reply 侧 personaStyleSegment fail-closed 不注入），风格读取不影响其他链路段。
function readOwnerPersonaStyle(actor) {
  try {
    const p = getPersona(storeForOwner(actor), actor);
    if (p && p.ok && p.persona && typeof p.persona.style === 'string' && p.persona.style) return p.persona.style;
  } catch (_) { /* 人格读取失败只影响风格段，退回不注入 */ }
  return null;
}

function loadOwnerMemories(actor, userText) {
  try {
    const mem = createMemoryStore();
    const g = mem.list({ actor, scope: 'global' });
    if (!g.ok) return null;
    // 完整 fact（含 subject/certainty 新坐标，旧数据缺省 self/stated）
    const facts = injectableFacts(actor, g.items);
    // 按需检索（R1-R5）：主题键 + 关系人名
    let personNames = [];
    try {
      const rs = createRelationStore();
      const g = rs.grouped(actor);
      for (const depth of Object.keys(g.groups || {})) {
        for (const e of (g.groups[depth] || [])) {
          [e.from, e.to].forEach((n) => { if (n && n !== '我' && n !== actor) personNames.push(n); });
        }
      }
    } catch (_) {}
    // G4 消费侧（多 agent C 接力）：读历史「检索命中」事件 → 被检索的 fact 排到其主题组最前（「最近被用到」）
    let retrievalTexts = [];
    try {
      const evs = listEventsFor(actor, { limit: 60 });
      for (const e of evs) {
        if (e && e.channel === 'system' && e.text && e.text.indexOf('检索命中：') === 0) {
          retrievalTexts.push(...parseRetrievalFactIds(e.text));
        }
      }
    } catch(_) {}
    const index = buildIndexSection(facts, { retrievalTexts });
    const ret = retrieveMemory({ facts, userText, personNames, indexOmitted: index.indexOmitted });
    return assembleSystemDynamic({
      residents: residentOf(facts),
      allFacts: facts,
      retrieved: ret.items,
      reasonText: (ret.reasons[0] || '').replace(/^R\d+-/, ''),
      nowText: modelNowText(),
      userName: readOwnerUserName(actor),
      agentName: readAgentPersonaName(actor),
      index,
    });
  } catch (_) {
    return null;
  }
}

// 11b QA 卡 v2：已答/跳过提问 → 系统提示段（协议第五节 1）。
// answered：用户已回答你的提问：「T」→ L（选项）；补充：X。
// skipped：用户跳过了：「T」，不要再追问同一件事
// 只注入 askStore 内容，不改消息本身；读失败/开关关 → null（不影响对话）。
export function askContextText(records) {
  const lines = [];
  for (const r of Array.isArray(records) ? records : []) {
    if (!r || !r.ask || !Array.isArray(r.ask.questions) || !r.ask.questions.length) continue;
    const title = String(r.ask.questions[0].title || '');
    if (!title) continue;
    if (r.status === 'skipped') {
      lines.push('用户跳过了：「' + title + '」，不要再追问同一件事');
      continue;
    }
    if (r.status !== 'answered') continue;
    const q = r.ask.questions[0];
    const ans = (Array.isArray(r.answers) ? r.answers : []).find((a) => a && a.qid === q.qid) || null;
    if (!ans) continue;
    const labels = (Array.isArray(ans.optionIds) ? ans.optionIds : [])
      .map((id) => { const o = (Array.isArray(q.options) ? q.options : []).find((x) => x.id === id); return o ? o.label : id; });
    let main = '';
    if (labels.length) main = labels.join('、') + '（选项）';
    else if (typeof ans.other === 'string' && ans.other) main = ans.other + '（补充）';
    else if (typeof ans.text === 'string' && ans.text) main = ans.text + '（文字回答）';
    else if (typeof ans.time === 'string' && ans.time) main = ans.time + '（时间）';
    if (!main) continue;
    const other = (typeof ans.other === 'string' && ans.other && labels.length) ? '；补充：' + ans.other + '。' : '。';
    lines.push('用户已回答你的提问：「' + title + '」→ ' + main + other);
  }
  return lines.join('\n');
}

function loadOwnerAskContext(actor, conversationId) {
  if (!conversationId || !qaCardV2Enabled()) return null;
  try {
    const store = createAskStore({ filePath: asksStorePath() });
    const r = store.recentResolved({ actor, conversationId, limit: ASK_CONTEXT_LIMIT });
    if (!r.ok || !r.items.length) return null;
    return askContextText(r.items.slice().reverse());
  } catch (_) { /* 提问记录读失败只影响注入，不阻断对话 */ }
  return null;
}

// 对话出口的任务视图（cc 2026-12-06 全链审计）：任务存储里有、对话里看不到 = 断点——新开对话问
// "我明天要做什么"，助手只能说"看不到你的任务清单"。这里给最多 8 条未完成任务（与今天卡片同一口径），
// 只读；改/删仍走任务页。读失败 = 不注入（不影响对话）。
export const TASK_CONTEXT_LIMIT = 8;
export function taskContextText(tasks, limit = TASK_CONTEXT_LIMIT) {
  const open = sortOpenTasks((Array.isArray(tasks) ? tasks : []).filter(isOpenTask)).slice(0, limit);
  if (!open.length) return null;
  const lines = open.map((t) => {
    const name = String(t.name || t.title || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!name) return null;
    const due = Number.isFinite(Number(t.dueAt)) && t.dueAt ? localTimeText(Number(t.dueAt)) : '';
    const tags = [due ? '截止 ' + due : '', t.disposition === 'deferred' ? '已延后' : ''].filter(Boolean).join('，');
    return '- ' + name + (tags ? '（' + tags + '）' : '');
  }).filter(Boolean);
  if (!lines.length) return null;
  return '【他在任务页的未完成事项（按截止先后，只读）】\n' + lines.join('\n') +
    '\n问到"我要做什么/有什么安排/提醒还在不在"就按这份清单答；清单里没有的别编。改时间或删除你在聊天里做不了，告诉他任务页可完成/延后，也能取消/删除/改时间。';
}
function loadOwnerTaskContext(actor) {
  try { return taskContextText(storeForOwner(actor).tasks.list({ limit: 50 })); }
  catch (_) { return null; } // 任务读失败只影响注入，不阻断对话
}

export function prepareOwnerReply({ actor, text, history, taskTurns, replay, noTools, toolContext = null, thinking, conversationId = null }) {
  const memory = replay ? null : loadOwnerMemories(actor, text);
  const personaStyle = replay ? null : readOwnerPersonaStyle(actor);
  const askContext = replay ? null : loadOwnerAskContext(actor, conversationId);
  const taskContext = replay ? null : loadOwnerTaskContext(actor);
  return prepareReply({ history, taskTurns, replay, memory, noTools, toolContext, thinking, personaStyle, askContext, taskContext });
}
