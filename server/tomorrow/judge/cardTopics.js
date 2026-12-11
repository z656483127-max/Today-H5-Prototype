// cardTopics.js —— 明天页卡选题（判断层 L2）。用户裁决 2026-12-06：选题由 AI 决定。
// 落位沿用 brakePolicy.judgeSpeakWorth 先例：① 规则硬闸（模型不可推翻）→ ② AI 选题（经 judge/modelAccess）
// → ③ 校验（引用的素材必须真实存在且属于本人）→ ④ 降级路径（模型不可用/失败/全不合格 → 规则结果）→ ⑤ 留痕 basis=model|rule。
// decide.js（feed 排序主链）保持零模型调用，本模块不被 decide.js 引用。
// 输入：facts（信息源接口 Fact[]：{id, source, kind, text, occurredAt, ref}）+ feedItems（feed 读模型条目，含 decision/suppressed）。
// 输出：{ ok:true, topics:[{ id, title, why, factIds, kind, basis, theme?, pinned?, taskId? }], basis, model:{ok,code?} }，最多 MAX_TOPICS 个，可为空。
import { localTimeText } from '../businessDay.js';
import { tabooHitsIn } from '../tabooTerms.js';

export const MAX_TOPICS = 3;
export const MAX_FACTS_IN_PROMPT = 60;
const MAX_FACT_CHARS = 400;
// 12-10 卡片「形」：选题时就判断这件事的形状与关键判断，写卡据此画结构（与 generate/tckCard.js SHAPES 同口径；判断层不 import 生成层）
const SHAPES = ['position', 'relation', 'decompose', 'compare', 'framework', 'collection', 'magnitude'];
const PASS_DECISIONS = new Set(['give_now', 'give_brief', 'keep', 'reform']);

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };

const norm = (s) => String(s ?? '').replace(/\s+/g, '').toLowerCase();

/**
 * 相对时间词："还有十一天/今晚/明天/周六"只在说的那天成立。历史卡标题（已提醒/已处理/常驻主题）原样进 prompt，
 * 模型会照抄（实测"只剩十一天"，其实只剩 9 天）——进 prompt 前去掉，天数由模型按素材时间与"现在"重算。
 */
const RELATIVE_TIME_RE = /(?:只剩|还有|还剩)\s*[\d一二三四五六七八九十两]+\s*天|今[天晚早]|明[天早晚]|后天|昨[天晚]|(?:这|本|下|上)?周[一二三四五六日天末](?:之?前)?/g;
const EDGE_PUNCT = /^[\s，,、；;：:。.！!？?·\-—]+|[\s，,、；;：:。.！!？?·\-—]+$/g;
export function stripRelativeTime(s) {
  return String(s ?? '').replace(RELATIVE_TIME_RE, '').replace(/([，,、；;：:])[\s，,、；;：:]+/g, '$1').replace(/\s+/g, ' ').replace(EDGE_PUNCT, '').trim();
}

/** 主题名（常驻主题的名字）：名词短语，去时间词与绝对日期/钟点，≤12 字；清洗后为空则不给。 */
const THEME_TIME_RE = /\d{1,4}\s*[年/.\-]\s*\d{1,2}(?:\s*[月/.\-]\s*\d{1,2}\s*[日号]?)?|\d{1,2}\s*月\s*\d{1,2}\s*[日号]?|\d{1,2}\s*[:：]\s*\d{2}|[上下中]午|早上|晚上|凌晨|傍晚|月[底初]|年[底初]|[这本下上]周[一二三四五六日天末]?|周末/g;
export function cleanTheme(s) {
  if (typeof s !== 'string') return '';
  return stripRelativeTime(s).replace(THEME_TIME_RE, ' ').replace(/\s+/g, ' ').replace(EDGE_PUNCT, '').slice(0, 12).trim();
}
/** 禁忌命中：禁忌文本（≥2 字）或其同义/相关说法出现在素材里即算命中（禁忌通常是话题/任务名，宁可多挡）。 */
export function hitsTaboo(text, taboos = []) {
  return tabooHitsIn(text, taboos).length > 0; // 含同义/相关说法（共享契约，与写卡核对同口径）
}

/**
 * ① 规则硬闸（模型不可推翻）：只把可以说的素材交给模型。
 * - 判断层屏蔽/压制/跳过/丢弃的任务及其素材不进；
 * - 命中用户禁忌（不再提醒 / 屏蔽链）的素材不进；
 * - 用户对卡片反馈过"不想看/已处理"的那件事、以及连续多天提醒都没回应的素材（avoid.factIds，含 action:'fatigue'）不进。
 */
export function gateInputs({ facts = [], feedItems = [], taboos = [], avoid = [] } = {}) {
  const blockedTasks = new Set(feedItems.filter((i) => i && (i.suppressed === true || i.decision === 'skip' || i.decision === 'drop')).map((i) => String(i.id)));
  const avoidFacts = new Set(avoid.flatMap((a) => (Array.isArray(a?.factIds) ? a.factIds.map(String) : [])));
  const okFacts = facts.filter((f) => f && typeof f.id === 'string' && typeof f.text === 'string' && f.text.trim()
    && !(f.kind === 'task' && blockedTasks.has(String(f.ref?.taskId ?? f.id.replace(/^task:/, ''))))
    && !avoidFacts.has(f.id) && !hitsTaboo(f.text, taboos));
  const okItems = feedItems.filter((i) => i && !blockedTasks.has(String(i.id)) && PASS_DECISIONS.has(i.decision)
    && !avoidFacts.has('task:' + i.id) && !hitsTaboo(i.title || i.name, taboos));
  return { facts: okFacts, feedItems: okItems };
}

/**
 * ④ 规则降级路径：判断层已放行的条目按原顺序取前 N 个；一条都没有时用用户自己说过的话补（最新在前）。
 * 补位只取用户原话 / 记忆 / 提问答复（不取助手回复、不取任务素材——任务已在上面），且跳过今天已提醒过的素材：
 * 模型不可用时（未开真模型 / 超时 / 出错）页面也有卡，而不是 422 空白。
 */
const USER_SAID = /^\s*(?:用户(?:回答了提问)?)\s*[：:]\s*/;
export function ruleTopics(feedItems = [], facts = [], { recent = [] } = {}) {
  const factIds = new Set(facts.map((f) => f.id));
  const fromTasks = feedItems.slice(0, MAX_TOPICS).map((i) => {
    const fid = 'task:' + i.id;
    return {
      id: 'rule:' + i.id, title: clip(i.title || i.name || i.result?.title || '待跟进的事', 40),
      why: clip(typeof i.reason === 'string' ? i.reason : (i.reason?.text || '判断层放行'), 120),
      factIds: factIds.has(fid) ? [fid] : [], taskId: String(i.id), kind: 'task', basis: 'rule',
    };
  });
  // 有任务就只出任务（任务多由对话建出，再补原话会同一件事出两张）；一条任务都没有才用原话补
  if (fromTasks.length) return fromTasks;
  const shown = new Set((Array.isArray(recent) ? recent : []).flatMap((r) => (Array.isArray(r?.factIds) ? r.factIds.map(String) : [])));
  const at = (f) => { const t = Date.parse(f.occurredAt ?? ''); return Number.isFinite(t) ? t : 0; };
  const said = facts
    .filter((f) => f.kind !== 'task' && f.kind !== 'qa_reply' && !/^\s*助手\s*[：:]/.test(f.text) && !shown.has(f.id))
    .filter((f) => f.source !== 'conversation' || USER_SAID.test(f.text))
    .sort((a, b) => at(b) - at(a))
    .slice(0, MAX_TOPICS - fromTasks.length)
    .map((f) => ({
      id: 'rule:' + f.id, title: clip(f.text.replace(USER_SAID, '').replace(/[\s。．.!！]+$/, ''), 40),
      why: '你之前提到的事', factIds: [f.id], kind: 'unresolved', basis: 'rule',
    }));
  return [...fromTasks, ...said];
}


// 素材四轴标签给模型看的简写（只写已知轴；unknown 不写）：领域 + 紧急度，帮选题在工作/生活/健康/人际之间不一边倒。
const DOMAIN_CN = { work: '工作', life: '生活', health: '健康', projects: '项目', people: '人际' };
const URGENCY_CN = { now: '马上', today: '今天内', week: '本周', later: '以后' };
export function labelTag(labels) {
  if (!labels || typeof labels !== 'object') return '';
  return [DOMAIN_CN[labels.domain], URGENCY_CN[labels.urgency]].filter(Boolean).join('/');
}

// 反馈学习层第一步：口味画像 → 选题参考的一段话（只说类型/版式倾向，不点名具体事；样本不够的不写）
const KIND_CN = { unresolved: '没办完的事', commitment: '答应过的事', recurring: '反复出现的事', changed: '有变化的事', thinking: '在琢磨的事', task: '任务' };
const SHAPE_CN = { position: '进度/位置', relation: '关系', decompose: '拆步骤', compare: '对比', framework: '框架', collection: '清单', magnitude: '数量/倒计时' };
export function tasteText(tastes) {
  if (!tastes) return '';
  const pick = (arr, map, good) => (Array.isArray(arr) ? arr : []).filter((g) => (good ? g.score >= 0.2 : g.score <= -0.2) && map[g.value]).slice(0, 3).map((g) => map[g.value]);
  const likeK = pick(tastes.kinds, KIND_CN, true), dislikeK = pick(tastes.kinds, KIND_CN, false);
  const likeS = pick(tastes.shapes, SHAPE_CN, true), dislikeS = pick(tastes.shapes, SHAPE_CN, false);
  const lines = [];
  if (likeK.length) lines.push('他常点开/觉得有用的：' + likeK.join('、'));
  if (dislikeK.length) lines.push('他常划掉或看了不理的：' + dislikeK.join('、') + '（同样重要时优先别的类；真紧急的照选）');
  if (likeS.length) lines.push('他反应好的版式：' + likeS.join('、') + '（shape 优先从这些里选）');
  if (dislikeS.length) lines.push('他不太看的版式：' + dislikeS.join('、'));
  return lines.join('\n');
}

export function buildTopicPrompt({ facts, feedItems, nowText, avoid = [], taboos = [], pins = [], recent = [], tastes = null, slot = null }) {
  // 进 prompt 的历史标题同样过禁忌（昨天的卡标题可能正是现在的禁忌话题）；再去掉相对时间词（只在当天成立，照抄会算错天数）
  const avoidShown = avoid.filter((a) => a.action !== 'fatigue' && !hitsTaboo(a.title, taboos)) // 疲劳素材只走硬闸（素材已剔除），不进 prompt
    .map((a) => ({ ...a, title: stripRelativeTime(a.title) })).filter((a) => a.title);
  recent = recent.filter((r) => r?.title && !hitsTaboo(r.title, taboos)).map((r) => ({ ...r, title: stripRelativeTime(r.title) })).filter((r) => r.title);
  const pinText = pins.filter((p) => p?.title && !hitsTaboo(p.title + ' ' + (p.why || ''), taboos))
    .map((p) => ({ title: stripRelativeTime(p.title), why: stripRelativeTime(p.why) })).filter((p) => p.title).slice(0, 3);
  const tabooText = taboos.map((t) => clip(typeof t === 'string' ? t : t?.text, 30)).filter(Boolean).slice(0, 30);
  const lines = facts.slice(0, MAX_FACTS_IN_PROMPT).map((f) => {
    const at = localTimeText(f.occurredAt); const tag = labelTag(f.labels);
    const kind = f.kind === 'goal' ? '目标' : (f.kind || f.source); // 记忆架构补强 #2：目标类素材标出来
    return `[${f.id}] (${kind}${at ? ' · ' + at : ''}${tag ? ' · ' + tag : ''}) ${clip(f.text, MAX_FACT_CHARS)}`;
  });
  const items = feedItems.slice(0, 20).map((i) => { const due = localTimeText(i.dueAt ?? i.judgment?.order?.dueAt); return `[task:${i.id}] ${clip(i.title || i.name || i.result?.title, 80)}（判断：${i.decision}${due ? '；截止 ' + due : ''}）`; });
  return [
    { role: 'system', content: `你是 Tomorrow 的"今天说什么"判断器。从用户自己的素材里，挑出今天最值得主动提醒用户的 0–${MAX_TOPICS} 件事。
只挑满足以下任一条的事：
- 提了没解决：问过但没得到结论；
- 说过要做：用户承诺/计划过，还没完成，且时间临近；
- 反复在问：同一话题多次出现，背后有真实需求；
- 结论变了：后面的内容推翻或补充了之前的结论；
- 在琢磨的事：用户在想、在比较、卡住了的问题或想法（怎么做/选哪个/为什么不顺），能用一个结构（对比、拆解、框架）把思路往前推一步。
- 节点临近："节气日历："里的节气/节日，且和用户自己的素材连得上（所在城市的天气冷暖、要出门、身体、家人安排、跨年/过节的计划）——要把两边的素材编号都填进 factIds；只是节气本身、跟用户无关就不挑。
硬规则：
1. 宁少勿多；没有值得说的就返回空数组。
2. 每件事必须引用素材编号（factIds），只能用下面出现过的编号，不许编造。
3. "助手："开头的素材是之前给过的建议，不代表用户已决定，也不是用户的待办或状态；只有"用户："素材里用户自己说过的，才算用户的计划/状态。title 和 why 只写这件事自己的用户素材/任务里的事实：不把助手建议、也不把别的事（另一条素材里的日期、数据、安排）并进来。"下周X/这周X"等有歧义的说法照原话写，不改成"明天"或具体日期。"日程：/邮件：/文档：/联系人：/提醒事项：/消息："开头的是从用户的日历、邮箱等同步来的记录，算事实，但不是用户亲口说的。
4. title 是一句陈述事实和时间的判断（≤20 字，如"华东数据周三才到，周四交 PPT"），不是标签，不套"…还没X"的句式，也不写"还空着/没准备/还没定"这类素材里没有依据的状态（用户自己说了"还没定"才写）；why 用事实说清为什么今天值得说（≤60 字），不下命令（不写 得/该/必须/今晚要）。
5. theme 是这件事的主题名：≤8 字的名词短语，不含时间和状态（如"杭州出行订酒店"）；如果就是"最近已经提醒过的事"里括号标了主题的同一件事（今天有新进展或日子更近了），theme 一字不差沿用那个主题名——卡片会接着前几天写成「第 N 天」。
5b. shape 是这件事的「形状」（写卡时据此画结构）：position=在一段时间/流程的哪一点，relation=几样东西是或/都要/先后/固定与可选，decompose=分几条线几步各到哪，compare=几个选项在几个维度上差在哪，framework=判断这件事该看哪几项，collection=要准备的一组东西，magnitude=一个关键数字和它的上限。
5c. thesis 是这件事最关键的一句判断（≤24 字）：由素材直接推得出的结论（如"周六去、要提前一天约"→"周五是约科技馆的最后一天"），不是复述，推不出就留空；不猜他的偏好（谁更合适/更喜欢），不算素材没给的数（金额差、够不够）。
6. 素材时间是发生时间，与"现在"同一时区；"还有几天/明天"按素材时间和"现在"重新算，不照抄旧说法。
6b. 括号里标「目标」的是用户长期在追的事（减肥、备考、存钱、带家人旅行…）：可以按「反复在问/长期目标」选题，
    但只写素材里真有的进展与时间，不编完成度、不替他把目标改成已完成。
"后台查到："开头的是用户自己派后台去查的结果（资料，不是助手建议），可以当素材用。
素材括号里若带"工作/生活/健康/项目/人际"和"马上/今天内/本周/以后"，是这条素材的领域和紧急度标签，只作参考：几件事同样值得说时，别让一个领域占满，紧急的优先。
${pins.length ? '7. 如果某件事就是"用户要求每天都看的主题"之一，pinned 填 true，否则 false。\n' : ''}只输出 JSON：{"topics":[{"title":"","why":"","theme":"≤8 字名词短语，不含时间和状态，如 杭州出行订酒店","kind":"unresolved|commitment|recurring|changed|thinking","shape":"position|relation|decompose|compare|framework|collection|magnitude","thesis":"","factIds":["..."]${pins.length ? ',"pinned":false' : ''}}]}` },
    { role: 'user', content: `现在：${nowText || new Date().toISOString()}${slot === 'evening' ? '（晚间这一批：优先今天收尾、明天要准备的事；白天已经说过且没新进展的不再重复）' : ''}${pinText.length ? '\n\n## 用户要求每天都看的主题（素材里有相关内容时优先选它，并在 title 里给出最新进展；没有相关素材就跳过，不许编）\n' + pinText.map((p) => '- ' + clip(p.title, 40) + (p.why ? '（' + clip(p.why, 40) + '）' : '')).join('\n') : ''}${tabooText.length ? '\n\n## 用户明确不想被提起的话题（硬性禁止：这些话题及其同义、相关内容一律不选，素材里出现也当没看见；一条素材里混着这些内容时，只能用与它无关的那部分）\n' + tabooText.map((t) => '- ' + t).join('\n') : ''}${avoidShown.length ? '\n\n## 用户已处理或不想再看的事（不要再选同一件事，除非素材里有新进展）\n' + avoidShown.slice(0, 20).map((a) => '- ' + clip(a.title, 40) + '（' + (a.action === 'done' ? '已处理' : '不想看') + '）').join('\n') : ''}${recent.length ? '\n\n## 最近已经提醒过的事（今天更早或前两天；除非素材里有新进展，否则不要换个说法再提一遍。例外：24 小时内到期的任务可以再提醒；有具体日子、两周内就到的事（截止、生日、出行、节气），日子每近一天都算新进展，可以接着说并沿用括号里的主题名——卡片会写成「第 N 天」。括号里是当时提醒的日期，不是截止日；剩几天要按素材时间和"现在"重新算）\n' + recent.slice(0, 12).map((r) => '- ' + clip(r.title, 40) + (r.dayKey || r.theme ? '（' + [r.dayKey ? r.dayKey.slice(5) : '', r.theme && !hitsTaboo(r.theme, taboos) ? '主题：' + clip(r.theme, 12) : ''].filter(Boolean).join(' · ') + '）' : '')).join('\n') : ''}${tasteText(tastes) ? '\n\n## 他对卡片的口味（近 30 天点开/划掉的统计，只作排序参考）\n' + tasteText(tastes) : ''}\n\n## 素材（括号里是发生时间，与"现在"同一时区）\n${lines.join('\n') || '（无）'}\n\n## 判断层已放行的事项\n${items.join('\n') || '（无）'}` },
  ];
}

/**
 * ③ 校验模型输出：只保留引用了真实素材的题目。
 * 同日去重（确定性规则，补 prompt 软约束）：题目引用的素材全部已出现在某一张已提醒卡（recent[].factIds）里 = 没有新素材 → 丢弃（reason=repeat）；
 * 豁免：常驻主题（pinned）与引用任务素材（task:，有真实截止时间，由判断层投递规则管）。
 */
export function validateTopics(raw, { facts, feedItems, pinned = false, recent = [], today = null }) {
  const known = new Set([...facts.map((f) => f.id), ...feedItems.map((i) => 'task:' + i.id)]);
  // 12-10 卡片连续：确定性去重只管「同一天」（注释原意）；跨天要不要再说由 prompt + 提醒疲劳管——有倒计时的事每近一天都可以接着写「第 N 天」
  const seen = (Array.isArray(recent) ? recent : []).filter((r) => !today || !r?.dayKey || r.dayKey === today).map((r) => (Array.isArray(r?.factIds) ? new Set(r.factIds.map(String)) : null)).filter((s) => s && s.size);
  const arr = Array.isArray(raw?.topics) ? raw.topics : Array.isArray(raw) ? raw : [];
  const out = []; const dropped = [];
  for (const t of arr) {
    if (out.length >= MAX_TOPICS) break;
    const title = clip(t?.title, 40); const ids = Array.isArray(t?.factIds) ? [...new Set(t.factIds.map(String).filter((x) => known.has(x)))] : [];
    if (!title || !ids.length) { dropped.push({ title, reason: ids.length ? 'no_title' : 'no_valid_fact' }); continue; }
    const taskRef = ids.find((x) => x.startsWith('task:'));
    const isPinned = pinned && t.pinned === true;
    if (!isPinned && !taskRef && seen.some((s) => ids.every((x) => s.has(x)))) { dropped.push({ title, reason: 'repeat' }); continue; }
    const theme = cleanTheme(t.theme);
    const shape = SHAPES.includes(t.shape) ? t.shape : null; const thesis = typeof t.thesis === 'string' ? clip(t.thesis, 40) : '';
    out.push({ id: 'model:' + out.length, title, why: clip(t.why, 120), kind: ['unresolved', 'commitment', 'recurring', 'changed', 'thinking'].includes(t.kind) ? t.kind : 'unresolved', ...(shape ? { shape } : {}), ...(thesis ? { thesis } : {}),
      factIds: ids, ...(taskRef ? { taskId: taskRef.slice(5) } : {}), ...(isPinned ? { pinned: true } : {}), ...(theme ? { theme } : {}), basis: 'model' });
  }
  return { topics: out, dropped };
}

function parseJson(content) {
  const s = String(content || '').trim();
  try { return JSON.parse(s); } catch {}
  const m = s.match(/\{[\s\S]*\}/); if (m) { try { return JSON.parse(m[0]); } catch {} }
  return null;
}

/**
 * @param {{ facts:any[], feedItems:any[], nowText?:string, llm?:{complete:Function}, dispatchFor?:(phase:string)=>any, signal?:AbortSignal }} input
 * dispatchFor：每次模型调用新建一个计费派发（providerDispatch 同一派发内同 phase 不可二次调用），调用后 finish() 结算。
 */
export async function selectCardTopics({ facts = [], feedItems = [], taboos = [], avoid = [], pins = [], recent = [], tastes = null, slot = null, nowText, llm, dispatchFor = null, signal, deadlineAt = null } = {}) {
  const gated = gateInputs({ facts, feedItems, taboos, avoid });
  // 返回过闸后的素材（gatedFacts），写卡只能用它——禁忌/反馈屏蔽的素材不会经由降级路径进卡
  const fallback = (code) => ({ ok: true, basis: 'rule', topics: ruleTopics(gated.feedItems, gated.facts, { recent }), gatedFacts: gated.facts, model: { ok: false, code } });
  if (!gated.facts.length && !gated.feedItems.length) return { ok: true, basis: 'rule', topics: [], gatedFacts: [], model: { ok: false, code: 'no_input' } };
  if (deadlineAt && Date.now() >= deadlineAt) return fallback('deadline'); // 软截止：过点不再发起模型调用
  let access = llm;
  if (!access) { try { access = await import('./modelAccess.js'); } catch { return fallback('model_unavailable'); } }
  let res; let dispatch = null;
  try {
    dispatch = dispatchFor ? dispatchFor('topics') : null;
    // 结构化选题输出必须显式关思考（2026-12-08 INF-04 实测定位）：DEEPSEEK_THINKING=1 时 reasoning 与正文
    // 共用同一次 completion 的 max_tokens 预算，maxTokens=800 被 reasoning 整段吃满（finish_reason=length、
    // completion_tokens=reasoning_tokens=800、content=''）→ parseJson 失败 → fallback('model_bad_json')。
    // live 11 次生成 10 次因此退回规则（view-data/tck/index.json runs）。选题是"从已给素材里挑几件、按 JSON
    // 契约输出"的抽取任务，不需要长链推理：关思考后实测 260 completion tokens / 约 1.2s 返回合法 JSON。
    // 若以后要恢复思考，必须同时把 maxTokens 提到 thinking+JSON 的总预算（4096 实测约 13s、reasoning 2810），
    // 否则同一截断会把 AI 选题重新打回规则降级——contract 由 card-topics-json-budget.test.mjs 锁住。
    res = await access.complete({
      messages: buildTopicPrompt({ facts: gated.facts, feedItems: gated.feedItems, nowText, avoid, taboos, pins, recent, tastes, slot }),
      json: true, temperature: 0.3, maxTokens: 1200, thinking: false, dispatch, signal,
    });
  } catch (e) { return fallback('model_error'); } finally { try { dispatch?.finish(); } catch {} }
  if (!res || res.ok === false) return fallback(res?.code || 'model_error');
  if (res.mocked) return fallback('model_mocked');
  const parsed = parseJson(res.content);
  if (!parsed) return fallback('model_bad_json');
  const v = validateTopics(parsed, { ...gated, pinned: pins.length > 0, recent, today: (/^\d{4}-\d{2}-\d{2}/.exec(String(nowText || '')) || [null])[0] });
  // 禁忌复核（模型可能换说法绕开字面过滤；题目字面命中禁忌一律丢弃）
  v.topics = v.topics.filter((t) => { const hit = hitsTaboo(t.title + ' ' + (t.why || '') + ' ' + (t.theme || '') + ' ' + (t.thesis || ''), taboos); if (hit) v.dropped.push({ title: t.title, reason: 'taboo' }); return !hit; });
  // 模型明确返回空 = "今天不说"，尊重模型（不退回规则）；全部不合格才走降级路径。
  // 只因"重复（无新素材）"被丢 = 今天没新东西可说，同样尊重（不拿规则题目顶上）
  if (!v.topics.length && v.dropped.some((d) => d.reason !== 'repeat')) return { ...fallback('model_all_invalid'), dropped: v.dropped };
  return { ok: true, basis: 'model', topics: v.topics, dropped: v.dropped, gatedFacts: gated.facts, model: { ok: true } };
}
