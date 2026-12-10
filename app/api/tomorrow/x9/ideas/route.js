import { NextResponse } from 'next/server';
// 调度内核（AGENT-ROLES §6.3）：打开页面即调模型的洞察是 content.insight 作业（即时车道：预算闸/超时/审计；不过闸或超时 → 照旧回落规则）
import { runJob } from '@/server/tomorrow/kernel/scheduler';
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { complete, createMemoryStore } from '@/server/tomorrow/application/x9Ideas';
import { storeForOwner } from '@/server/tomorrow/application/persistence';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// 点子端点（2026-12-01 改造：点子 = AI 能力提案「我可以为你做的事」，非事件/催办）
// GET /api/tomorrow/x9/ideas → 读用户真实状态（记忆/待处置任务/称呼）→ LLM 生成分组提案
// 缓存 10 分钟（内存，单进程；重启失效可接受）。LLM 不可用 → 显式 ok:false（不编内容）。
const CACHE = new Map();
const CACHE_MS = 10 * 60 * 1000;

const IDEAS_PROMPT = [
  '你是一个个人助手，要根据用户真实状态，提出「我可以为你做的事」提案（点子）。',
  '规则：',
  '1. 每条提案必须基于输入里的具体事实（记忆/待处置任务/称呼/时间），没有事实支撑的提案不要给。',
  '2. 每条 = 标题（≤20字，像"补上部分数据回落时的提示规则"这种具体行动）+ 一段承诺（≤80字，以"我可以"开头，说清做了会带来什么）。',
  '3. 分 2-3 组，组名用产品语（如：效率提升 / 财务管理 / 健康与健身 / 更多点子），按用户状态选最合适的组。',
  '4. 只输出 JSON：{"groups":[{"name":"组名","ideas":[{"title":"...","promise":"我可以..."}]}]}；没有可给的就 {"groups":[]}。',
  '5. 禁止：编造用户没有说过的信息、承诺无法做的事、出现评分或评估用户。',
].join('\n');

export async function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const actor = session.actor;
  try {
    const hit = CACHE.get(actor);
    if (hit && Date.now() - hit.at < CACHE_MS) {
      return Response.json({ object: 'x9Ideas', groups: hit.groups, generatedAt: hit.at, cached: true }, { headers: session.headers });
    }
    // 读真实状态
    let facts = [];
    try {
      const m = createMemoryStore().list({ actor, scope: 'global' });
      facts = (m && m.ok ? m.items : []).filter((f) => ['fact', 'goal', undefined, null].includes(f.type) && f.text).slice(0, 8).map((f) => f.text);
    } catch (_) { facts = []; }
    let pending = [];
    try {
      pending = storeForOwner(actor).tasks.list({ limit: 50 }).filter((t) => t && t.taskType === 'plan' && (t.disposition || 'pending') === 'pending').slice(0, 5).map((t) => (t.result && t.result.title) || t.name || '');
    } catch (_) { pending = []; }
    /* 禁提穿透修复（GAP 实测 P1）：生成点子前必须读用户明确不让提的事——
       既进 prompt（模型不许提），也做生成后过滤（双保险）。 */
    let taboos = [];
    try {
      /* 正确读法：mergedTabooEntries(actor) 是唯一去重口径（taboos route / profile 同源）。
         之前误用不存在的 createTabooStore → import 抛错被 catch 吞掉 → 禁令恒空 → 穿透。 */
      const { mergedTabooEntries } = await import('@/server/tomorrow/application/taboos.js');
      const t = mergedTabooEntries(actor);
      taboos = (Array.isArray(t) ? t : []).map((x) => String((x && (x.text || x.topic)) || '')).filter(Boolean).slice(0, 10);
    } catch (_) { taboos = []; }
    const stateText = [
      '用户记忆：' + (facts.length ? facts.join('；') : '（暂无）'),
      '待处置任务：' + (pending.length ? pending.filter(Boolean).join('；') : '（暂无）'),
      taboos.length ? ('用户明确不让再提的事（提案里绝对不许出现、也不许拐弯暗示）：' + taboos.join('；')) : '',
      '当前时间：' + new Date().toLocaleString('zh-CN'),
    ].filter(Boolean).join('\n');
    const r = await runJob('content.insight', { actor: session.actor, trigger: 'x9.ideas', timeoutMs: 90e3 },
      (signal) => complete({ messages: [{ role: 'system', content: IDEAS_PROMPT }, { role: 'user', content: stateText }], json: true, temperature: 0.7, signal }));
    if (!r || r.ok === false || r.mocked) {
      return Response.json({ object: 'x9Ideas', ok: false, groups: [], message: '点子生成不可用：' + ((r && (r.message || r.code)) || '模型未启用') }, { headers: session.headers });
    }
    let parsed = null;
    try { parsed = JSON.parse(r.content || '{}'); } catch (e) { parsed = null; }
    /* 生成后过滤：标题/承诺里出现禁提关键词的提案直接丢弃（不看模型脸色） */
    /* 禁令 → 核心词：剥掉「的事/的事了/这件事/呢吧啊了」等虚词外壳，
       用核心名词做匹配（实测 bug：禁令「钓鱼的事了」过滤整句匹配不到「爸爸钓鱼物品清单」）。 */
    const tabooKeys = taboos.map((t) => String(t || '')
      .replace(/(?:这件事|那件事|的事|的事了|事了|的事呀|的事吧|事情)/g, '')
      .replace(/[的了呢吧啊呀哦。，,.!?！？\s]/g, '')
      .trim())
      .filter((k) => k.length >= 2);
    const tabooHit = (txt) => {
      const s = String(txt || '');
      return tabooKeys.some((k) => s.includes(k));
    };
    const groups = Array.isArray(parsed && parsed.groups) ? parsed.groups
      .filter((g) => g && typeof g.name === 'string' && Array.isArray(g.ideas))
      .map((g) => ({
        name: String(g.name).slice(0, 20),
        ideas: g.ideas.filter((i) => i && i.title && i.promise && !tabooHit(i.title + i.promise)).slice(0, 6).map((i) => ({
          title: String(i.title).slice(0, 40),
          promise: String(i.promise).slice(0, 160),
        })),
      })).filter((g) => g.ideas.length) : [];
    CACHE.set(actor, { groups, at: Date.now() });
    return Response.json({ object: 'x9Ideas', groups, generatedAt: Date.now(), cached: false }, { headers: session.headers });
  } catch (e) {
    return Response.json(errorBody('demo.storage_error', '点子生成失败：' + String((e && e.message) || e)), { status: 503, headers: session.headers });
  }
}
