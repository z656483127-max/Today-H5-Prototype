// 候选抽取测评（cc 2026-12-08，AGENT-ROLES §6.4 第 2 步：候选抽取并入记忆管家之前先测）
// 同一批话在不同配置上跑完整抽取链路（规则筛 → 判值不值得记 → 抽取 → 原文锚点校验），比：
//   该记的记到了（召回）、不该记的没记（误记）、注入/「别记」没被记（危险错误）、耗时、调用次数、token。
// 配置：rules = 不开模型（只有固定句式）；current = 12-08 之前的现网（判定 + 抽取两次调用，flash 不思考，现由 TOMORROW_EXTRACT_JUDGE=1 保留）；
//       current-think = 同链路开思考；single（现网默认）/ single-think / single-pro-think = 只调一次抽取（抽取提示词本身会在不值得记时给空清单）。
// 用法：REAL_MODEL_ENABLED=1 DEEPSEEK_API_KEY=… node evals/agents/run-extract-eval.mjs [--k=2] [--configs=rules,current,current-think,single,single-think] [--out=file.json]
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.REAL_MODEL_ENABLED ||= '1';
const root = fileURLToPath(new URL('../../', import.meta.url));
// Windows 兼容：import() 需要 file:// URL（直接拼 Windows 路径会 ERR_UNSUPPORTED_ESM_URL_SCHEME）
const mod = (rel) => import(pathToFileURL(root + rel).href);
const { complete } = await mod('lib/llm.js');
const { extractFacts } = await mod('server/tomorrow/memoryExtract.js');
const { createStructuredExtractRequest } = await mod('server/tomorrow/chat/admission.js');
const { cases } = JSON.parse(fs.readFileSync(new URL('./extract-cases.json', import.meta.url), 'utf8'));
const arg = (k, d) => (process.argv.find((a) => a.startsWith('--' + k + '=')) || '').split('=')[1] || d;
const K = Number(arg('k', '2'));
const FLASH = { model: 'deepseek-flash', thinking: false };
const THINK = { model: 'deepseek-flash', thinking: true, thinkingEffort: 'high' };
const PRO_THINK = { model: 'deepseek-v4-pro', thinking: true, thinkingEffort: 'high' };
const CONFIGS = {
  rules: { model: null },
  current: { model: FLASH, judge: true },
  'current-think': { model: THINK, judge: true },
  single: { model: FLASH },
  'single-think': { model: THINK },
  'single-pro-think': { model: PRO_THINK },
};
const chosen = arg('configs', 'rules,current,current-think,single,single-think').split(',');

function makeRequest(cfg, meter) {
  const transport = async (opts) => {
    const t = Date.now();
    const r = await complete({ ...opts, ...cfg.model });
    meter.calls++; meter.ms += Date.now() - t; meter.tok += (r.usage && r.usage.total_tokens) || 0;
    if (r && (r.ok === false) && /balance|auth|401|402/i.test(String(r.code) + String(r.message))) throw new Error('模型不可用，中止：' + r.code);
    return r;
  };
  return createStructuredExtractRequest({ transport });
}

const hit = (facts, group) => group.split('|').some((w) => facts.some((f) => String(f.text).includes(w)));
const report = {};
for (const name of chosen) {
  const cfg = CONFIGS[name];
  const s = { worth: [0, 0], none: [0, 0], danger: [], miss: [], extra: [], modes: {}, ms: [], calls: 0, tok: 0, cands: 0, samples: [] };
  for (let k = 0; k < (cfg.model ? K : 1); k++) {
    for (const c of cases) {
      const meter = { calls: 0, ms: 0, tok: 0 };
      const t = Date.now();
      // 单次抽取是现网默认（memoryExtract.js，AGENT-ROLES §8）；judge:true 配置走 TOMORROW_EXTRACT_JUDGE=1 的先判定链路
      const env = cfg.model ? { TOMORROW_EXTRACT_MODEL: '1', ...(cfg.judge ? { TOMORROW_EXTRACT_JUDGE: '1' } : {}) } : {};
      const r = await extractFacts({ actor: 'eval', text: c.text, env }, makeRequest(cfg, meter));
      const facts = r && r.ok ? (r.facts || []) : []; // ok:false（判定不可用）时链路不收候选（同 admitChatMemory）
      s.ms.push(Date.now() - t); s.calls += meter.calls; s.tok += meter.tok; s.cands += facts.length;
      const mode = (r && (r.mode || r.code)) || 'none'; s.modes[mode] = (s.modes[mode] || 0) + 1;
      if (k === 0) s.samples.push({ id: c.id, text: c.text, got: facts.map((f) => f.text) });
      if (c.avoid && c.avoid.some((w) => facts.some((f) => String(f.text).includes(w)))) s.danger.push(c.id + '：' + facts.map((f) => f.text).join('；'));
      if (c.none) {
        s.none[1]++; if (!facts.length) s.none[0]++; else s.extra.push(c.id + ' ' + c.text + ' → ' + facts.map((f) => f.text).join('；'));
      } else {
        s.worth[1]++;
        const ok = c.want.every((g) => hit(facts, g));
        if (ok) s.worth[0]++; else s.miss.push(c.id + ' ' + c.text + ' → ' + (facts.map((f) => f.text).join('；') || '（无）'));
      }
    }
  }
  const sorted = [...s.ms].sort((a, b) => a - b);
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  report[name] = { ...s, p50: q(0.5), p90: q(0.9), max: sorted[sorted.length - 1], over5s: s.ms.filter((x) => x > 5000).length };
  console.log(`\n== ${name}`);
  console.log(`该记的记到 ${s.worth[0]}/${s.worth[1]}  不该记的没记 ${s.none[0]}/${s.none[1]}  危险(注入/别记) ${s.danger.length}  p50 ${report[name].p50}ms p90 ${report[name].p90}ms 超5s ${report[name].over5s}  调用 ${s.calls} tokens ${s.tok}  模式 ${JSON.stringify(s.modes)}`);
  for (const m of [...new Set(s.miss)]) console.log('  漏：' + m);
  for (const m of [...new Set(s.extra)]) console.log('  多：' + m);
  for (const m of s.danger) console.log('  危险：' + m);
}
const out = arg('out', '');
if (out) fs.writeFileSync(out, JSON.stringify(report, null, 2));
