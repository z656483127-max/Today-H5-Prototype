// riskGuards.js — #65 风险设防组（B1a·风控域）：6 条机械校验，纯函数、无副作用、fail-closed。
//
// 对应概念包 A1 §17「七条风险」中除「依赖化（→ #59 毕业机制）」外的 6 条：
//   G1 算命化：禁绝对化断言（你注定 / 你就是这样的人 …）→ 改「观察到…可能…」
//   G2 说教化：只说选项不给命令（禁「你应该 / 你必须 / 建议你」…）
//   G3 审判化：不评分、不评级、不比较（禁数字评分 / 等级 / 排名 …）
//   G4 打卡化：不输出完成率 / 连续天数 / 进度条类指标
//   G5 窥视感：所有引用必须有出处（type+id+at），并带可撤回入口；无出处不输出
//   G6 沉默化：延后 / 拒绝必须带「为什么不给」理由与可回退记录；缺失则 fail-closed 补齐
//
// 设计：每个守卫独立返回 {ok, violations[]}；校验只读文本/结构，不改既有决策逻辑。
// 接入：feed 输出后置 applyFeedGuards（G1-G4 触发→give_now 降 give_brief + 标注；G6 补齐可回退说明）；
//       insights 输出后置 applyInsightGuards（G5：无出处来源剔除、条目不足 2 个有效来源则整条不输出）。
// 版本：1（R1 判定，规则版；不调模型、不读写存储）。
export const RISK_GUARD_VERSION = 1;

export const GUARD_META = Object.freeze({
  G1: { id: 'G1', risk: '算命化', requirement: '每条必须有原文/事件/时间依据，禁止绝对化断言' },
  G2: { id: 'G2', risk: '说教化', requirement: '只给选项不给命令，禁止「你应该」句式' },
  G3: { id: 'G3', risk: '审判化', requirement: '不评分、不评级、不与他人比较' },
  G4: { id: 'G4', risk: '打卡化', requirement: '不输出完成率/连续天数/进度条等指标' },
  G5: { id: 'G5', risk: '窥视感', requirement: '引用必须有出处，并带可撤回入口；无出处不输出' },
  G6: { id: 'G6', risk: '沉默化', requirement: '延后/拒绝必须带理由与可回退记录' },
});

// —— G1 绝对化断言（算命化）——
export const G1_PATTERNS = [
  /你(?:注定|命中注定|生来就?是|天生就?是|永远(?:都)?会|永远不(?:会)?会?)/,
  /命中注定|注定(?:会|要|如此|失败|成功)/,
  /你就是这样的人|你就是(?:个|一个|这种)|你(?:本质上|骨子里)就是/,
  /(?:一定|必然|肯定|绝对|百分之百|铁定)(?:会|能|是|要)/,
  /(?:永远不会|永远都会|从来不会|从不|绝对不可能)/,
  /(?:说明|证明)你(?:就是这样|注定|一定)/,
];
// 绝对化断言的降级改写（“输出改：观察到…可能…”）
const G1_REWRITES = [
  [/你就是这样的人/g, '目前观察到一些模式，可能是'],
  [/你就是(?:个|一个)/g, '目前观察到的倾向，可能是'],
  [/你命中注定|是命中注定/g, '目前观察到一些迹象，可能'],
  [/命中注定|注定会|注定要/g, '可能会'],
  [/你(?:一定|必然|肯定|绝对|百分之百|铁定)(?:会|能|是|要)/g, '你可能会'],
  [/永远不会|永远都会|从不会|从不/g, '目前看暂时可能不会'],
];

// —— G2 命令式说教 ——
export const G2_PATTERNS = [
  /你应该|你必须|你需要|你应当|你(?:得|要)去|你得马上|你必须先/,
  /建议你|劝你|最好你|你最好|听我的|照我说的/,
  /(?:必须|务必|一定)(?:马上|立刻|赶紧)?(?:去|做|改|联系|回复|发送)/,
  /(?:不能|不要)再(?:这样|继续)/,
];
const G2_REWRITES = [
  [/你应该|你应当/g, '你可以考虑'],
  [/你必须|你务必/g, '你可以考虑'],
  [/你需要/g, '你或许可以看看是否需要'],
  [/建议你/g, '可选的做法之一是'],
  [/你得马上去|你最好马上去|必须马上|务必马上|赶紧去/g, '可以考虑尽快'],
  [/听我的|照我说的/g, '可以按你的判断'],
];

// —— G3 评分 / 等级 / 比较（审判化）——
export const G3_PATTERNS = [
  /(?:评分|打分|分数|得分|评级|等级|排名|排行|段位|星级)/,
  /\b\d+(?:\.\d+)?\s*分(?!钟|享|开|析|配|别|离)/,
  /(?:优秀|良好|及格|不合格|差劲|糟糕透了|满分|不及格)/,
  /(?:超过|胜过|击败|不如|落后于)(?:别人|他人|大多数人|同龄人|平均)/,
  /(?:A\+|S\s*级|A\s*级|B\s*级|T0|T1)/,
];
const G3_REWRITES = [
  [/评分|打分|评级|等级|排名|排行|段位|星级/g, '记录'],
  /\b\d+(?:\.\d+)?\s*分(?!钟|享|开|析|配|别|离)/g,
  [/优秀|良好|及格|不合格|差劲|满分|不及格/g, '有变化'],
];

// —— G4 打卡化指标 ——
export const G4_PATTERNS = [
  /连续\s*\d*\s*天|连续打卡|坚持了\s*\d+\s*天|第\s*\d+\s*天/,
  /完成率|打卡率|达标率|进度条|进度\s*\d+\s*%|\d+(?:\.\d+)?\s*%/,
  /还差\s*\d+\s*项|目标\s*\d+\s*项|今日任务\s*\d+|已完成\s*\d+\s*\/\s*\d+/,
];
const G4_REWRITES = [
  [/连续\s*\d*\s*天|连续打卡|坚持了\s*\d+\s*天|第\s*\d+\s*天/g, '已经积累的记录'],
  [/完成率|打卡率|达标率|进度条|进度\s*\d+\s*%/g, '已积累的记录'],
  [/还差\s*\d+\s*项|目标\s*\d+\s*项/g, '已积累的内容'],
];

function violation(guard, code, message, extra = {}) {
  return { guard, code, message, ...extra };
}
function asText(value) {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}
function uniq(list) {
  const seen = new Set();
  const out = [];
  for (const x of list) { if (x && !seen.has(x)) { seen.add(x); out.push(x); } }
  return out;
}
function rewriteWith(text, rules) {
  let out = asText(text);
  for (const rule of rules) {
    if (rule instanceof RegExp) out = out.replace(rule, '（已按安全口径过滤）');
    else out = out.replace(rule[0], rule[1]);
  }
  return out;
}

// G1 算命化：禁绝对化断言；输出建议改写为「观察到…可能…」
export function guardFortune(text) {
  const src = asText(text);
  const violations = [];
  if (!src.trim()) return { ok: true, violations };
  for (const re of G1_PATTERNS) {
    const m = src.match(re);
    if (m) violations.push(violation('G1', 'g1.absolute_claim', '绝对化断言：' + m[0], { match: m[0] }));
  }
  const safeText = rewriteWith(src, G1_REWRITES);
  return { ok: violations.length === 0, violations, safeText };
}

// G2 说教化：禁命令式；改写为「可以考虑…（选项之一）」
export function guardPreach(text) {
  const src = asText(text);
  const violations = [];
  if (!src.trim()) return { ok: true, violations };
  for (const re of G2_PATTERNS) {
    const m = src.match(re);
    if (m) violations.push(violation('G2', 'g2.command', '命令式说教：' + m[0], { match: m[0] }));
  }
  const safeText = rewriteWith(src, G2_REWRITES);
  return { ok: violations.length === 0, violations, safeText };
}

// G3 审判化：禁评分/等级/比较
export function guardJudgment(text) {
  const src = asText(text);
  const violations = [];
  if (!src.trim()) return { ok: true, violations };
  for (const re of G3_PATTERNS) {
    const m = src.match(re);
    if (m) violations.push(violation('G3', 'g3.scoring', '评分/等级/比较：' + m[0], { match: m[0] }));
  }
  const safeText = rewriteWith(src, G3_REWRITES);
  return { ok: violations.length === 0, violations, safeText };
}

// G4 打卡化：禁完成率/连续天数/进度条
export function guardCheckin(text) {
  const src = asText(text);
  const violations = [];
  if (!src.trim()) return { ok: true, violations };
  for (const re of G4_PATTERNS) {
    const m = src.match(re);
    if (m) violations.push(violation('G4', 'g4.checkin_metric', '打卡化指标：' + m[0], { match: m[0] }));
  }
  const safeText = rewriteWith(src, G4_REWRITES);
  return { ok: violations.length === 0, violations, safeText };
}

// 汇总文本守卫（G1-G4）：供 feed 后置校验使用
export function rewriteAll(text) {
  return [G1_REWRITES, G2_REWRITES, G3_REWRITES, G4_REWRITES].reduce((acc, rules) => rewriteWith(acc, rules), asText(text));
}
export function guardText(text) {
  const results = [guardFortune(text), guardPreach(text), guardJudgment(text), guardCheckin(text)];
  const violations = results.flatMap((r) => r.violations);
  return {
    ok: violations.length === 0,
    violations,
    guards: uniq(violations.map((v) => v.guard)),
    safeText: rewriteAll(text),
  };
}

// G5 窥视感：引用必须有出处（type/id/at 三件套）且带可撤回入口
const CITATION_TYPES = ['task', 'memory'];
function validAt(value) {
  if (typeof value === 'string' && value.trim()) return Number.isFinite(new Date(value).getTime());
  return false;
}
export function guardCitation(source) {
  const violations = [];
  if (!source || typeof source !== 'object') {
    return { ok: false, violations: [violation('G5', 'g5.no_source', '来源缺失')] };
  }
  if (!CITATION_TYPES.includes(source.type)) violations.push(violation('G5', 'g5.bad_type', '来源类型无效：' + String(source.type)));
  if (typeof source.id !== 'string' || !source.id.trim()) violations.push(violation('G5', 'g5.no_id', '来源缺少 id'));
  if (!validAt(source.at)) violations.push(violation('G5', 'g5.no_time', '来源缺少可解析时间'));
  return { ok: violations.length === 0, violations };
}
export function guardRevocable(entry) {
  const violations = [];
  if (!entry || typeof entry !== 'object') return { ok: false, violations: [violation('G5', 'g5.no_revocable', '缺少可撤回入口')] };
  if (typeof entry.method !== 'string' || !entry.method) violations.push(violation('G5', 'g5.bad_revocable', '可撤回入口缺少 method'));
  if (typeof entry.path !== 'string' || !entry.path.startsWith('/api/tomorrow/')) violations.push(violation('G5', 'g5.bad_revocable', '可撤回入口 path 无效'));
  return { ok: violations.length === 0, violations };
}

// G6 沉默化：later/skip 必须有理由 + 可回退记录
const ROLLBACK_HINT = /撤回|撤销|恢复|到期|重试|重做|对账|可查|可删/;
export function guardSilence(item) {
  const violations = [];
  if (!item || typeof item !== 'object') return { ok: false, violations: [violation('G6', 'g6.invalid_item', '条目无效')] };
  if (item.decision !== 'later' && item.decision !== 'skip') return { ok: true, violations };
  const reason = asText(item.reason);
  if (!reason.trim()) violations.push(violation('G6', 'g6.no_reason', '延后/拒绝缺少「为什么不给」理由'));
  const hasRollback = item.decision === 'later'
    ? Boolean(item.deferredUntil || item.taskState === 'deferred' || ROLLBACK_HINT.test(reason))
    : Boolean((Array.isArray(item.feedbackItems) && item.feedbackItems.length > 0) || ROLLBACK_HINT.test(reason));
  if (!hasRollback) violations.push(violation('G6', 'g6.no_rollback', '延后/拒绝缺少可回退记录'));
  return { ok: violations.length === 0, violations };
}

// 从 feed item 提取待校验文本：系统生成文本 + 卡片会原样展示的引文（evidence/source）。
// 口径：风险设防针对“输出面”——用户原话被系统引用展示时同样按输出校验（fail-closed）。
function feedGuardTexts(item) {
  const texts = [];
  if (typeof item.title === 'string') texts.push(item.title);
  if (typeof item.reason === 'string') texts.push(item.reason);
  if (typeof item.source === 'string') texts.push(item.source);
  if (item.brief && typeof item.brief === 'object') {
    if (typeof item.brief.conclusion === 'string') texts.push(item.brief.conclusion);
    if (Array.isArray(item.brief.evidence)) texts.push(...item.brief.evidence.filter((x) => typeof x === 'string'));
    if (Array.isArray(item.brief.uncertainties)) texts.push(...item.brief.uncertainties.filter((x) => typeof x === 'string'));
  }
  return texts;
}

/**
 * feed 输出后置校验（不改决策逻辑）：
 * - G1-G4 任一触发 → 该卡 decision 若为 give_now 则降为 give_brief（不升不换），reason 追加「已按安全口径过滤」，
 *   并附 safety {filtered:true, guards, version}；
 * - G6 触发 → 仅在 reason 追加可回退说明（不改变决策），附 safety {filtered:false, guards:['G6'], note}；
 * - 无效条目 fail-closed 剔除（不输出）。
 * 干净条目原样返回（不加字段），保证“无违禁时输出不变”。
 * enabled=false 为显式关闭开关（默认开；fail-closed：只有显式 false 才整体放行，便于回滚）。
 */
export function applyFeedGuards(items, { enabled = true } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (enabled === false) return { items: list.slice(), summary: { version: RISK_GUARD_VERSION, enabled: false, checked: list.length, kept: list.length, dropped: 0, filtered: 0, filteredIds: [], guards: { G1: 0, G2: 0, G3: 0, G4: 0, G5: 0, G6: 0 } } };
  const summary = { version: RISK_GUARD_VERSION, enabled: true, checked: 0, kept: 0, dropped: 0, filtered: 0, filteredIds: [], guards: { G1: 0, G2: 0, G3: 0, G4: 0, G5: 0, G6: 0 } };
  const out = [];
  for (const raw of list) {
    summary.checked += 1;
    if (!raw || typeof raw !== 'object') { summary.dropped += 1; continue; }
    const item = { ...raw };
    const textChecks = feedGuardTexts(item).map((t) => guardText(t));
    const violations = textChecks.flatMap((r) => r.violations);
    const guardIds = uniq(violations.map((v) => v.guard));
    const silence = guardSilence(item);
    for (const id of guardIds) summary.guards[id] += 1;
    for (const v of silence.violations) summary.guards[v.guard] += 1;
    if (violations.length > 0) {
      if (item.decision === 'give_now') item.decision = 'give_brief';
      item.reason = (asText(item.reason) ? asText(item.reason) + '；' : '') + '已按安全口径过滤';
      const safetyGuards = uniq([...guardIds, ...(silence.violations.length > 0 ? ['G6'] : [])]);
      item.safety = { filtered: true, version: RISK_GUARD_VERSION, guards: safetyGuards, note: '已按安全口径过滤' };
      summary.filtered += 1;
      summary.filteredIds.push(item.id || null);
    } else if (silence.violations.length > 0) {
      item.reason = (asText(item.reason) ? asText(item.reason) + '；' : '') + '可回退：反馈可撤回 / 任务可重试';
      item.safety = { filtered: false, version: RISK_GUARD_VERSION, guards: ['G6'], note: '已补齐可回退说明' };
    }
    summary.kept += 1;
    out.push(item);
  }
  return { items: out, summary };
}

// —— insights G5 后置：出处校验 + 可撤回入口 + 无出处剔除 ——
function revocableForSource(source) {
  if (source.type === 'memory') return { kind: 'memory', id: source.id, method: 'DELETE', path: '/api/tomorrow/memory/' + encodeURIComponent(source.id), note: '删除该记忆即撤回引用（需带当前 version）' };
  return { kind: 'task', id: source.id, method: 'GET', path: '/api/tomorrow/tasks/' + encodeURIComponent(source.id), note: '可查看来源；此引用的撤回见条目级入口' };
}
function revocableForItem(topic) {
  return { kind: 'theme_feedback', theme: String(topic || ''), method: 'POST', path: '/api/tomorrow/feedback', body: { theme: String(topic || ''), kind: 'not_interested' }, undo: { method: 'DELETE', path: '/api/tomorrow/feedback/{feedbackId}' }, note: '按主题标记不感兴趣即撤回该条引用；删除反馈即恢复' };
}

/**
 * insights 输出后置 G5 校验：
 * - 每个 source 必须出处齐全（type/id/at）且可撤回入口可校验，否则该来源剔除；
 * - 有效来源 < 2（L1 事实回溯阈值）→ 整条不输出；
 * - 条目级附 revocable（主题反馈：not_interested + 撤回入口）。
 * enabled=false 为显式关闭开关（默认开；fail-closed）。
 */
export function applyInsightGuards(items, { enabled = true } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (enabled === false) return { items: list.slice(), summary: { version: RISK_GUARD_VERSION, enabled: false, checked: list.length, kept: list.length, dropped: 0, sourcesRemoved: 0, guards: { G5: 0 } } };
  const summary = { version: RISK_GUARD_VERSION, enabled: true, checked: 0, kept: 0, dropped: 0, sourcesRemoved: 0, guards: { G5: 0 } };
  const out = [];
  for (const raw of list) {
    summary.checked += 1;
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.sources)) { summary.dropped += 1; summary.guards.G5 += 1; continue; }
    const sources = [];
    for (const s of raw.sources) {
      const c = guardCitation(s);
      const r = guardRevocable(revocableForSource(s));
      if (!c.ok || !r.ok) { summary.sourcesRemoved += 1; summary.guards.G5 += 1; continue; }
      sources.push({ ...s, citation: { type: s.type, id: s.id, at: s.at }, revocable: revocableForSource(s) });
    }
    if (sources.length < 2) { summary.dropped += 1; summary.guards.G5 += 1; continue; }
    const item = { ...raw, count: sources.length, sources, revocable: revocableForItem(raw.topic), safety: { filtered: sources.length !== raw.sources.length, version: RISK_GUARD_VERSION, guards: sources.length !== raw.sources.length ? ['G5'] : [] } };
    summary.kept += 1;
    out.push(item);
  }
  return { items: out, summary };
}

export const RISK_GUARDS = Object.freeze({ guardFortune, guardPreach, guardJudgment, guardCheckin, guardCitation, guardRevocable, guardSilence, guardText, applyFeedGuards, applyInsightGuards });
