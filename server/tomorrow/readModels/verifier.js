// 检查员（cc 2026-12-08，ENGINEERING-LIST A4）【L3：经 L2 角色 verifier 调模型 + 检查日志】——只记录，不拦截、不改结果。
// 现在抽查：后台任务的报告——每条事实是否有工具真实拿到的内容支撑（搜索结果/网页正文/记忆）。结果写 verifier-log.json（每人 200 条）。
import fs from 'node:fs';
import path from 'node:path';
import { roleComplete } from '../judge/roleModel.js';
import { persistStateAtomic } from '../../../lib/atomicJson.js';
import { withFileLock } from '../fileLock.js';

export function verifierLogPath(env = process.env) {
  return env.TOMORROW_VERIFIER_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'verifier-log.json');
}

export function verifierPrompt({ report, evidence }) {
  return [
    { role: 'system', content: '你是检查员。下面是一份报告和写报告时工具真实拿到的材料。逐条看报告里的具体事实（数字、日期、名称、结论），判断材料里有没有依据。' +
      '报告自己说明「没能核实」的不算问题。只输出 JSON：{"supported":true|false,"unsupported":["没依据的事实原句，最多5条"],"note":"一句话"}' },
    { role: 'user', content: '【报告】\n' + String(report).slice(0, 6000) + '\n\n【材料】\n' + evidence.map((e, i) => '#' + (i + 1) + '\n' + e).join('\n\n').slice(0, 16000) },
  ];
}

export async function checkReport({ report, evidence = [] }, { env = process.env, complete = null, signal } = {}) {
  const call = complete || roleComplete('verifier', env, { task: 'check' });
  const r = await call({ messages: verifierPrompt({ report, evidence }), json: true, temperature: 0, signal });
  if (!r || r.ok === false) return { ok: false, code: (r && r.code) || 'model_error' };
  try {
    const m = String(r.content || '').match(/\{[\s\S]*\}/);
    const v = JSON.parse(m ? m[0] : '');
    if (typeof v.supported !== 'boolean') return { ok: false, code: 'parse_failed' };
    return { ok: true, verdict: { supported: v.supported, unsupported: (Array.isArray(v.unsupported) ? v.unsupported : []).slice(0, 5).map((x) => String(x).slice(0, 200)), note: String(v.note || '').slice(0, 160) } };
  } catch { return { ok: false, code: 'parse_failed' }; }
}

export function appendVerifierLog(entry, { filePath = verifierLogPath() } = {}) {
  try {
    return withFileLock(filePath, () => {
      let state = { version: 1, rows: [] };
      try { const s = JSON.parse(fs.readFileSync(filePath, 'utf8')); if (s && s.version === 1 && Array.isArray(s.rows)) state = s; } catch { /* 新文件 */ }
      state.rows.push(entry);
      const mine = state.rows.filter((x) => x.actor === entry.actor);
      if (mine.length > 200) { const drop = new Set(mine.slice(0, mine.length - 200)); state.rows = state.rows.filter((x) => !drop.has(x)); }
      return persistStateAtomic(filePath, state);
    }, { waitMs: 2000 });
  } catch { return { ok: false }; }
}

export function readVerifierLog({ actor = null, filePath = verifierLogPath() } = {}) {
  try { return (JSON.parse(fs.readFileSync(filePath, 'utf8')).rows || []).filter((x) => !actor || x.actor === actor); } catch { return []; }
}
