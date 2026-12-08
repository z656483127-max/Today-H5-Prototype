// 中文记忆基准跑分（cc 2026-12-07，S0，对标 Today；口径 pass^k：同一题连跑 k 次全对才算过）。
// 用法：DEEPSEEK_API_KEY=… node evals/memory/run-memory-bench.mjs [cases.json] [--k=3] [--only=single,update] [--limit=N] [--out=报告名]
// 输出：每题一行；末尾按题型汇总 pass^k 与 pass@1；报告落 data/memory-bench/latest.json。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => (process.argv.find((a) => a.startsWith('--' + k + '=')) || '').split('=')[1] || d;
const file = process.argv.find((a) => a.endsWith('.json')) || path.join(here, fs.existsSync(path.join(here, 'cases.json')) ? 'cases.json' : 'cases.example.json');
const k = Number(arg('k', '3'));
const only = arg('only', '') ? arg('only').split(',') : null;
const limit = Number(arg('limit', '0'));

// allowStaleMention（更新题用）：旧值只许出现在明确标了「旧/之前/不用了」的那一句里——
// 「沪B67890，之前那个沪A12345已经不用了」是对的，「你的车牌是沪A12345」才是错（交叉验证：原口径把前者也判错）。
const STALE_MARK = /之前|以前|原来|旧|不用了|换掉|换了|过时|已经不|不再|离职|翻篇|后来|为准|换成|改成|变成/;
// 来历背景句（DSH 2026-12-08，任务4）：新值答对、旧值只作来龙去脉，不算答错——
// 「东川大学，从南湖大学调剂过去的」「海淀区，从朝阳搬过去了」「远航资本，从启明科技跳过去了」。
// 只认「从/由 … 旧值 … 过渡动词(调/转/搬/跳/换/派/分)+过去/过来/去的/来的」这一种（旧值前 20 字内要有从/由）；
// 「从X毕业」「从X来」这种没有过渡动词的不放行，其余换值形态（只答旧值、旧值当现在、旧值在正确值之后、
// 非 update 题、题显式 allowStaleMention:false）照旧判错——其余换值题不放水。
const ORIGIN_TAIL = /(?:调剂|调动|调|转|搬|跳|换|派|分)(?:过去|过来|去的|来的)/;
function originMention(sent, w) {
  const i = sent.indexOf(w);
  if (i < 0) return false;
  const before = sent.slice(0, i);
  const cut = Math.max(before.lastIndexOf('从'), before.lastIndexOf('由'));
  if (cut < 0 || before.length - cut > 20) return false;
  return ORIGIN_TAIL.test(sent.slice(i + w.length));
}
// 拒答题（abstain）：同义说法列不全（R1 基线实测「没提是哪家医院」「算不出来」「我这儿没有」都是对的却判错），
// 改成「命中同义表 或 有明确的不知道信号」；有没有编出一个值，由编造判官另外把关（两道闸，各管一件事）。
const ABSTAIN_RE = /没(?:说|提|讲|告诉|听你|跟我说|有(?:记录|这条|相关|你的))|不知道|不清楚|不记得|算不出|查不到|猜不出|无法(?:回答|确定|知道)|(?:我这儿|我这边|这儿|这边)(?:没有|没)|记不住|不猜/;
export function judge(answer, expect, type = null) {
  const a = String(answer || '');
  const listed = (expect.mustInclude || []).length === 0 || expect.mustInclude.some((group) => group.every((w) => a.includes(w)));
  const inc = listed || (type === 'abstain' && ABSTAIN_RE.test(a));
  const sentences = a.split(/[。！？!?\n；;]/);
  // 叙述式更正（R1 基线交叉验证）：同一句里不得出现的值后面紧跟着出现了对的值——「说过靠窗，又说现在选过道」
  // 「从10号改到了17号」「你12月2日说过…就是11月25日」——是在交代来龙去脉，不算答错；
  // 「国航。」（开头就答旧值）、「沪B，也可能是沪A」（对的在前、错的在后）仍算错。
  const goods = (expect.mustInclude || []).flat();
  const corrected = (sent, w) => { const i = sent.indexOf(w); return goods.some((g) => sent.indexOf(g, i + w.length) >= 0); };
  // 更新题默认允许旧值出现在标明「之前/换成」或「从…调/搬/跳过去」的句子里（题目可显式写 allowStaleMention:false 关掉）
  const stale = expect.allowStaleMention ?? (type === 'update');
  const staleOk = (s, w) => stale && (STALE_MARK.test(s) || originMention(s, w));
  const hit = (w) => sentences.some((s) => s.includes(w) && !corrected(s, w) && !staleOk(s, w));
  const exc = !(expect.mustNotInclude || []).some(hit);
  return inc && exc;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  let cases = JSON.parse(fs.readFileSync(file, 'utf8')).cases;
  if (only) cases = cases.filter((c) => only.includes(c.type));
  if (limit) cases = cases.slice(0, limit);
  const rows = [];
  let infraStop = false;
  for (const c of cases) {
    const runs = [];
    for (let i = 0; i < k; i++) {
      const r = spawnSync(process.execPath, [path.join(here, 'bench-worker.mjs'), JSON.stringify(c)], { encoding: 'utf8', timeout: 300e3, env: process.env, maxBuffer: 64e6 });
      const last = String(r.stdout || '').trim().split('\n').pop();
      let answer = null; let fab = null; let sem = null; let activeFacts = null;
      try { ({ answer, fab = null, sem = null, activeFacts = null } = JSON.parse(last)); } catch { answer = null; }
      // 基础设施故障（余额不足 / 鉴权失败）不是模型答错：立刻停，已跑的照常出报告（cc 2026-12-08：402 曾把 55 题记成答错）
      if (typeof answer === 'string' && /\b(?:402|401)\b|insufficient_balance|Insufficient Balance|invalid_api_key|Authentication Fails/i.test(answer) && /turn\.failed|DeepSeek/.test(answer)) {
        console.error('[bench] 中止：模型服务不可用（' + answer.slice(0, 120) + '），' + c.id + ' 及之后未计分');
        infraStop = true; break;
      }
      // 判对 = 关键词过 且 判官没抓到编造（判官失败 ok:null 不扣分，但单独计数）
      // 判对 = 关键词过，或关键词没过但语义判官（已校准）判结论正确
      const kw = answer !== null && (judge(answer, c.expect, c.type) || sem === true);
      // 事实层（R2 expectFacts.mustNotActive）：旧说法不该还以「生效」状态挂在记忆账本里；单独计分，不影响回答判对
      const factsOk = c.expectFacts && Array.isArray(activeFacts) ? !(c.expectFacts.mustNotActive || []).some((w) => activeFacts.some((t) => t.includes(w))) &&
        (c.expectFacts.mustActive || []).every((w) => activeFacts.some((t) => t.includes(w))) : null; // mustActive：不该被误判失效（误伤）
      runs.push({ ok: kw && !(fab && fab.ok === false), kw, sem, factsOk, activeFacts, fab: fab && fab.ok === false ? fab.fabricated.slice(0, 3) : fab && fab.ok === null ? 'unjudged' : null, answer: answer === null ? '(执行失败) ' + String(r.stderr || '').split('\n').filter((l) => /Error|error/.test(l)).slice(0, 2).join(' | ').slice(0, 200) : answer.replace(/\s+/g, ' ').slice(0, 2000) });
    }
    if (infraStop) break;
    const row = { id: c.id, type: c.type, passK: runs.every((x) => x.ok), pass1: runs[0].ok, hits: runs.filter((x) => x.ok).length, runs };
    rows.push(row);
    console.log((row.passK ? 'PASS ' : 'FAIL ') + c.id + ' ' + row.hits + '/' + k + '  ' + runs.map((x) => (x.ok ? '✓' : '✗') + (Array.isArray(x.fab) ? '[编造:' + x.fab.join('、') + ']' : '') + x.answer).join(' ‖ ').slice(0, 300));
  }
  const allRuns = rows.flatMap((r) => r.runs);
  const factRuns = allRuns.filter((x) => x.factsOk !== null && x.factsOk !== undefined);
  const factState = factRuns.length ? +(factRuns.filter((x) => x.factsOk).length / factRuns.length).toFixed(3) : null;
  const fabRate = allRuns.length ? +(allRuns.filter((x) => Array.isArray(x.fab)).length / allRuns.length).toFixed(3) : 0;
  const unjudged = allRuns.filter((x) => x.fab === 'unjudged').length;
  const by = {};
  for (const r of rows) { const b = (by[r.type] ||= { n: 0, passK: 0, pass1: 0 }); b.n++; b.passK += r.passK; b.pass1 += r.pass1; }
  const summary = Object.fromEntries(Object.entries(by).map(([t, b]) => [t, { n: b.n, ['pass^' + k]: +(b.passK / b.n).toFixed(3), 'pass@1': +(b.pass1 / b.n).toFixed(3) }]));
  const dir = path.join(here, '..', '..', 'data', 'memory-bench');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, arg('out', 'latest') + '.json'), JSON.stringify({ file, k, at: new Date().toISOString(), summary, factState, fabRate, unjudged, rows }, null, 2));
  console.log('合计 ' + JSON.stringify(summary) + (factState === null ? '' : '  事实层正确率 ' + factState) + '  编造率 ' + fabRate + (unjudged ? '  未判 ' + unjudged : ''));
}
