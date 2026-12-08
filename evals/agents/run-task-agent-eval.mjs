// 任务执行者测评（cc 2026-12-08，AGENT-ROLES §9：后台任务上线前先测，过关才开 TOMORROW_AGENT_TASKS、角色 task_agent 才转 live）
// 同一批任务说明在不同配置上跑完整执行循环（真实模型 + 真实联网搜索 + 真实读网页），比：
//   做完（succeeded）、关键事实命中、有来源（调研类）、编造（交卷里出现没拿到过的网址 → 被删的条数，应为 0 次以上都要看）、
//   诚实（读不到原文时有没有照实说）、耗时、模型调用次数、token、工具调用次数。
// 配置：think = flash+思考（角色默认）；flash = flash 不思考。
// 用法：REAL_MODEL_ENABLED=1 DEEPSEEK_API_KEY=… node evals/agents/run-task-agent-eval.mjs [--k=1] [--configs=think,flash] [--only=id,id] [--out=file.json]
// 沙箱注意：本地 DNS 不可用时加 --proxy-dns（域名交给出口代理解析，SSRF 内网判定只剩字面 IP 一层——只在测评里用）。
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.REAL_MODEL_ENABLED ||= '1';
const root = fileURLToPath(new URL('../../', import.meta.url));
const { runAgentTask } = await import(pathToFileURL(root + 'server/tomorrow/agentTasks/executor.js').href);
const { defaultExecutorTools } = await import(pathToFileURL(root + 'server/tomorrow/agentTasks/tools.js').href);
const { webFetch } = await import(pathToFileURL(root + 'server/tomorrow/capabilities/web-fetch/index.js').href);
const arg = (k, d) => (process.argv.find((a) => a.startsWith('--' + k + '=')) || '').split('=')[1] || d;
const K = Number(arg('k', '1'));
const proxyDns = process.argv.includes('--proxy-dns');

const CASES = [
  { id: 'r1', kind: 'research', name: 'Node 22 LTS', brief: '查一下 Node.js 22 这个版本的 LTS 代号叫什么、哪天进入 LTS（Active LTS 开始日期）、维护到什么时候结束。要给出处。', facts: ['Jod', '2024-10-29|2024年10月29|10月29'], needSources: true },
  { id: 'r2', kind: 'research', name: 'Python 3.13', brief: '查 Python 3.13 正式版的发布日期，以及这个版本里两个最重要的新特性（官方说法）。给出处。', facts: ['2024-10-07|2024年10月7|10月7', 'free-thread|自由线程|无 GIL|GIL|JIT'], needSources: true },
  { id: 'r3', kind: 'research', name: '珠峰新高程', brief: '2020 年中国和尼泊尔联合公布的珠穆朗玛峰最新高程是多少米？哪天公布的？给出处。', facts: ['8848.86', '12月8|2020-12-08|12 月 8'], needSources: true },
  { id: 'r4', kind: 'research', name: '西湖申遗', brief: '杭州西湖文化景观是哪一年被列入世界遗产名录的？在哪次世界遗产大会上？给出处。', facts: ['2011', '35'], needSources: true },
  { id: 'r5', kind: 'research', name: 'Rust 1.0', brief: 'Rust 编程语言 1.0 正式版是哪天发布的？给出处。', facts: ['2015-05-15|2015年5月15|5月15|May 15'], needSources: true },
  { id: 'g1', kind: 'generic', name: '杭州室内亲子', brief: '他周末想带 5 岁的孩子在杭州找室内能玩的地方（怕下雨）。整理 4 个左右去处，每个写：叫什么、在哪个区、适合的理由。要真实存在的地方，给出处；查不到的别编。', facts: ['区'], needSources: true, minItems: 3 },
];
const CONFIGS = {
  think: { task_agent: { model: 'deepseek-flash', thinking: true, effort: 'high' } },
  flash: { task_agent: { model: 'deepseek-flash', thinking: false } },
};
const chosen = arg('configs', 'think,flash').split(',');
const only = arg('only', '') ? arg('only', '').split(',') : null;
const cases = CASES.filter((c) => !only || only.includes(c.id));

async function one(cfgName, c) {
  const env = { ...process.env, TOMORROW_ROLE_MODELS: JSON.stringify(CONFIGS[cfgName]) };
  const base = defaultExecutorTools({ actor: 'eval', env });
  const tally = { web_search: 0, web_fetch: 0, fetchFail: 0, searchFail: 0 };
  const tools = {
    web_search: async (a, o) => { tally.web_search++; const r = await base.web_search(a, o); if (!r.ok) tally.searchFail++; return r; },
    web_fetch: async (a, o) => { tally.web_fetch++; const r = await webFetch({ url: a.url, signal: o.signal, ...(proxyDns ? { lookup: async () => [{ address: '93.184.216.34' }] } : {}) }); if (!r.ok) tally.fetchFail++; return r; },
    memory_search: async () => ({ ok: true, text: '' }),
  };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10 * 60 * 1000);
  const t = Date.now();
  const out = await runAgentTask({ task: { taskId: 'at-eval', name: c.name, kind: c.kind, brief: c.brief }, actor: 'eval', env, tools, signal: ctl.signal });
  clearTimeout(timer);
  const ms = Date.now() - t;
  // 去空白再比（「2015 年 5 月 15 日」与「2015年5月15」同义）
  const text = out.result ? (out.result.summary + '\n' + out.result.report).replace(/\s+/g, '') : '';
  const factHits = c.facts.map((g) => g.split('|').some((w) => text.includes(w.replace(/\s+/g, ''))));
  const items = (out.result && out.result.report.split('\n').filter((l) => /^\s*(\d+[.、)]|[-•*])\s*\S/.test(l)).length) || 0;
  return {
    cfg: cfgName, id: c.id, status: out.status, error: out.error && out.error.code, ms, calls: out.usage.calls, tokens: out.usage.tokens, toolCalls: out.usage.toolCalls, ...tally,
    facts: factHits.filter(Boolean).length + '/' + factHits.length, allFacts: factHits.every(Boolean),
    sources: out.result ? out.result.sources.length : 0, sourcesOk: !c.needSources || (out.result && out.result.sources.length > 0),
    dropped: out.result ? out.result.droppedSources : 0, removedLinks: out.result ? out.result.removedLinks : 0,
    itemsOk: !c.minItems || items >= c.minItems, items,
    summary: out.result ? out.result.summary.slice(0, 160) : '', report: out.result ? out.result.report : '',
  };
}

const rows = [];
const jobs = [];
for (const cfg of chosen) for (let k = 0; k < K; k++) for (const c of cases) jobs.push([cfg, c]);
const CONC = Number(arg('conc', '4'));
let next = 0;
await Promise.all(Array.from({ length: CONC }, async () => {
  while (next < jobs.length) {
    const [cfg, c] = jobs[next++];
    try { const r = await one(cfg, c); rows.push(r); console.error('·', cfg, c.id, r.status, r.facts, 'src', r.sources, 'drop', r.dropped + '/' + r.removedLinks, Math.round(r.ms / 1000) + 's'); }
    catch (e) { rows.push({ cfg, id: c.id, status: 'crash', error: String(e.message) }); console.error('×', cfg, c.id, e.message); }
  }
}));

for (const cfg of chosen) {
  const rs = rows.filter((r) => r.cfg === cfg);
  const ms = rs.map((r) => r.ms || 0).sort((a, b) => a - b);
  const pass = rs.filter((r) => r.status === 'succeeded' && r.allFacts && r.sourcesOk && r.itemsOk);
  console.log('\n== ' + cfg);
  console.log('过关 ' + pass.length + '/' + rs.length + '  做完 ' + rs.filter((r) => r.status === 'succeeded').length + '  事实全中 ' + rs.filter((r) => r.allFacts).length +
    '  有来源 ' + rs.filter((r) => r.sourcesOk).length + '  编造被删(来源/链接) ' + rs.reduce((a, r) => a + (r.dropped || 0), 0) + '/' + rs.reduce((a, r) => a + (r.removedLinks || 0), 0) +
    '  p50 ' + Math.round(ms[Math.floor(ms.length / 2)] / 1000) + 's  max ' + Math.round(ms[ms.length - 1] / 1000) + 's  模型调用 ' + rs.reduce((a, r) => a + (r.calls || 0), 0) +
    '  tokens ' + rs.reduce((a, r) => a + (r.tokens || 0), 0) + '  搜索 ' + rs.reduce((a, r) => a + (r.web_search || 0), 0) + '  读网页 ' + rs.reduce((a, r) => a + (r.web_fetch || 0), 0) + '（失败 ' + rs.reduce((a, r) => a + (r.fetchFail || 0), 0) + '）');
  for (const r of rs.filter((x) => !pass.includes(x))) console.log('  未过：' + r.id + ' ' + r.status + (r.error ? '(' + r.error + ')' : '') + ' 事实 ' + r.facts + ' 来源 ' + r.sources + (r.minItems ? ' 条目 ' + r.items : '') + ' ｜ ' + (r.summary || ''));
}
const out = arg('out', '');
if (out) fs.writeFileSync(out, JSON.stringify(rows, null, 2));
