// 明说「记住 X」→ 当场写入记忆并回执「记忆已更新：X」（cc 2026-12-06，按 Today 原版）【应用服务 L4】。
// Today 依据：chat 文案 memoryUpdatedFromChat「记忆已更新：%s」——对话中的记忆写入对用户可见
// （spec-L3-L6 §1.6.6）；记忆可读、可改、可擦（forensic-rest §1381）。
// 口径：只认**明说要记**（「记住…」「帮我记住…」「你要记得…」）且路由判为记忆陈述的句子；自述里顺带的事
// （「我最近在学游泳」）仍走「抽取候选 → 你确认 / 夜间整理」，不擅自当真。带时间的「记住明天三点开会」路由判任务，不进这里。
// 写入失败只少一行回执，不阻断对话；已在记忆里的同一句不重复写（duplicate）。
import { createMemoryStore } from '../memory.js';
import { composerRoute, routeIntent } from '../intentRouter.js';

const KEEP_RE = /(?:请|麻烦)?(?:帮我|你)?(?:要)?(?:记住|记牢|记得)(?:了|喽|哦|啊)?[：:，,\s]*/u;
const SOURCE = '对话 · 你说的'; // 与前端「记住」直写口径一致（POST /api/tomorrow/memory），两条路径同一来源标签

export function explicitMemoryText(text) {
  const s = String(text || '').trim();
  const m = s.match(KEEP_RE);
  if (!m) return null;
  // 「记住」得在句首（可带「对了，」这类发语）：「我记得你说过…」是他在回忆，不是要你记
  if (!/^(?:对了|另外|还有|顺便|好|嗯|那)?[，,\s]*$/u.test(s.slice(0, m.index))) return null;
  if (/[吗呢？?]\s*$/.test(s) || /(?:还|是否|是不是)记得/.test(s)) return null; // 回忆 / 质疑，不是要记
  // 带时间动作的（「记住明天三点开会」）在输入框就判成计划 → 走任务；任务 / 文档意图也不越权写记忆
  const composer = composerRoute(s);
  if (!composer || composer.route !== 'chat') return null;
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

export function rememberExplicit(actor, text, { store = null } = {}) {
  const body = explicitMemoryText(text);
  if (!body) return null;
  try {
    const mem = store || createMemoryStore();
    let beforeText = new Map();
    try { beforeText = new Map((mem.list({ actor, scope: 'global' }).items || []).map((f) => [f.factId, f.text])); } catch {}
    const saved = mem.save(actor, { text: body, scope: 'global', certainty: 'stated', source: SOURCE });
    if (!saved || !saved.ok || !saved.fact) return null;
    // 同一属性的新值覆盖旧值（memory/slots 槽位对账）：回执带上被替换的旧说法，回复不再反问"哪个是现在的"
    const superseded = (saved.slotUpdates || []).filter((u) => u.op === 'supersede')
      .map((u) => beforeText.get(u.factId)).filter(Boolean).map((t) => String(t).slice(0, 80));
    return { factId: saved.fact.factId, text: saved.fact.text, op: saved.duplicate ? 'duplicate' : 'create', ...(superseded.length ? { superseded } : {}) };
  } catch { return null; }
}
