// 明说「记住 X」→ 当场写入记忆并回执「记忆已更新：X」（cc 2026-12-06，按 Today 原版）【应用服务 L4】。
// Today 依据：chat 文案 memoryUpdatedFromChat「记忆已更新：%s」——对话中的记忆写入对用户可见
// （spec-L3-L6 §1.6.6）；记忆可读、可改、可擦（forensic-rest §1381）。
// 口径：只认**明说要记**（「记住…」「帮我记住…」「你要记得…」）且路由判为记忆陈述的句子；自述里顺带的事
// （「我最近在学游泳」）仍走「抽取候选 → 你确认 / 夜间整理」，不擅自当真。带时间的「记住明天三点开会」路由判任务，不进这里。
// 写入失败只少一行回执，不阻断对话；已在记忆里的同一句不重复写（duplicate）。
import { createMemoryStore } from '../memory.js';
import { composerRoute, routeIntent } from '../intentRouter.js';
import { attachTimeContext } from '../memory/timeContext.js';

// 存储意图的最高优先级口径（3.0 手册：「存/记住/写下来/记一笔」不可被跳过）。
// 2026-12-13 真机抓到：「记一下：我夫人不吃香菜」只进了待确认、没直写——KEEP_RE 当时只认「记住/记牢/记得」。
// 补上常用说法；仍靠 explicitMemoryText 的「必须在句首（或跟发语词）」+ 非应答/非回忆/非任务 的整体把关防误触。
const KEEP_RE = /(?:请|麻烦)?(?:帮我|你)?(?:要)?(?:记住|记牢|记得|记一下|记一笔|记下来|记下|存下来|存一下|写下来)(?:了|喽|哦|啊)?[：:，,\s]*/u;
const SOURCE = '对话 · 你说的'; // 与前端「记住」直写口径一致（POST /api/tomorrow/memory），两条路径同一来源标签

// 句尾补一句「…，帮我记住 / 记一下 / 你记着」也是明说要记（cc 12-09 真机：「我对花生过敏，帮我记住」只进了候选）。
// 必须有逗号/句号隔开、且带「帮我/给我/你」或是「记一下/记下来」——防「这个我记住了」「嗯嗯，记住了」（他在应答）被当指令（交叉验证抓到：裸「，记住了」曾匹配）。
const TRAIL_KEEP_RE = /[，,。；;\s]+(?:请|麻烦)?(?:(?:你)?(?:帮我|给我)(?:记住|记牢|记一下|记下来|记下|记着)|你(?:要)?(?:记住|记牢|记着)|记一下|记下来)(?:了|哦|啊|喔|吧)?(?:这个|这件事|这点|这条)?[。！!～~\s]*$/u;
// 句尾形态的正文不能只是应答（「嗯嗯，记一下」「好的，记下来」是在接话，不是要记什么）
const FILLER_BODY = /^(?:嗯+|嗯嗯|哦+|噢+|好+的?|好吧|行+|可以|ok|OK|收到|知道了?|明白了?|懂了|谢谢|谢了|多谢|对|是的?|没问题|那|然后)[啊呀吧哈～~！!。，,\s]*$/u;

function trailingKeepBody(s) {
  const t = s.match(TRAIL_KEEP_RE);
  if (!t || /[吗呢？?]\s*$/.test(s)) return null;
  const body = s.slice(0, t.index).replace(/^(?:对了|另外|还有|顺便)[，,\s]*/u, '').trim();
  return body.length >= 2 && body.length <= 300 && !FILLER_BODY.test(body) ? body : null;
}

export function explicitMemoryText(text) {
  const s = String(text || '').trim();
  const lead = s.match(KEEP_RE);
  const m = lead && /^(?:对了|另外|还有|顺便|好|嗯|那)?[，,\s]*$/u.test(s.slice(0, lead.index)) ? lead : null;
  if (!m) {
    const body = trailingKeepBody(s);
    if (!body) return null;
    return explicitBodyOk(body, s) ? body : null;
  }
  // 存储意图词（记住/记一下/记一笔/存下来…）必须出现在句首（可带「对了，」这类发语）：「我记得你说过…」是他在回忆，不是要你记（上面已判）
  if (/[吗呢？?]\s*$/.test(s) || /(?:还|是否|是不是)记得/.test(s)) return null; // 回忆 / 质疑，不是要记
  // 带时间动作的（「记住明天三点开会」）在输入框就判成计划 → 走任务；任务 / 文档意图也不越权写记忆
  const composer = composerRoute(s);
  // A first-person commitment may look like a plan to the composer.
  // Admit only a dated statement, never a request to act or an ambiguous date.
  if (composer?.route !== 'chat') {
    const claim = s.slice(m.index + m[0].length);
    if (composer?.reasonCode !== 'composer-time-action' ||
        !/^我(?:在)?(?:本周|这周|下周|周|星期|今天|明天|后天)/u.test(claim) ||
        /提醒|帮我|通知|闹钟|待办|安排一下|别再|不要|[？?]/u.test(claim)) return null;
    const ctx = attachTimeContext({ text:claim }).timeContext;
    if (ctx?.status !== 'resolved' || !ctx.date) return null;
  }
  const intent = routeIntent(s);
  if (!intent || !['memory', 'chat'].includes(intent.intent) || (intent.intent === 'memory' && intent.memoryKind !== 'fact')) return null;
  const body = s.slice(m.index + m[0].length).replace(/^[：:，,。\s]+|[。！!～~\s]+$/gu, '').trim();
  if (body.length < 2 || body.length > 300) return null;
  // 「记住别再推荐火锅」是禁忌指令：走禁提规则（确认后生效），不当普通事实写
  const bodyIntent = routeIntent(body);
  if (bodyIntent && bodyIntent.intent === 'memory' && bodyIntent.memoryKind === 'taboo') return null;
  if (/别再|不要再|以后(?:都|也)?(?:别|不要)|别(?:给我|跟我)?(?:推|提醒|打扰|发)|不要(?:给我|跟我)?(?:推|提醒|打扰|发)/u.test(body)) return null;
  return body;
}

// 句尾形态的同一套把关：问句/回忆不算；任务/文档意图不越权；禁忌指令走禁提
function explicitBodyOk(body, whole) {
  if (/(?:还|是否|是不是)记得/.test(whole)) return false;
  const composer = composerRoute(whole);
  if (!composer || composer.route !== 'chat') return false;
  const intent = routeIntent(body);
  if (intent && intent.intent === 'memory' && intent.memoryKind === 'taboo') return false;
  if (intent && !['memory', 'chat'].includes(intent.intent)) return false;
  if (/别再|不要再|以后(?:都|也)?(?:别|不要)/u.test(body)) return false;
  return true;
}

export function rememberExplicit(actor, text, { store = null, source = null } = {}) {
  const body = explicitMemoryText(text);
  if (!body) return null;
  try {
    const mem = store || createMemoryStore();
    let beforeText = new Map();
    try { beforeText = new Map((mem.list({ actor, scope: 'global' }).items || []).map((f) => [f.factId, f.text])); } catch {}
    // P0-1 写侧来源（R7.1，additive）：明说「记住」的事实带真实 origin + 会话/消息/轮次上下文（有才写，无则省略）。
    const s = source && typeof source === 'object' && !Array.isArray(source) ? source : {};
    const pick = (key, max) => (typeof s[key] === 'string' && s[key].trim() ? { [key]: s[key].trim().slice(0, max) } : {});
    const sourceFields = { origin: 'user_statement', ...pick('conversationId', 100), ...pick('messageId', 120), ...pick('turnId', 100), ...pick('sourceKind', 40) };
    const saved = mem.saveAs('chat', actor, attachTimeContext({ text: body, scope: 'global', certainty: 'stated', source: SOURCE, ...sourceFields }));
    if (!saved || !saved.ok || !saved.fact) return null;
    // 同一属性的新值覆盖旧值（memory/slots 槽位对账）：回执带上被替换的旧说法，回复不再反问"哪个是现在的"
    const superseded = (saved.slotUpdates || []).filter((u) => u.op === 'supersede')
      .map((u) => beforeText.get(u.factId)).filter(Boolean).map((t) => String(t).slice(0, 80));
    return { factId: saved.fact.factId, text: saved.fact.text, op: saved.duplicate ? 'duplicate' : 'create', ...(superseded.length ? { superseded } : {}) };
  } catch { return null; }
}
