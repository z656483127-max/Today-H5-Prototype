// tckCard.js —— 明天页卡写卡（生成层）。输入：判断层选出的题目 + 关联素材；输出：.tckb 卡片包。
// 流程：AI 按规范写 TSX → 安全闸门 + 打包（server/tck/bundler）→ 失败带错误让 AI 改 1 次 → 仍失败用规则模板卡（同为 TCK 包，basis=template）。
// 规则模板卡保证"模型不可用时首页仍有卡"，且永远能过闸门（文本经转义/净化）。
// 分层：本文件（生成层 L4）不直连判断层/模型；选题函数 selectTopics 与模型入口 llm 由应用服务经读取模型
// readModels/tckGeneration（L3）注入（L4→L3→L2），与既有链路的逐层约束一致。llm 缺省 = 不调模型，直接规则模板卡。
import { buildTckb } from '../../tck/bundler.mjs';
import { ROOT_CLASS } from '../../tck/gate.mjs';

export const SPEC_VERSION = 'tomorrow-card-spec/1';
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };
/** 净化将进入卡片源码的用户文本：去掉会触发闸门的敏感词与危险协议（只影响显示，不改原素材）。 */
export const sanitizeText = (s) => String(s ?? '').replace(/constructor|__proto__/gi, '').replace(/(javascript|vbscript)\s*:/gi, '$1');
const lit = (s) => JSON.stringify(sanitizeText(s));

const EXAMPLE = `import { Action, defineManifest, defineSlots, useResolvedSlots } from '@tomorrow/tck';
import { MessageCircleQuestion } from 'lucide-react';

const slots = defineSlots({
  actions: { defaultValue: [{
    id: 'continue', label: '接着把抬头定下来', action: 'chat.composer.fill',
    payload: { text: '接着 12 月 3 日聊的报销：发票抬头到底开公司全称还是分公司？请对比两种开法对报销流程和税务的影响，给出建议。' },
  }] },
  updatedAt: { defaultValue: null },
});

export const manifest = defineManifest({
  type: 'feed', layout: 'auto-height', id: 'card', name: '报销抬头还没定，周五前要交',
  version: '0.1.0', summary: '12 月 3 日问过报销发票抬头，聊到一半没定论；你说周五前要交报销单。', slots,
});

const POINTS = [['12/3', '问过抬头开法，没定论'], ['周五', '报销单截止']];

export default function Card() {
  const { actions } = useResolvedSlots(slots);
  return (
    <div className="${ROOT_CLASS}">
      <header className="mb-2.5 flex items-center gap-1.5">
        <MessageCircleQuestion aria-hidden="true" className="size-3.5 tck-coarse:size-4 text-sky-500" strokeWidth={2.5} />
        <span className="text-[11px] tck-coarse:text-[13px] font-bold tracking-wider uppercase text-sky-500">没聊完 · 报销</span>
      </header>
      <h3 className="text-[16px] tck-coarse:text-[18px] font-bold leading-[1.45] tracking-tight text-black/82 dark:text-white/92">报销抬头还没定，周五前要交</h3>
      <div className="mt-3 flex flex-col gap-2">
        {POINTS.map(([k, v]) => (
          <div key={k} className="flex items-baseline gap-2.5 rounded-xl bg-black/[0.022] px-3.5 py-2.5 dark:bg-white/[0.04]">
            <span className="shrink-0 font-bold tabular-nums text-sky-500">{k}</span>
            <span className="text-black/60 dark:text-white/70">{v}</span>
          </div>
        ))}
      </div>
      <footer className="mt-3.5 flex flex-wrap gap-2.5">
        {actions.map((a) => (
          <Action key={a.id} id={a.id} action={a.action} payload={a.payload}
            className="inline-flex items-center justify-center rounded-xl bg-sky-500 px-4 py-2 text-[14px] tck-coarse:text-[16px] font-semibold text-white">{a.label}</Action>
        ))}
      </footer>
    </div>
  );
}`;

export function buildWritePrompt({ topic, facts, nowText }) {
  const lines = facts.map((f) => `[${f.id}] (${f.kind || f.source}${f.occurredAt ? ' · ' + f.occurredAt.slice(0, 16).replace('T', ' ') : ''}) ${clip(f.text, 600)}`);
  return [
    { role: 'system', content: `你是 Tomorrow 的卡片生成器：为一件事写一张首页卡片，输出一个完整的 TSX 文件（只输出代码，放在一个 \`\`\`tsx 代码块里）。
## 硬性要求（违反即作废）
1. 只许 import：'@tomorrow/tck'（Action / defineManifest / defineSlots / useResolvedSlots / useTheme）、'lucide-react'（图标）、'react'。
2. 必须 export const manifest = defineManifest({ type:'feed', layout:'auto-height', id:'card', name, version:'0.1.0', summary, slots })，manifest 里全是字面量。
3. 必须 export default 一个函数组件；根容器 className 逐字为：${ROOT_CLASS}
4. 按钮只用 <Action>，动作写在 defineSlots 的 actions.defaultValue 里，action 只能是 'chat.composer.fill'；payload.text 是一句完整、可直接发送的追问，带上时间和具体内容。
5. 禁止：window/document/fetch/定时器/存储/eval/dangerouslySetInnerHTML/<a>/<iframe>/<script>/<form>；不写注释。
6. 只用素材里出现过的事实，不编造；分清谁说的："助手："开头的是建议，不等于用户已决定或已做；没有证据的事不写成"没做/没核实"，写"还没看到结论"；name 是判断句（≤20 字）；summary ≤80 字且含素材里的具体时间或数字（素材没有就不写数字）。
7. 版式自由发挥（列表/对比/进度/时间线都可以），用 Tailwind 类；颜色从 sky/teal/amber/rose/slate 里选一个主色；同时写 dark: 变体。
## 正例
\`\`\`tsx
${EXAMPLE}
\`\`\`` },
    { role: 'user', content: `现在：${nowText || new Date().toISOString()}\n题目：${topic.title}\n为什么今天说：${topic.why || ''}\n类型：${topic.kind || ''}\n\n## 素材（只能用这些事实）\n${lines.join('\n') || '（无）'}` },
  ];
}

/**
 * 事实核对（任务 ⑩）：卡里出现的 ≥2 位数字（日期、时间、金额、次数）必须能在素材原文 / 素材时间 / 当前时间 / 选题里找到。
 * 取卡片源码里的字符串字面量与 JSX 文本；跳过 className / import / id / key / action / icon 等非展示值。
 * 单个数字不查（"3 件事"之类低风险，查了误报多）。返回找不到的数字列表（空 = 通过）。
 */
export function factCheck(source, { facts = [], nowText = '', topic = {} } = {}) {
  const corpus = new Set();
  const addNums = (t) => { for (const m of String(t || '').matchAll(/\d+(?:\.\d+)?/g)) { corpus.add(m[0]); corpus.add(String(Number(m[0]))); } };
  for (const f of facts) { addNums(f.text); addNums(f.occurredAt); }
  addNums(nowText); addNums(topic.title); addNums(topic.why);
  const shown = [];
  const SKIP = /(className|from|import|id|key|action|icon|href|src|version|layout|type|aria-[\w-]+|data-[\w-]+)\s*[=:]\s*\{?\s*$/;
  for (const m of String(source).matchAll(/(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)) {
    const before = source.slice(Math.max(0, m.index - 40), m.index);
    if (SKIP.test(before) || m[2].includes('${')) continue;
    shown.push(m[2]);
  }
  for (const m of String(source).matchAll(/>([^<>{}]+)</g)) shown.push(m[1]);
  const bad = new Set();
  for (const t of shown) for (const m of t.matchAll(/\d+(?:\.\d+)?/g)) {
    if (m[0].replace('.', '').length < 2) continue;
    if (!corpus.has(m[0]) && !corpus.has(String(Number(m[0])))) bad.add(m[0]);
  }
  return [...bad];
}

export function extractCode(content) {
  const s = String(content || '');
  const m = s.match(/```(?:tsx|jsx|ts|js)?\s*\n([\s\S]*?)```/);
  return (m ? m[1] : s).trim();
}

/** 规则模板卡：不依赖模型，题目 + 素材要点 + 一个"接着聊"按钮。 */
export function templateSource({ topic, facts }) {
  const points = facts.slice(0, 4).map((f) => [f.occurredAt ? f.occurredAt.slice(5, 10).replace('-', '/') : '', clip(f.text, 60)]);
  const ask = `关于「${clip(topic.title, 40)}」，${topic.why ? clip(topic.why, 80) + '。' : ''}请帮我梳理现状并给出下一步建议。`;
  return `import { Action, defineManifest, defineSlots, useResolvedSlots } from '@tomorrow/tck';
const slots = defineSlots({ actions: { defaultValue: [{ id: 'continue', label: '接着聊', action: 'chat.composer.fill', payload: { text: ${lit(ask)} } }] }, updatedAt: { defaultValue: null } });
export const manifest = defineManifest({ type: 'feed', layout: 'auto-height', id: 'card', name: ${lit(clip(topic.title, 20))}, version: '0.1.0', summary: ${lit(clip(topic.why || topic.title, 80))}, slots });
const POINTS = ${JSON.stringify(points.map(([a, b]) => [sanitizeText(a), sanitizeText(b)]))};
export default function Card() {
  const { actions } = useResolvedSlots(slots);
  return (
    <div className="${ROOT_CLASS}">
      <span className="mb-2.5 text-[11px] tck-coarse:text-[13px] font-bold tracking-wider uppercase text-sky-500">今天值得跟进</span>
      <h3 className="text-[16px] tck-coarse:text-[18px] font-bold leading-[1.45] text-black/82 dark:text-white/92">{${lit(clip(topic.title, 40))}}</h3>
      {POINTS.length > 0 && <div className="mt-3 flex flex-col gap-2">{POINTS.map(([k, v], i) => (
        <div key={i} className="flex items-baseline gap-2.5 rounded-xl bg-black/[0.022] px-3.5 py-2.5 dark:bg-white/[0.04]">
          {k && <span className="shrink-0 font-bold tabular-nums text-sky-500">{k}</span>}<span className="text-black/60 dark:text-white/70">{v}</span>
        </div>))}</div>}
      <footer className="mt-3.5 flex flex-wrap gap-2.5">{actions.map((a) => (
        <Action key={a.id} id={a.id} action={a.action} payload={a.payload} className="inline-flex items-center justify-center rounded-xl bg-sky-500 px-4 py-2 text-[14px] tck-coarse:text-[16px] font-semibold text-white">{a.label}</Action>))}</footer>
    </div>
  );
}`;
}

/**
 * 写一张卡。
 * @param {{ topic, facts, id, nowText?, llm?, dispatchFor?:(phase)=>any, signal?, build?, nodePaths? }} input（每次模型调用一个新派发，调用后 finish）
 * @returns {{ ok:true, hash, zip, manifest, basis:'model'|'template', attempts, errors? } | { ok:false, stage, errors }}
 */
export async function writeTckCard({ topic, facts = [], id, nowText, llm, dispatchFor = null, signal, deadlineAt = null, build = buildTckb, nodePaths } = {}) {
  const used = facts.filter((f) => (topic.factIds || []).includes(f.id));
  const material = used.length ? used : facts.slice(0, 6);
  const errors = [];
  let access = llm;
  let messages = buildWritePrompt({ topic, facts: material, nowText });
  // 软截止：过点不再发起新的模型调用（在途调用照常收尾，计费派发正常结算），直接落规则模板卡
  for (let attempt = 1; access && attempt <= 2 && !(deadlineAt && Date.now() >= deadlineAt); attempt++) {
    let res; let dispatch = null;
    try { dispatch = dispatchFor ? dispatchFor('card:' + attempt) : null; res = await access.complete({ messages, temperature: 0.7, maxTokens: 3000, dispatch, signal }); }
    catch (e) { errors.push('model:' + e.message); break; }
    finally { try { dispatch?.finish(); } catch {} }
    if (!res || res.ok === false || res.mocked) { errors.push('model:' + (res?.code || (res?.mocked ? 'mocked' : 'error'))); break; }
    const code = extractCode(res.content);
    const invented = factCheck(code, { facts: material, nowText, topic });
    const r = invented.length ? { ok: false, stage: 'factcheck', errors: [`这些数字在素材里找不到，不许编造：${invented.join('、')}`] }
      : await build(code, { id, ...(nodePaths ? { nodePaths } : {}) });
    if (r.ok) return { ...r, basis: 'model', attempts: attempt, source: code };
    errors.push(`${r.stage}:${r.errors.join('；')}`);
    messages = [...messages, { role: 'assistant', content: res.content }, { role: 'user', content: `上面的代码没有通过检查：${r.errors.join('；')}。请修正后输出完整 TSX（只输出代码块）。` }];
  }
  const src = templateSource({ topic, facts: material });
  const t = await build(src, { id, ...(nodePaths ? { nodePaths } : {}) });
  if (t.ok) return { ...t, basis: 'template', attempts: 0, errors, source: src };
  return { ok: false, stage: t.stage, errors: [...errors, ...t.errors] };
}

/**
 * 编排：判断层选题 → 每题并行写卡。供接口层（/api/tomorrow/tck/generate）调用。
 * @param {{ facts, feedItems, nowText?, llm?, topicLlm?, dispatchFor?:(phase:string)=>any, idFor?:(topic,i)=>string, nodePaths? }} input
 * dispatchFor(phase) 每次模型调用都会被调一次（phase 如 topics / card0:1 / card0:2），须返回新的 createProviderDispatch（requestId 唯一）。
 * @returns {{ ok:true, topicBasis, topics, cards:[{topic, ok, hash?, manifest?, zip?, basis?, errors?}], ms }}
 */
/** 冷启动"认识一下"卡：固定文案、不调模型、不含任何用户素材。 */
export async function starterCard({ id = 'card.tck.starter', build = buildTckb, nodePaths } = {}) {
  const topic = { title: '先认识一下', why: '我还在了解什么对你重要——跟我说说你最近在忙什么、有什么一直惦记着的事' };
  return build(templateSource({ topic, facts: [] }), { id, ...(nodePaths ? { nodePaths } : {}) });
}

export async function generateTckCards({ facts = [], feedItems = [], taboos = [], avoid = [], pins = [], recent = [], slot = null, nowText, llm, topicLlm, selectTopics, dispatchFor = null, idFor = (t, i) => 'card.' + i, nodePaths, signal, deadlineAt = null } = {}) {
  const t0 = Date.now();
  if (typeof selectTopics !== 'function') throw new Error('selectTopics 必须由调用方注入（经读取模型 readModels/tckGeneration）');
  const sel = await selectTopics({ facts, feedItems, taboos, avoid, pins, recent, slot, nowText, llm: topicLlm || llm, dispatchFor, signal, deadlineAt });
  const allowed = Array.isArray(sel.gatedFacts) ? sel.gatedFacts : facts; // 只用过闸素材写卡
  const cards = await Promise.all(sel.topics.map(async (topic, i) => {
    const r = await writeTckCard({ topic, facts: allowed, id: idFor(topic, i), nowText, llm, dispatchFor: dispatchFor ? (ph) => dispatchFor('card' + i + ':' + ph.split(':')[1]) : null, signal, deadlineAt, nodePaths });
    return r.ok ? { topic, ok: true, hash: r.hash, manifest: r.manifest, zip: r.zip, basis: r.basis, errors: r.errors }
      : { topic, ok: false, errors: r.errors };
  }));
  return { ok: true, topicBasis: sel.basis, model: sel.model, topics: sel.topics, cards, ms: Date.now() - t0 };
}
