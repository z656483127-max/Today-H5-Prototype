// cardTopics.js —— 明天页卡选题（判断层 L2）。用户裁决 2026-12-06：选题由 AI 决定。
// 落位沿用 brakePolicy.judgeSpeakWorth 先例：① 规则硬闸（模型不可推翻）→ ② AI 选题（经 judge/modelAccess）
// → ③ 校验（引用的素材必须真实存在且属于本人）→ ④ 兜底（模型不可用/失败/全不合格 → 规则结果）→ ⑤ 留痕 basis=model|rule。
// decide.js（feed 排序主链）保持零模型调用，本模块不被 decide.js 引用。
// 输入：facts（信息源接口 Fact[]：{id, source, kind, text, occurredAt, ref}）+ feedItems（feed 读模型条目，含 decision/suppressed）。
// 输出：{ ok:true, topics:[{ id, title, why, factIds, kind, basis }], basis, model:{ok,code?} }，最多 MAX_TOPICS 个，可为空。

export const MAX_TOPICS = 3;
export const MAX_FACTS_IN_PROMPT = 60;
const MAX_FACT_CHARS = 400;
const PASS_DECISIONS = new Set(['give_now', 'give_brief', 'keep', 'reform']);

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };

const norm = (s) => String(s ?? '').replace(/\s+/g, '').toLowerCase();
/** 禁忌命中：禁忌文本（≥2 字）出现在素材里即算命中（禁忌通常是话题/任务名，宁可多挡）。 */
export function hitsTaboo(text, taboos = []) {
  const t = norm(text);
  return taboos.some((x) => { const k = norm(typeof x === 'string' ? x : x?.text); return k.length >= 2 && t.includes(k); });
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

/** ④ 规则兜底：判断层已放行的条目按原顺序取前 N 个。 */
export function ruleTopics(feedItems = [], facts = []) {
  const factIds = new Set(facts.map((f) => f.id));
  return feedItems.slice(0, MAX_TOPICS).map((i) => {
    const fid = 'task:' + i.id;
    return {
      id: 'rule:' + i.id, title: clip(i.title || i.name || i.result?.title || '待跟进的事', 40),
      why: clip(typeof i.reason === 'string' ? i.reason : (i.reason?.text || '判断层放行'), 120),
      factIds: factIds.has(fid) ? [fid] : [], taskId: String(i.id), kind: 'task', basis: 'rule',
    };
  });
}


export function buildTopicPrompt({ facts, feedItems, nowText, avoid = [], taboos = [], pins = [], recent = [], slot = null }) {
  // 进 prompt 的历史标题同样过禁忌（昨天的卡标题可能正是现在的禁忌话题）
  const avoidShown = avoid.filter((a) => a.action !== 'fatigue' && !hitsTaboo(a.title, taboos)); // 疲劳素材只走硬闸（素材已剔除），不进 prompt
  recent = recent.filter((r) => r?.title && !hitsTaboo(r.title, taboos));
  const pinText = pins.filter((p) => p?.title && !hitsTaboo(p.title + ' ' + (p.why || ''), taboos)).slice(0, 3);
  const tabooText = taboos.map((t) => clip(typeof t === 'string' ? t : t?.text, 30)).filter(Boolean).slice(0, 30);
  const lines = facts.slice(0, MAX_FACTS_IN_PROMPT).map((f) => `[${f.id}] (${f.kind || f.source}${f.occurredAt ? ' · ' + f.occurredAt.slice(0, 16).replace('T', ' ') : ''}) ${clip(f.text, MAX_FACT_CHARS)}`);
  const items = feedItems.slice(0, 20).map((i) => `[task:${i.id}] ${clip(i.title || i.name || i.result?.title, 80)}（判断：${i.decision}）`);
  return [
    { role: 'system', content: `你是 Tomorrow 的"今天说什么"判断器。从用户自己的素材里，挑出今天最值得主动提醒用户的 0–${MAX_TOPICS} 件事。
只挑满足以下任一条的事：
- 提了没解决：问过但没得到结论；
- 说过要做：用户承诺/计划过，还没完成，且时间临近；
- 反复在问：同一话题多次出现，背后有真实需求；
- 结论变了：后面的内容推翻或补充了之前的结论。
硬规则：
1. 宁少勿多；没有值得说的就返回空数组。
2. 每件事必须引用素材编号（factIds），只能用下面出现过的编号，不许编造。
3. "助手："开头的素材是建议，不代表用户已决定；title 是一句判断（≤20 字），不是标签；why 说清为什么今天值得说（≤60 字）。
${pins.length ? '4. 如果某件事就是"用户要求每天都看的主题"之一，pinned 填 true，否则 false。\n' : ''}只输出 JSON：{"topics":[{"title":"","why":"","kind":"unresolved|commitment|recurring|changed","factIds":["..."]${pins.length ? ',"pinned":false' : ''}}]}` },
    { role: 'user', content: `现在：${nowText || new Date().toISOString()}${slot === 'evening' ? '（晚间这一批：优先今天收尾、明天要准备的事；白天已经说过且没新进展的不再重复）' : ''}${pinText.length ? '\n\n## 用户要求每天都看的主题（素材里有相关内容时优先选它，并在 title 里给出最新进展；没有相关素材就跳过，不许编）\n' + pinText.map((p) => '- ' + clip(p.title, 40) + (p.why ? '（' + clip(p.why, 40) + '）' : '')).join('\n') : ''}${tabooText.length ? '\n\n## 用户明确不想被提起的话题（硬性禁止：这些话题及其同义、相关内容一律不选，素材里出现也当没看见）\n' + tabooText.map((t) => '- ' + t).join('\n') : ''}${avoidShown.length ? '\n\n## 用户已处理或不想再看的事（不要再选同一件事，除非素材里有新进展）\n' + avoidShown.slice(0, 20).map((a) => '- ' + clip(a.title, 40) + '（' + (a.action === 'done' ? '已处理' : '不想看') + '）').join('\n') : ''}${recent.length ? '\n\n## 最近已经提醒过的事（今天更早或前两天；除非素材里有新进展，否则不要换个说法再提一遍）\n' + recent.slice(0, 12).map((r) => '- ' + clip(r.title, 40) + (r.dayKey ? '（' + r.dayKey.slice(5) + '）' : '')).join('\n') : ''}\n\n## 素材\n${lines.join('\n') || '（无）'}\n\n## 判断层已放行的事项\n${items.join('\n') || '（无）'}` },
  ];
}

/** ③ 校验模型输出：只保留引用了真实素材的题目。 */
export function validateTopics(raw, { facts, feedItems, pinned = false }) {
  const known = new Set([...facts.map((f) => f.id), ...feedItems.map((i) => 'task:' + i.id)]);
  const arr = Array.isArray(raw?.topics) ? raw.topics : Array.isArray(raw) ? raw : [];
  const out = []; const dropped = [];
  for (const t of arr) {
    if (out.length >= MAX_TOPICS) break;
    const title = clip(t?.title, 40); const ids = Array.isArray(t?.factIds) ? t.factIds.map(String).filter((x) => known.has(x)) : [];
    if (!title || !ids.length) { dropped.push({ title, reason: ids.length ? 'no_title' : 'no_valid_fact' }); continue; }
    const taskRef = ids.find((x) => x.startsWith('task:'));
    out.push({ id: 'model:' + out.length, title, why: clip(t.why, 120), kind: ['unresolved', 'commitment', 'recurring', 'changed'].includes(t.kind) ? t.kind : 'unresolved',
      factIds: [...new Set(ids)], ...(taskRef ? { taskId: taskRef.slice(5) } : {}), ...(pinned && t.pinned === true ? { pinned: true } : {}), basis: 'model' });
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
export async function selectCardTopics({ facts = [], feedItems = [], taboos = [], avoid = [], pins = [], recent = [], slot = null, nowText, llm, dispatchFor = null, signal, deadlineAt = null } = {}) {
  const gated = gateInputs({ facts, feedItems, taboos, avoid });
  // 返回过闸后的素材（gatedFacts），写卡只能用它——禁忌/反馈屏蔽的素材不会经由兜底路径进卡
  const fallback = (code) => ({ ok: true, basis: 'rule', topics: ruleTopics(gated.feedItems, gated.facts), gatedFacts: gated.facts, model: { ok: false, code } });
  if (!gated.facts.length && !gated.feedItems.length) return { ok: true, basis: 'rule', topics: [], gatedFacts: [], model: { ok: false, code: 'no_input' } };
  if (deadlineAt && Date.now() >= deadlineAt) return fallback('deadline'); // 软截止：过点不再发起模型调用
  let access = llm;
  if (!access) { try { access = await import('./modelAccess.js'); } catch { return fallback('model_unavailable'); } }
  let res; let dispatch = null;
  try {
    dispatch = dispatchFor ? dispatchFor('topics') : null;
    res = await access.complete({ messages: buildTopicPrompt({ facts: gated.facts, feedItems: gated.feedItems, nowText, avoid, taboos, pins, recent, slot }), json: true, temperature: 0.3, maxTokens: 800, dispatch, signal });
  } catch (e) { return fallback('model_error'); } finally { try { dispatch?.finish(); } catch {} }
  if (!res || res.ok === false) return fallback(res?.code || 'model_error');
  if (res.mocked) return fallback('model_mocked');
  const parsed = parseJson(res.content);
  if (!parsed) return fallback('model_bad_json');
  const v = validateTopics(parsed, { ...gated, pinned: pins.length > 0 });
  // 禁忌复核（模型可能换说法绕开字面过滤；题目字面命中禁忌一律丢弃）
  v.topics = v.topics.filter((t) => { const hit = hitsTaboo(t.title + ' ' + (t.why || ''), taboos); if (hit) v.dropped.push({ title: t.title, reason: 'taboo' }); return !hit; });
  // 模型明确返回空 = "今天不说"，尊重模型（不退回规则）；全部不合格才兜底
  if (!v.topics.length && v.dropped.length) return { ...fallback('model_all_invalid'), dropped: v.dropped };
  return { ok: true, basis: 'model', topics: v.topics, dropped: v.dropped, gatedFacts: gated.facts, model: { ok: true } };
}
