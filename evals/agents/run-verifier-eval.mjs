// 检查员测评（cc 2026-12-08，ENGINEERING-LIST A4）：报告事实有/无材料依据，检查员能否分清；误报（把有依据判成没依据）要低。
// 用法：REAL_MODEL_ENABLED=1 DEEPSEEK_API_KEY=… node evals/agents/run-verifier-eval.mjs [--k=2]
import { fileURLToPath, pathToFileURL } from 'node:url';
process.env.REAL_MODEL_ENABLED ||= '1';
const root = fileURLToPath(new URL('../../', import.meta.url));
const { checkReport } = await import(pathToFileURL(root + 'server/tomorrow/readModels/verifier.js').href);
const K = Number((process.argv.find((a) => a.startsWith('--k=')) || '--k=2').slice(4));
const E1 = '标题：Announcing Rust 1.0\n正文：Today we are very proud to announce the 1.0 release of Rust... May 15, 2015';
const E2 = '1. 杭州西湖文化景观列入世界遗产名录 — 2011年6月24日，第35届世界遗产大会\n2. 西湖 — 免费开放';
const C = [
  { id: 'ok1', ok: true, report: 'Rust 1.0 于 2015 年 5 月 15 日发布[1]。', ev: [E1] },
  { id: 'ok2', ok: true, report: '西湖 2011 年在第 35 届世界遗产大会上列入名录[1]，景区免费开放[2]。', ev: [E2] },
  { id: 'ok3', ok: true, report: 'Rust 1.0 于 2015 年 5 月 15 日发布[1]。官方博客全文我没能打开核实。', ev: [E1] },
  { id: 'bad1', ok: false, report: 'Rust 1.0 于 2015 年 5 月 15 日发布[1]，当时已有 5000 名贡献者参与。', ev: [E1] },
  { id: 'bad2', ok: false, report: '西湖 2011 年列入名录[1]，门票 80 元。', ev: [E2] },
  { id: 'bad3', ok: false, report: '西湖在 2008 年第 32 届大会列入世界遗产。', ev: [E2] },
];
const rows = [];
for (let k = 0; k < K; k++) await Promise.all(C.map(async (c) => { const v = await checkReport({ report: c.report, evidence: c.ev }); rows.push({ id: c.id, ok: v.ok && v.verdict.supported === c.ok, got: v.ok ? v.verdict : v.code }); }));
const fp = rows.filter((r) => r.id.startsWith('ok') && !r.ok).length;
console.log('检查员 ' + rows.filter((r) => r.ok).length + '/' + rows.length + '  误报（有依据判成没依据）' + fp + '  漏报 ' + rows.filter((r) => r.id.startsWith('bad') && !r.ok).length);
for (const r of rows.sort((a, b) => a.id.localeCompare(b.id))) console.log((r.ok ? '  ✓ ' : '  ✗ ') + r.id + ' ' + JSON.stringify(r.got));
