import { storeForOwner } from '../authn/ownerStore.js';
import { createMemoryStore, tokenizeCjkBigrams } from '../memory.js';
import { injectableFacts } from '../memory/extractConfirmation.js';
import { residentOf } from '../memory/tier.js';
import { assembleSystemDynamic, buildIndexSection, parseRetrievalFactIds } from '../memory/inject.js';
import { retrieveMemory } from '../memory/retrieve.js';
import { listEventsFor } from '../discovery/eventReader.js';
import { createRelationStore } from '../relationGraph.js';
import { personNodesFromEdges } from '../memory/relationExtract.js';
import { getPersona } from '../persona.js';
import { replyStyleOf, replyStyleText } from '../replyStyle.js';
import { defaultFeedbackStore } from '../feedback.js';
import { prepareReply } from './reply.js';
import { recentChanges } from '../memory/recentChanges.js';
import { modelNowText } from '../businessDay.js';
import { createAskStore, asksStorePath, qaCardV2Enabled, ASK_CONTEXT_LIMIT } from '../askStore.js';
import { isOpenTask } from '../taskOpen.js';
import { taskSalience, rankBySalience } from '../taskSalience.js';
import { localTimeText, businessDayKey } from '../businessDay.js';
import { createMessageStore } from '../messageStore.js';
import { selectEpisodes, episodeContextText } from '../memory/episodes.js';
import { readSummary, isSensitiveMemory } from '../memory/summaryService.js';
import { searchOwnerMemory, searchOwnerMemoryHybrid } from '../memory/searchTool.js';
import { cachedSemanticRecall } from '../memory/semanticIndex.js';
import { conceptHitsFor, isPollutionFact } from '../memory/conceptLexicon.js';
import { buildTopicCatalog } from '../memory/topicCatalog.js';
import { listMemoryTopics } from '../memory/topicBrowse.js';
import { rrfFuse, CONCEPT_RECALL_WEIGHTS } from '../memory/fusion.js';
import { updateMemoryByTool, forgetMemoryByTool } from '../memory/memoryTools.js';
import { detectFactEpisodeConflicts, conflictNoteText } from '../memory/conflictReconcile.js';
import { withMaterialAnalysisGuide } from './materialAnalysis.js';
import { reminderContextText, upcomingReminderItems } from './receiptStatus.js';
import { buildWorkingSet, workingSetEnabled } from './workingSet.js';
import { listNotifications } from '../workDeliveryStore.js';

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
  let persona = null;
  try {
    const p = getPersona(storeForOwner(actor), actor);
    if (p && p.ok && p.persona && typeof p.persona.style === 'string' && p.persona.style) persona = p.persona.style;
  } catch (_) { /* 人格读取失败只影响风格段，退回不注入 */ }
  return persona;
}

// 反馈学习层第三步：从他的「有帮助/不对（太啰嗦…）」和他直接说的「太长了/详细点」学说话口味；没信号 = 空串（注入逐字不变）
function readLearnedStyle(actor) {
  try {
    const fb = defaultFeedbackStore().listFeedback({ actor });
    const said = createMessageStore().userEpisodes({ actor, limit: 300 });
    return replyStyleText(replyStyleOf(fb, said));
  } catch (_) { return ''; }
}

// 内容检索的停用二元组：问句骨架词，单靠它们重合不算相关
const CONTENT_STOP = new Set(['什么', '怎么', '一下', '可以', '我的', '你的', '现在', '今天', '明天', '帮我', '给我', '有没', '没有',
  '一个', '这个', '那个', '还有', '我们', '你们', '他们', '的话', '是不', '不是', '吗吧', '一点', '点啥', '干点', '推荐', '觉得']);

function loadOwnerMemories(actor, userText, conversationId = null) {
  try {
    const mem = createMemoryStore();
    const g = mem.list({ actor, scope: 'global' });
    if (!g.ok) return null;
    // 完整 fact（含 subject/certainty 新坐标，旧数据缺省 self/stated）
    // 2026-12-14 语义补偿：系统完成记录（「我替你办成了：…」）不是关于用户的事实 → 不进常驻/索引/召回（只过滤不删）。
    const facts = injectableFacts(actor, g.items).filter((f) => !isPollutionFact(f));
    // 按需检索（R1-R5）：主题键 + 关系人名
    let personNames = [];
    let personNodes = [];
    try {
      const rs = createRelationStore();
      const g = rs.grouped(actor);
      const edges = Object.values(g.groups || {}).flat();
      for (const e of edges) [e.from, e.to].forEach((n) => { if (n && n !== '我' && n !== actor) personNames.push(n); });
      // B4：名字 + 关系叫法，检索 1 跳。跟 B3 同一个开关——规则版边（extractStore）一直在写，不加闸会让 1 跳在开关关着时也生效（复核发现）
      if (process.env.TOMORROW_RELATION_EXTRACT === '1') personNodes = personNodesFromEdges(edges, actor);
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
    // 用户决定（v3 §8.1）：高敏（健康、财务/证件、他人隐私）不常驻、不进索引——每轮都发会被模型顺口带出来
    // （cc 2026-12-08 真模型交叉验证：问「我是个什么样的人」主动提了在吃舍曲林）。只在他当轮问到时由检索带出。
    const everyTurn = facts.filter((f) => f.type === 'taboo' || !isSensitiveMemory(f));
    // B2 主题事实进索引（G7，Today L3-10：记忆五段都在索引里）：只给一行元数据（[主题] 摘要），不常驻；
    // 原来聊天只查 scope:'global'，按主题存的事实（「健身」「装修」…）聊天里完全看不到。
    let themeFacts = [];
    try {
      const snap = mem.profileSnapshot(actor);
      const nowMs = Date.now();
      if (snap.ok) themeFacts = injectableFacts(actor, snap.state.facts.filter((f) => f.scope === 'theme' && f.theme &&
        (f.expiresAt == null || f.expiresAt > nowMs))).filter((f) => f.type !== 'taboo' && !isSensitiveMemory(f) && !isPollutionFact(f));
    } catch (_) { themeFacts = []; }
    const residentsNow = residentOf(everyTurn);
    const index = buildIndexSection([...everyTurn, ...themeFacts], { retrievalTexts, residents: residentsNow });
    /* 2026-12-14 P0-B：事实 vs 原话按时间线对账（零模型、只读）。
       有冲突 → 注入【记忆冲突对账】提示（以较新的为准、旧说法已过时、不要再反问哪条是现在的）；
       若更新的证据是原话（旧事实已过时）→ 画像不内联（避免旧值被当现状；summary 由后续维护重建）。 */
    let conflictNote = '';
    let conflictSuppressProfile = false;
    if (process.env.TOMORROW_MEMORY_CONFLICT !== '0') {
      try {
        const allEpisodes = createMessageStore().userEpisodes({ actor, limit: 5000 });
        const cc = detectFactEpisodeConflicts(facts, allEpisodes, { now: Date.now() });
        conflictNote = conflictNoteText(cc);
        conflictSuppressProfile = cc.conflicts.some((c) => c.currentSource === 'episode' && Array.isArray(c.staleFacts) && c.staleFacts.length > 0);
      } catch (_) { conflictNote = ''; conflictSuppressProfile = false; }
    }
    // M5b 内容检索（cc 2026-12-06，Today「检索式注入」：常驻有限、细节需要时再检索）：
    // R1 只认主题/人物键，全局事实大多没有主题 → 常驻挤不下的几百条只剩「共 N 条」一行、问到也翻不出来。
    // 用记忆库自带的 FTS 检索按这句话的内容取回最相关的几条（只收真有词面重合的，非命中兜底不收）。
    let contentHits = [];
    try {
      const q = String(userText || '').slice(0, 200);
      const qt = new Set(tokenizeCjkBigrams(q).filter((t) => t.length >= 2 && !CONTENT_STOP.has(t)));
      if (qt.size) {
        const found = mem.search({ actor, scope: 'global', q, limit: 12 });
        const allowed = new Set(facts.map((f) => f.factId));
        if (found.ok) contentHits = found.items.filter((f) => allowed.has(f.factId) &&
          tokenizeCjkBigrams(f.text).some((t) => qt.has(t)) && !isPollutionFact(f)).slice(0, 5);
      }
    } catch (_) { contentHits = []; }
    /* 2026-12-14 语义检索补偿 T1.1（零模型零 key）：概念/同义扩展路。
       触发词 → 概念词表（居住/饮食/家庭/宠物/车辆/工作/健康/…）→ 在 text ∪ key ∪ tags ∪ topic 上按命中词长度加权；
       与 baseline 词面路做 RRF 融合（text 1 / concept 0.85 → 原路优先、概念只补位）；噪音问句不触发则与旧版逐字一致。
       retrieve.js 会把带 __concept 的条目记为 R7-概念相关（不写进 reasons 引文文案），共用 5 条上限。 */
    let mergedContentHits = contentHits;
    let conceptMeta = null;
    if (process.env.TOMORROW_MEMORY_CONCEPT !== '0') {
      try {
        const ch = conceptHitsFor(facts, userText, { topK: 8 });
        if (ch.triggered) {
          conceptMeta = { groups: ch.groups, labels: ch.labels, count: ch.items.length };
          if (ch.items.length) {
            mergedContentHits = rrfFuse([{ id: 'text', items: contentHits }, { id: 'concept', items: ch.items }], { weights: CONCEPT_RECALL_WEIGHTS });
          }
        }
      } catch (_) { conceptMeta = null; }
    }
    // W1 语义召回（2026-12-14）：query 向量由 application/chat.js 本轮 await prefetchSemanticRecall 预取；这里同步读缓存（不联网、不抛）。
    // 无 key / embed 失败 / 超时 / 未预取 → []，与旧版纯 FTS 逐字一致；语义命中走 retrieve.js R6（只补当前 active 事实、共用 5 条上限）。
    let semanticHits = [];
    try { semanticHits = cachedSemanticRecall({ actor, query: userText, facts, store: mem }); } catch (_) { semanticHits = []; }
    const ret = retrieveMemory({ facts, userText, personNames, personNodes, indexOmitted: index.indexOmitted, contentHits: mergedContentHits, semanticHits });
    /* 2026-12-14 T1.2：记忆主题目录（紧凑，≤480B）——只当「记忆索引有省略」（记忆放不下）时注入；与 memoryTools 同条件。
       目录只列主题+计数（真实 active 计数，已排除污染/失效/禁忌）；按主题读内容由模型调 list_memory_topics / memory_search(topic)。 */
    let topicCatalog = '';
    let catalogUsed = false;
    if (process.env.TOMORROW_MEMORY_CATALOG !== '0' && index.indexOmitted > 0) {
      try {
        topicCatalog = buildTopicCatalog([...everyTurn, ...themeFacts], { now: Date.now(), maxChars: 480, toolAvailable: true });
        catalogUsed = !!topicCatalog;
      } catch (_) { topicCatalog = ''; catalogUsed = false; }
    }
    // B1（Today L3-08「profile.md 整段内联」）：画像新鲜才内联；作废/没有/关掉 → 退回逐条常驻
    let profile = null;
    try {
      if (process.env.TOMORROW_MEMORY_PROFILE_INLINE !== '0') {
        const sum = readSummary(actor);
        if (!conflictSuppressProfile && sum.ok && sum.state === 'fresh' && Array.isArray(sum.sections) && sum.sections.length) profile = { sections: sum.sections };
      }
    } catch (_) { profile = null; }
    const dynamic = assembleSystemDynamic({
      profile,
      residents: residentsNow,
      allFacts: everyTurn,
      retrieved: ret.items,
      retrievalTrace: ret.trace || [],
      reasonText: (ret.reasons[0] || '').replace(/^R\d+-/, ''),
      // 括号里的时区只是计时口径（DSH 时间规则），不是他所在城市——编造判官真机抓到模型据此说「按上海这个点」（cc 2026-12-07）
      nowText: modelNowText() + ' 时区只用于计时，不代表他在哪个城市',
      userName: readOwnerUserName(actor),
      agentName: readAgentPersonaName(actor),
      index,
      // 2026-12-12 侧聊→主对话（加性：默认关，关时行为与旧完全一致）
      sideSummaries: sideSummariesOf(everyTurn),
      sideMemory: process.env.TOMORROW_SIDE_MEMORY === '1',
      currentConversationId: conversationId || 'main',
      topicCatalog,
      conflictNote,
    });
    // 供 prepareOwnerReply 判断是否要挂记忆工具（含目录时必须有 list_memory_topics / memory_search(topic)）
    try { Object.defineProperty(dynamic, 'workingFacts', { value: everyTurn, enumerable: false }); } catch (_) { /* 工作集只读透传（不可枚举：既有记忆对象键集不变） */ }
    try { dynamic.catalogUsed = catalogUsed; dynamic.conceptMeta = conceptMeta; dynamic.conflictNote = conflictNote; dynamic.conflictSuppressProfile = conflictSuppressProfile; } catch (_) { /* 只是透传标记 */ }
    return dynamic;
  } catch (_) {
    return null;
  }
}

// 11b QA 卡 v2：已答/跳过提问 → 系统提示段（协议第五节 1）。
// answered：用户已回答你的提问：「T」→ L（选项）；补充：X。
// skipped：用户跳过了：「T」，不要再追问同一件事
// 只注入 askStore 内容，不改消息本身；读失败/开关关 → null（不影响对话）。
// inf INF-02 修复（2026-12-08）：一张卡最多 3 题，原来只取 questions[0]——多题作答后只有第 1 题的答案回注，
// 其余题的答案模型完全看不到（实测 3 题全答，模型回「怎么过/豆包带不带没收到你的选择」）。现在逐题回注：
// 每题各一行（单题文案逐字不变），只回注真的有答案的题；跳过的卡把所有题目标题都列出来（整张卡都跳过了）。
export function askContextText(records) {
  const lines = [];
  for (const r of Array.isArray(records) ? records : []) {
    if (!r || !r.ask || !Array.isArray(r.ask.questions) || !r.ask.questions.length) continue;
    const questions = r.ask.questions.filter((q) => q && typeof q.title === 'string' && q.title);
    if (!questions.length) continue;
    if (r.status === 'skipped') {
      const titles = questions.map((q) => '「' + q.title + '」').join('');
      lines.push('用户跳过了：' + titles + '，不要再追问同一件事');
      continue;
    }
    if (r.status !== 'answered') continue;
    const answers = Array.isArray(r.answers) ? r.answers : [];
    for (const q of questions) {
      const ans = answers.find((a) => a && a.qid === q.qid) || null;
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
      lines.push('用户已回答你的提问：「' + q.title + '」→ ' + main + other);
    }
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
// "我明天要做什么"，助手只能说"看不到你的任务清单"。这里给最多 8 条未完成任务，只读；改/删仍走任务页。
// 排序与标注用任务显著度（taskSalience，与今天卡片同一口径）：今天的、过期没办的在前并标「已过期 N 天」；
// 到点类过了标「已过去」；很久没动静的不逐条列，只报件数（不删，任务页都在）——此前按截止先后排，三周前的面试排第一。
// 读失败 = 不注入（不影响对话）。
export const TASK_CONTEXT_LIMIT = 8;
// 真机交叉验证（cc 2026-12-06）：只给「已过期 9 天一直没动静」，模型照样当成最急的催——分寸要写在行内
const CHAT_HINT = { confirm: '多半已办完，问一句办了没，别催', review: '最多问一句结果，别当待办' };
// 真机交叉验证（cc 2026-12-06）：只给「12-09 21:00」，模型把后天的吃药说成「今晚」——相对日写在行内，别让模型自己算
const REL_DAY = { '-1': '昨天', 0: '今天', 1: '明天', 2: '后天' };
function relativeDay(dueMs, nowMs) {
  const dayNo = (ms) => Date.parse(businessDayKey(ms) + 'T00:00:00Z') / 86400e3;
  const d = Math.round(dayNo(dueMs) - dayNo(nowMs));
  return Number.isFinite(d) ? (REL_DAY[d] || '') : '';
}
// 时间出处（cc 2026-12-07，S2 反编造）：他只说了日期的，不把系统默认的 09:00 写给模型——
// 真机交叉验证：写了「12-09 09:00」，问「哪天出差」模型 3/3 答「早上 9 点」，当成他说过的。
const PRECISION_NOTE = { day: '他只说了日期，没说几点', week: '他只说了大概哪周，没说哪天几点', slot: '他只说了大概时段，钟点是默认的', guessed: '时间是估的，他没说' };
// 两种存储形状都认：SQLite 投影给 result 对象，JSON 后端列表给 result_json 字符串（往返测试发现）
function resultOf(t) {
  if (t && t.result && typeof t.result === 'object') return t.result;
  try { return t && typeof t.result_json === 'string' ? JSON.parse(t.result_json) : null; } catch { return null; }
}
function dueText(t, now) {
  if (!(Number.isFinite(Number(t.dueAt)) && t.dueAt)) return '';
  const ms = Number(t.dueAt);
  const r = resultOf(t);
  const p = (r && r.duePrecision && Number(r.dueFor) === ms) ? r.duePrecision : null;
  const full = localTimeText(ms);
  const when = p === 'day' || p === 'week' ? full.split(' ')[0] : full;
  return [relativeDay(ms, now), when].filter(Boolean).join(' ') + (PRECISION_NOTE[p] ? '，' + PRECISION_NOTE[p] : '');
}
export function taskContextText(tasks, limit = TASK_CONTEXT_LIMIT, { now = Date.now() } = {}) {
  const rows = (Array.isArray(tasks) ? tasks : []).filter(isOpenTask).map((t) => ({ t, s: taskSalience(t, { now }) }));
  const live = rankBySalience(rows.filter((r) => r.s.phase !== 'dormant'));
  const dormant = rows.length - live.length;
  const lines = live.slice(0, limit).map(({ t, s }) => {
    const name = String(t.name || t.title || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!name) return null;
    const due = dueText(t, now);
    const tags = [due ? '截止 ' + due : '', s.label, CHAT_HINT[s.phase] || ''].filter(Boolean).join('，');
    return '- ' + name + (tags ? '（' + tags + '）' : '');
  }).filter(Boolean);
  if (!lines.length && !dormant) return null;
  const more = Math.max(0, live.length - limit);
  const tail = [more ? '另有 ' + more + ' 件没列出' : '',
    dormant ? '另有 ' + dormant + ' 件很久没动的（早已过去、过期很久或建了很久没动静），多半办完了或不需要了，他问起再说' : ''].filter(Boolean).join('；');
  return '【他在任务页的未完成事项（按轻重排，只读）】\n' + (lines.length ? lines.join('\n') + '\n' : '') + (tail ? '（' + tail + '；都还在任务页里。）\n' : '') +
    '问到"我要做什么/有什么安排"就按这份清单答（清单已按轻重排好；用「提醒我…」建的日程提醒不在这份清单里，提醒在不在别拿这份清单判断）：今天的、刚逾期还能补的先说；标了「已过去」的别再当成要办的事，' +
    '标了「没动静」的放后面、只问一句办了没，别排在前面催；清单里没有的别编。他说清单里某件已经办完了（交了/去过了/搞定了）→ 调 task_complete（name 用清单里的名字）标完成，一句话回执；对不上或拿不准是哪件就问，别说已标。他说不做了/取消某件 → 调 task_cancel；要改到别的时间 → 调 task_reschedule（没说具体到哪天几点就先问）；都是名字对上清单里唯一一件才调，拿不准先问。用「提醒我…」建的日程提醒也一样：取消/改时间同样调 task_cancel / task_reschedule（name 填提醒标题，系统会到日程里找），改时间是改原来那条，不要另建一条。看到工具结果再回执，没调用就不能说「取消了/改好了」。' +
    '他这句没问到任务，就别主动报哪件任务的状态；前面聊天里他吩咐过取消/改的事，办没办只看当时的工具结果和这份清单，没有成功的工具结果就不能说已经取消/改了。';
}
export const EMPTY_TASKS_NOTE = '【他在任务页的未完成事项】现在一件都没有。他问「计划/安排/在忙什么」时，按他在对话里说过的话答；别说「看不到你的清单」。';
function loadOwnerTaskContext(actor) {
  // 清单是空的也要告诉模型（R1 r1d 交叉验证）：不说的话，问「我现在在做什么计划」它会答「我这边看不到你的任务清单」——
  // 系统其实看得到，只是空；他说过的减肥→增肌在情景原话里，应该按原话答。
  let tasks;
  try { tasks = taskContextText(storeForOwner(actor).tasks.list({ limit: 50 })) || EMPTY_TASKS_NOTE; }
  catch (_) { tasks = null; } // 任务读失败只影响注入，不阻断对话
  // 20261217-03：日程提醒（规则链路「提醒我…」建的）不在任务清单里——把系统日程表的真实状态一并给模型，
  // 免得它拿「清单里没有」去推断提醒没建成。读失败 → 不注入（不断言在或不在）。
  // 任务读失败时整段不注入（保持「taskContext 为空 = 读不到任务」的既有语义，完成/改期引导不误触发）。
  if (!tasks) return null;
  let reminders = null;
  try { reminders = reminderContextText(actor); } catch (_) { reminders = null; }
  return reminders ? tasks + '\n\n' + reminders : tasks;
}

// 返回 { text, partial }：partial = 原话放不下、走了检索档（B3 据此给模型开记忆查询工具）
function loadOwnerEpisodes(actor, conversationId, text) {
  if (process.env.TOMORROW_CHAT_EPISODES === '0') return { text: null, partial: false };
  try {
    const episodes = createMessageStore().userEpisodes({ actor, excludeConversationId: conversationId || 'main' });
    const erasures = createMemoryStore().erasures(actor); // 删掉的记忆，原话也不再捞回来
    const sel = selectEpisodes({ episodes, query: text, now: Date.now(), erasures });
    return { text: episodeContextText(sel), partial: episodes.length > 0 && !sel.complete };
  } catch (_) { return { text: null, partial: false }; } // 读失败只少一段原话，不阻断对话
}

// 像是要派后台去做的事（查资料 / 调研 / 对比 / 整理一份）——只决定要不要把派活工具给模型，派不派由模型定
export function delegateStatement(text) {
  return /调研|研究一下|帮我(查|搜|找|整理|对比|比较|了解|看看)|查一下|查查|查一查|搜一下|搜搜|对比一下|比较一下|整理一份|汇总一下|做个(报告|攻略|清单|对比)|攻略|后台/.test(String(text || ''));
}

// 2026-12-12：从记忆里取"侧聊摘要"（type=summary, source=side:<id>），给主对话注入用
function sideSummariesOf(facts) {
  return (Array.isArray(facts) ? facts : []).filter((f) => f
    && typeof f.source === 'string'
    && f.source.startsWith('side:'));
}

// 二总融合 M2：工作集（固定 6 槽，只读）。每个来源单独兜底：读失败的槽为空（写「无」），不阻断对话。
function loadOwnerWorkingSet(actor, { memory = null, remembered = null, spokenDone = null, nowMs = Date.now() } = {}) {
  let tasks = [];
  try {
    const rows = (storeForOwner(actor).tasks.list({ limit: 50 }) || []).filter(isOpenTask).map((t) => ({ t, s: taskSalience(t, { now: nowMs }) }));
    tasks = rankBySalience(rows.filter((r) => r.s.phase !== 'dormant')).map(({ t }) => ({ id: t.id, name: String(t.name || t.title || '').trim(), dueText: dueText(t, nowMs).split('，')[0] })).filter((t) => t.name);
  } catch (_) { tasks = []; }
  let reminders = [];
  try { reminders = upcomingReminderItems(actor, { nowMs }) || []; } catch (_) { reminders = []; }
  let fired = [];
  try { fired = listNotifications(actor, { sinceMs: nowMs - 24 * 3600e3, limit: 5 }).items.filter((n) => Date.parse(n.fireAt) <= nowMs); } catch (_) { fired = []; }
  const evidence = [];
  if (remembered && remembered.text) evidence.push({ text: '刚记住：' + remembered.text, ref: 'fact:' + String(remembered.factId || '') });
  if (spokenDone && spokenDone.name) evidence.push({ text: '刚标完成：' + spokenDone.name, ref: 'task:' + String(spokenDone.taskId || '') });
  return buildWorkingSet({ facts: (memory && memory.workingFacts) || [], tasks, reminders, fired, evidence, nowMs });
}

// 二总融合 M4：对话之外（到点提醒）也让主控看同一份工作集。只读；失败返回空串。
export function ownerWorkingSetText(actor, { nowMs = Date.now() } = {}) {
  try { return loadOwnerWorkingSet(actor, { memory: loadOwnerMemories(actor, '', null), nowMs }).text || ''; } catch (_) { return ''; }
}

export function prepareOwnerReply({ actor, text, history, taskTurns, replay, noTools, toolContext = null, thinking, conversationId = null, turnId = null, spokenDone = null, earlier = null, remembered = null, retracted = null }) {
  const memory = replay ? null : loadOwnerMemories(actor, text, conversationId);
  const personaStyle = replay ? null : readOwnerPersonaStyle(actor);
  const learnedStyle = replay ? '' : readLearnedStyle(actor);
  const askContext = replay ? null : loadOwnerAskContext(actor, conversationId);
  const taskContext = replay ? null : loadOwnerTaskContext(actor);
  const episodes = replay ? { text: null, partial: false } : loadOwnerEpisodes(actor, conversationId, text);
  const episodeContext = episodes.text;
  // B3（Today L3-09）：记忆放不下——索引有省略，或别的对话的原话走了检索——才给模型只读的 memory_search
  // 2026-12-14 语义补偿：注入主题目录（记忆放不下）时也挂记忆工具：list_memory_topics + memory_search(topic) 按主题读。
  const memoryTools = !replay && process.env.TOMORROW_MEMORY_TOOLS !== '0' &&
    ((memory && memory.stats && memory.stats.indexOmitted > 0) || episodes.partial || !!(memory && memory.catalogUsed));
  if (memoryTools) {
    // 单轮按主题读的字节上限（累计 ≤8000B；单次 searchOwnerMemory 自身再限 ≤4000B/≤10 条）。
    let topicReadBytes = 0;
    toolContext = {
      ...(toolContext || {}),
      searchMemory: (args) => {
        const a = args && typeof args === 'object' ? args : {};
        if (a.topic) {
          const remaining = Math.max(0, 8000 - topicReadBytes);
          if (remaining < 300) return Promise.resolve({ ok: false, code: 'memory.topic_budget_exceeded', message: '这一轮按主题读的额度用完了（≤8000B）——改用关键词 query 查，或直接按已知内容回答。' });
          return searchOwnerMemoryHybrid(actor, { ...a, maxBytes: Math.min(4000, remaining) }, { excludeConversationId: conversationId || 'main' })
            .then((r) => { if (r && r.ok) topicReadBytes += Number(r.bytes) || Buffer.byteLength(String(r.text || ''), 'utf8'); return r; });
        }
        return searchOwnerMemoryHybrid(actor, a, { excludeConversationId: conversationId || 'main' });
      },
      listMemoryTopics: () => listMemoryTopics(actor),
      // 批次 C 模型写工具（逐字 quote + 版本 CAS）：绑定本人，执行在 L2 记忆服务里
      memoryUpdate: (args) => updateMemoryByTool({ actor, ...args }),
      memoryForget: (args) => forgetMemoryByTool({ actor, ...args }),
    };
  }
  // 后台任务（AGENT-ROLES §9）：入口注入了绑定本人/本对话的 agentTasks 且开关开着；这轮像要派活，或最近有后台任务（他可能问进度）才给工具
  const agentSvc = !replay && toolContext && toolContext.agentTasks && typeof toolContext.agentTasks.enabled === 'function' && toolContext.agentTasks.enabled() ? toolContext.agentTasks : null;
  let agentTaskContext = '';
  try { agentTaskContext = agentSvc ? agentSvc.contextText() : ''; } catch { agentTaskContext = ''; }
  const agentTools = !!agentSvc && (delegateStatement(text) || !!agentTaskContext);
  // 基座补全 #6：日期/算数工具（开关默认关；这句话像要算才给，普通轮请求形状不变）
  const calcTools = !replay && process.env.TOMORROW_CALC_TOOLS === '1'; // 是否真给由 prepareReply 按这句话判（calcStatement）
  // 基座补全 #3：最近 14 天因他的新说法而过时的记忆 → 【最近变了】（开关 TOMORROW_MEMORY_CHANGES=1，默认关）
  let changesText = '';
  if (!replay && process.env.TOMORROW_MEMORY_CHANGES === '1') {
    try { const snap = createMemoryStore().profileSnapshot(actor); if (snap.ok) changesText = recentChanges(snap.state.facts.filter((f) => f.actor === actor)).text; } catch { changesText = ''; }
  }
  // 对话附件（chatFiles.js；同轮重试也带）。2026-12-15 材料分析：本轮/本对话有附件或「从任务里选」的材料时，
  // 把 Today 级分析结构并入 earlierText（reply.js 会放进本轮系统事实段；官方 Files API 的 file part 与本地正文两条路都生效）。
  // 没有材料 → withMaterialAnalysisGuide 原样返回同一引用，既有请求形状逐字不变。
  const attachmentContext = withMaterialAnalysisGuide(toolContext && toolContext.attachments ? toolContext.attachments : null);
  let workingSet = null;
  if (!replay && workingSetEnabled()) { try { workingSet = loadOwnerWorkingSet(actor, { memory, remembered, spokenDone }); } catch (_) { workingSet = null; } }
  return prepareReply({ workingSet, changesText, memoryTools, agentTools, calcTools, agentTaskContext, attachmentContext, history, taskTurns, replay, memory, noTools, toolContext, thinking, workMeta: { turnId, conversationId, actor }, personaStyle, learnedStyle, askContext, taskContext, episodeContext, spokenDone, earlier, remembered, retracted });
}
