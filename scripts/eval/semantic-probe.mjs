// After 原型探针：一次结构化语义判断（原则 + 上下文 + 置信度），对同一评测集打分，并与 Before 规则对比。
// 任务卡 20261217-02 · 只读评测工具：不进 P5、不接入运行时、不改任何行为。需要真实模型（DEEPSEEK_API_KEY 或代理注入）。
// 用法：NODE_USE_ENV_PROXY=1 node scripts/eval/semantic-probe.mjs [--md out.md] [--json out.json] [--model deepseek-flash]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scoreCases, markdownReport } from './semantic-score.mjs';
import { rulePrediction, attachmentContextOf } from './semantic-baseline.mjs';
import { materialAnalysisGuide } from '../../server/tomorrow/chat/materialAnalysis.js';
import { routeIntent } from '../../server/tomorrow/intentRouter.js';
import { parseWorkTime } from '../../server/tomorrow/workTime.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { cases } = JSON.parse(fs.readFileSync(path.join(root, 'docs/plan/semantic-eval/cases.json'), 'utf8'));
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const MODEL = opt('--model', 'deepseek-flash');
const BASE = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
const KEY = process.env.DEEPSEEK_API_KEY || 'proxy-injected';
const TIMEOUT_MS = Number(opt('--timeout', '8000'));

// 原则，不是词表：每条讲「看什么」，不列触发词。
export const SEMANTIC_PROMPT = [
  '你是对话的语义判断器，只判断、不回复用户。根据「当前这句话」和必要的上文，按下面的原则判断，输出 JSON。',
  '原则：',
  '1. act：用户是不是要你（助手）现在替他做/推进一件事。他在说自己的打算、愿望、近况、感受、习惯，或问你意见/信息，都是 "none"；要你产出一份可保存或可发送的成品（文档、表格、PPT、页面、清单、攻略、计划、信件等），或接受你上一句提出的「做一份」，是 "deliver"；要你办事/推进/张罗但不是一份成品，是 "do"。问一件事做好了没、进展如何，是 "none"。',
  '2. is_completion_statement：他在告诉你某件事已经做完了（不是让你做）。',
  '3. is_question：他在向你提问或征求意见。',
  '4. is_schedule_request：他要你设提醒/闹钟/定时事项，或告诉你一件未来具体时间要发生、值得记进日程的事（约会、会议、就诊）。陈述日常作息/习惯、模糊的打算，不算。',
  '5. unknown_term：只有当整句的关键是一个你凭常识和上文都确实无法理解、猜错就会答偏的词时，填这个词；常用词、品牌、网络用语、状态描述、上文解释过的词都填 null。',
  '6. memory_value：（他要你做的事本身、对你上一句提问的简短回答，都不是关于他的长期信息。）这句话里有没有关于他本人、以后还用得上的信息。稳定的身份/偏好/习惯/健康安全信息 → "profile"；可能有用但不确定的（愿望、打算、近况、对你说话方式的长期要求）→ "candidate"；对本轮怎么做的交代、寒暄、应答、提问、一次性请求 → "skip"。',
  '7. needs_clarification：只有 act 不是 none、且缺了不问就一定会做错的关键信息时为 true，此时 question 给出唯一一个最关键的问题；unknown_term 不为 null 时也为 true，question 问这个词是什么。其余情况 false，question 为 null。',
  '8. confidence：0 到 1，你对 act 判断的把握。evidence：支撑判断的原话片段。reason：一句话理由。',
  '只输出 JSON：{"act":"none|do|deliver","is_completion_statement":bool,"is_question":bool,"is_schedule_request":bool,"unknown_term":string|null,"memory_value":"skip|candidate|profile","needs_clarification":bool,"question":string|null,"confidence":number,"evidence":string,"reason":string}',
].join('\n');

const strip = (s) => String(s || '').replace(/〔附件：[^〔〕\n]{1,160}〕/g, '〔附件〕').slice(0, 200);
export function semanticInput(c) {
  const recent = (c.history || []).slice(-4).map((m) => ({ role: m.role === 'assistant' ? '助手' : '用户', text: strip(m.content) }));
  const att = c.attachment || null;
  return { recent, current: strip(c.text), attachment: att ? { new_this_turn: att.current || 0, earlier_in_conversation: att.earlier || 0 } : { new_this_turn: /〔附件：/.test(c.text) ? 1 : 0, earlier_in_conversation: 0 } };
}

async function judge(c) {
  const t0 = Date.now();
  const ctl = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const res = await fetch(BASE + '/chat/completions', {
      method: 'POST', signal: ctl,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + KEY },
      body: JSON.stringify({ model: MODEL, temperature: 0, max_tokens: 300, thinking: { type: 'disabled' }, response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: SEMANTIC_PROMPT }, { role: 'user', content: JSON.stringify(semanticInput(c)) }] }),
    });
    const ms = Date.now() - t0;
    if (!res.ok) return { error: 'http_' + res.status, ms };
    const body = await res.json();
    const out = JSON.parse(body.choices[0].message.content);
    return { out, ms, usage: body.usage || null };
  } catch (e) { return { error: String(e && e.name || e), ms: Date.now() - t0 }; }
}

// 是不是日程/提醒由语义层判；时间怎么解析、建哪种对象由程序（parseWorkTime，H）定——规则触发词漏了也能接住。
function scheduleIntent(c, rule) {
  if (['event', 'routine', 'task'].includes(rule.det_intent)) return rule.det_intent;
  const w = parseWorkTime(String(c.text), { nowMs: Date.now() });
  if (w && w.ok && (w.kind === 'event' || w.kind === 'routine')) return w.kind;
  return rule.det_intent;
}

function scheduleAsk(c, rule) {
  const w = parseWorkTime(String(c.text), { nowMs: Date.now() });
  if (w && w.ok) return false;
  return w && w.reason === 'no_date' ? true : rule.ask;
}

// 程序把关（硬边界）：模型只给判断；问题最多 1 个、只在行动/未知词时；确定性动作链与附件事实由程序给。
export function enforce(c, j) {
  const rule = rulePrediction(c);
  if (!j || !j.out) return { ...rule, fallback: true }; // 失败回退：当前规则（安全默认）
  const o = j.out;
  const act = ['none', 'do', 'deliver'].includes(o.act) ? o.act : 'none';
  const unknown = typeof o.unknown_term === 'string' && o.unknown_term.trim() ? o.unknown_term.trim() : null;
  const lowConf = typeof o.confidence === 'number' && o.confidence < 0.5;
  const intent = routeIntent(String(c.text).replace(/〔附件：[^〔〕\n]{1,160}〕/g, ' ').trim());
  const ask = !!o.needs_clarification && (act !== 'none' || !!unknown);
  const scheduleFast = ['event', 'routine', 'task'].includes(intent.intent) || intent.reasonCode === 'ak7-ask-date';
  return {
    action: act !== 'none' && !(lowConf && act === 'do'),
    artifact: act === 'deliver' && !lowConf,
    ask: o.is_schedule_request ? scheduleAsk(c, rule) : ask,
    unknown: !!unknown,
    memory: ['skip', 'candidate', 'profile'].includes(o.memory_value) ? (o.memory_value === 'profile' && lowConf ? 'candidate' : o.memory_value) : 'skip',
    repeat: rule.repeat, material_guide: !!materialAnalysisGuide(attachmentContextOf(c)),
    det_intent: o.is_schedule_request ? scheduleIntent(c, rule) : (scheduleFast ? 'chat' : rule.det_intent),
    raw: o,
  };
}

async function main() {
  const results = {};
  const queue = cases.slice();
  const workers = Array.from({ length: Number(opt('--concurrency', '6')) }, async () => {
    while (queue.length) { const c = queue.shift(); results[c.id] = await judge(c); }
  });
  await Promise.all(workers);
  const preds = Object.fromEntries(cases.map((c) => [c.id, enforce(c, results[c.id])]));
  const scored = scoreCases(cases, preds);
  const ms = Object.values(results).map((r) => r.ms).sort((a, b) => a - b);
  const q = (p) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))];
  const toks = Object.values(results).filter((r) => r.usage);
  const avg = (k) => toks.length ? Math.round(toks.reduce((s, r) => s + (r.usage[k] || 0), 0) / toks.length) : null;
  const errors = Object.values(results).filter((r) => r.error).length;
  const extra = ['延迟/成本（单次结构化判断，' + MODEL + '，非思考，' + cases.length + ' 条）：',
    '- p50 ' + q(0.5) + ' ms，p90 ' + q(0.9) + ' ms，max ' + ms[ms.length - 1] + ' ms；失败/超时 ' + errors + ' 条（回退规则）',
    '- 平均 tokens：输入 ' + avg('prompt_tokens') + '，输出 ' + avg('completion_tokens')].join('\n');
  const md = markdownReport('After 原型（一次结构化语义判断 + 程序硬边界）', scored, extra);
  if (args.includes('--md')) fs.writeFileSync(opt('--md'), md + '\n');
  if (args.includes('--json')) fs.writeFileSync(opt('--json'), JSON.stringify({ scored, results }, null, 1));
  console.log(md);
}
if (import.meta.url === 'file://' + process.argv[1]) await main();
