// 主控主动开口·影子判断（cc 2026-12-08，ENGINEERING-LIST A2）【L3：经 L2 角色调模型 + 影子日志存储】
// 只判断「现在值不值得主动跟他说一句、说什么」，不发送。硬约束（静默时段、频率上限、推送同意）仍由规则管，不交给模型。
// 结果写影子日志 proactive-shadow.json（每人最多 200 条），与规则这一轮的实际结果并排，供 A3 切换前对比。
import fs from 'node:fs';
import path from 'node:path';
import { roleComplete } from '../judge/roleModel.js';
import { persistStateAtomic } from '../../../lib/atomicJson.js';
import { withFileLock } from '../fileLock.js';
import { modelNowText } from '../businessDay.js';

const MAX_PER_ACTOR = 200;
export function shadowLogPath(env = process.env) {
  return env.TOMORROW_PROACTIVE_SHADOW_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'proactive-shadow.json');
}

export function proactiveShadowPrompt({ nowText, tasks, recent, agentTasks }) {
  return [
    { role: 'system', content: [
      '你是「明天」的主控，现在判断：要不要主动给他发一条消息（手机推送）。现在：' + nowText + '。',
      '值得说的：快到点/已过期还没做的事；后台任务刚做完他还没看；他说过要你提醒的事。',
      '不值得说的：没有新情况；刚聊完不久且没新事；只是寒暄；同一件事刚提醒过。宁可少说，不确定就不说。',
      '只输出 JSON：{"speak":true|false,"text":"要发的话（≤40字，直接说事，不寒暄）","about":"哪件事","reason":"一句理由"}；不说时 text 为空。',
    ].join('\n') },
    { role: 'user', content: '【他的任务（未完成，按到期排）】\n' + (tasks || '（无）') + '\n\n【最近对话（新的在后）】\n' + (recent || '（无）') + '\n\n【后台任务】\n' + (agentTasks || '（无）') },
  ];
}

export function parseShadow(content) {
  try {
    const m = String(content || '').match(/\{[\s\S]*\}/);
    const v = JSON.parse(m ? m[0] : '');
    if (typeof v.speak !== 'boolean') return null;
    return { speak: v.speak, text: v.speak ? String(v.text || '').slice(0, 80) : '', about: String(v.about || '').slice(0, 60), reason: String(v.reason || '').slice(0, 120) };
  } catch { return null; }
}

export async function judgeProactive(inputs, { env = process.env, complete = null, now = Date.now(), signal } = {}) {
  const call = complete || roleComplete('chat', env, { task: 'proactive' });
  const r = await call({ messages: proactiveShadowPrompt({ ...inputs, nowText: modelNowText(now) }), json: true, temperature: 0.2, signal });
  if (!r || r.ok === false) return { ok: false, code: (r && r.code) || 'model_error' };
  const d = parseShadow(r.content);
  return d ? { ok: true, decision: d, tokens: Number(r.usage && r.usage.total_tokens) || 0 } : { ok: false, code: 'parse_failed' };
}

export function appendShadowLog(entry, { filePath = shadowLogPath() } = {}) {
  try {
    return withFileLock(filePath, () => {
      let state = { version: 1, rows: [] };
      try { const s = JSON.parse(fs.readFileSync(filePath, 'utf8')); if (s && s.version === 1 && Array.isArray(s.rows)) state = s; } catch { /* 新文件 */ }
      state.rows.push(entry);
      const mine = state.rows.filter((x) => x.actor === entry.actor);
      if (mine.length > MAX_PER_ACTOR) { const drop = new Set(mine.slice(0, mine.length - MAX_PER_ACTOR)); state.rows = state.rows.filter((x) => !drop.has(x)); }
      return persistStateAtomic(filePath, state);
    }, { waitMs: 2000 });
  } catch { return { ok: false }; }
}

export function readShadowLog({ actor = null, filePath = shadowLogPath() } = {}) {
  try { const s = JSON.parse(fs.readFileSync(filePath, 'utf8')); return (s.rows || []).filter((x) => !actor || x.actor === actor); } catch { return []; }
}
