import { deepseekSearch, tavilySearch, chooseTier, searchPaidCapability } from '../server/tomorrow/capabilities/search-paid/index.js';
import fs from 'node:fs';

// 读 .env.local 到 env
const env = {};
for (const line of fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
  if (m) env[m[1]] = m[2];
}

const P = [], F = [];
const ok = (n, c, d = '') => { (c ? P : F).push(n); console.log((c ? 'PASS  ' : 'FAIL  ') + n + (c ? '' : ' | ' + String(d).slice(0, 180))); };

// 1) 分级路由
console.log('=== 1. 分级路由 chooseTier ===');
ok('短查询→basic', chooseTier('今天天气') === 'basic', chooseTier('今天天气'));
ok('复杂查询→advanced', chooseTier('帮我对比分析一下这几个AI agent框架的优缺点和趋势') === 'advanced', '');

// 2) basic 档：DeepSeek 官方搜索（真实联网）
console.log('\n=== 2. DeepSeek 官方搜索（basic，真实联网）===');
const ds = await deepseekSearch({ query: '北京时间 今天 新闻', count: 5, env });
ok('DeepSeek 搜索 ok', ds.ok === true, JSON.stringify(ds).slice(0, 200));
if (ds.ok) {
  ok('返回真实来源（带 url）', Array.isArray(ds.sources) && ds.sources.length > 0 && !!ds.sources[0].url, JSON.stringify(ds.sources?.[0] || {}).slice(0, 150));
  ok('来源含标题', !!ds.sources[0].title, '');
  console.log('  第一条:', (ds.sources[0].title || '').slice(0, 50), '|', (ds.sources[0].url || '').slice(0, 60));
}

// 3) advanced 档：Tavily（key 额度耗尽 → 必须显式失败，不编造）
console.log('\n=== 3. Tavily（advanced，key 额度耗尽 → 显式失败）===');
const tv = await tavilySearch({ query: 'AI agent 框架对比', env });
ok('Tavily 失败显式（不编造）', tv.ok === false && !!tv.message, JSON.stringify(tv).slice(0, 200));
console.log('  Tavily 返回:', String(tv.message || tv.code || '').slice(0, 120));

// 4) 能力元信息
console.log('\n=== 4. 能力契约 ===');
const meta = searchPaidCapability.meta;
ok('search-paid 契约存在', !!meta && meta.id === 'search-paid', JSON.stringify(meta || {}).slice(0, 100));
const probe = await searchPaidCapability.probe();
ok('probe 报告 key 状态', probe && typeof probe.detail === 'string', JSON.stringify(probe || {}).slice(0, 150));
console.log('  probe:', probe.detail);

console.log('\n===== PASS=' + P.length + ' FAIL=' + F.length + ' =====');
F.forEach(n => console.log('  FAIL:', n));
process.exit(F.length ? 1 : 0);
