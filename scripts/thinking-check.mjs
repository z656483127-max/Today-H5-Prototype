// 思考模式移植验证 v2：先设 env 再 import（lib/llm 的 KEY 是模块级常量）
import fs from 'node:fs';

// 1) 先读 .env.local 设置 process.env（必须在 import lib/llm 之前）
const env = {};
for (const line of fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
  if (m) env[m[1]] = m[2];
}
process.env.DEEPSEEK_API_KEY = env.DEEPSEEK_API_KEY || '';
process.env.DEEPSEEK_BASE_URL = env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
process.env.REAL_MODEL_ENABLED = '1';

// 2) 再动态 import
const llm = await import('../lib/llm.js');
const { normalizeThinkingEffort, THINKING_EFFORTS, complete, streamText } = llm;

const P = [], F = [];
const ok = (n, c, d = '') => { (c ? P : F).push(n); console.log((c ? 'PASS  ' : 'FAIL  ') + n + (c ? '' : ' | ' + String(d).slice(0, 180))); };

// 1) 三档归一
console.log('=== 1. 三档归一（xagent NormalizeThinkingEffort 移植）===');
ok('low → low', normalizeThinkingEffort('low') === 'low');
ok('max → max', normalizeThinkingEffort('max') === 'max');
ok('high → high', normalizeThinkingEffort('high') === 'high');
ok('空 → high（默认）', normalizeThinkingEffort('') === 'high');
ok('非法值 → high', normalizeThinkingEffort('extreme') === 'high');
ok('大小写不敏感', normalizeThinkingEffort('MAX') === 'max');
ok('合法档位列表', THINKING_EFFORTS.length === 3 && ['low','high','max'].every(v => THINKING_EFFORTS.includes(v)));

// 2) 真实调用：thinking 开
console.log('\n=== 2. 真实调用（thinking 开，effort=high）===');
const r = await complete({ messages: [{ role: 'user', content: '9*7 等于多少？只回答数字' }], thinking: true, thinkingEffort: 'high', maxTokens: 300 });
ok('complete 真实调用（非 mock）', r && !r.mocked, JSON.stringify(r).slice(0, 150));
ok('thinking 开返回 reasoning', typeof r?.reasoning === 'string' && r.reasoning.length > 0, JSON.stringify({ reasoning: (r?.reasoning || '').slice(0, 50), content: r?.content }).slice(0, 180));
console.log('  content:', String(r?.content || '').slice(0, 40), '| reasoning 长度:', (r?.reasoning || '').length);

// 3) 真实调用：thinking 关
console.log('\n=== 3. 真实调用（thinking 关）===');
const r2 = await complete({ messages: [{ role: 'user', content: '9*7 等于多少？只回答数字' }], thinking: false, maxTokens: 100 });
ok('thinking 关时真实调用', r2 && !r2.mocked, JSON.stringify(r2).slice(0, 120));
ok('thinking 关时无 reasoning', !(r2?.reasoning || '').length, JSON.stringify({ reasoning: (r2?.reasoning || '').slice(0, 40) }).slice(0, 120));

// 4) 流式 + 思考增量
console.log('\n=== 4. 流式思考增量 ===');
const chunks = []; const reasoningChunks = [];
for await (const d of streamText({ messages: [{ role: 'user', content: '用一句话说明思考模式' }], thinking: true, thinkingEffort: 'low', onReasoning: (s) => reasoningChunks.push(s) })) chunks.push(d);
ok('流式正文有内容', chunks.length > 0 && chunks.join('').length > 0, chunks.length);
ok('思考增量单独回调（不进正文）', reasoningChunks.length > 0, reasoningChunks.length);
console.log('  正文长度:', chunks.join('').length, '| 思考片段数:', reasoningChunks.length);

console.log('\n===== PASS=' + P.length + ' FAIL=' + F.length + ' =====');
F.forEach(n => console.log('  FAIL:', n));
process.exit(F.length ? 1 : 0);
