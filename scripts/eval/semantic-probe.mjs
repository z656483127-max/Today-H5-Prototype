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
import { SEMANTIC_PROMPT, parseSemanticJudgement, semanticDims, semanticInputOf } from '../../server/tomorrow/judge/semanticJudgement.js';
import { responsePlanFor } from '../../server/tomorrow/chat/reply.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { cases } = JSON.parse(fs.readFileSync(path.join(root, 'docs/plan/semantic-eval/cases.json'), 'utf8'));
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const MODEL = opt('--model', 'deepseek-flash');
const BASE = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
const KEY = process.env.DEEPSEEK_API_KEY || 'proxy-injected';
const TIMEOUT_MS = Number(opt('--timeout', '8000'));

// 提示词唯一来源：运行时语义判断模块（线上影子与评测同一版）。
export { SEMANTIC_PROMPT };

export function semanticInput(c) {
  const att = c.attachment || null;
  return semanticInputOf({ text: c.text, history: c.history || [],
    attachment: att ? { new_this_turn: att.current || 0, earlier_in_conversation: att.earlier || 0 } : null });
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
  const parsed = j && j.out ? parseSemanticJudgement(j.out) : null;
  if (!parsed) return { ...rule, fallback: true }; // 失败回退：当前规则（安全默认）
  // 合并口径与线上影子同一函数（judge/semanticJudgement.semanticDims）；规则 plan 只提供程序事实（修订/接受提议/明说别记）
  const history = [...(c.history || []), { role: 'user', content: c.text }];
  const intent = routeIntent(String(c.text).replace(/〔附件：[^〔〕\n]{1,160}〕/g, ' ').trim());
  const plan = responsePlanFor({ history, intent, lastUser: history[history.length - 1], lastUserText: c.text, attachmentContext: attachmentContextOf(c) });
  const d = semanticDims(parsed, { text: c.text, rulePlan: plan, nowMs: Date.now() });
  const scheduleFast = ['event', 'routine', 'task'].includes(intent.intent) || intent.reasonCode === 'ak7-ask-date';
  return {
    action: d.action, artifact: d.artifact,
    ask: parsed.is_schedule_request ? scheduleAsk(c, rule) : d.ask,
    unknown: d.unknown, memory: d.memory,
    repeat: rule.repeat, material_guide: !!materialAnalysisGuide(attachmentContextOf(c)),
    det_intent: parsed.is_schedule_request ? scheduleIntent(c, rule) : (scheduleFast ? 'chat' : rule.det_intent),
    raw: j.out,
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
