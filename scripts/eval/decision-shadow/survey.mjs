// S2 影子对照·离线普查：把评测原始记录里真实发生过的对话（用户原话 + 当时真实回复）逐轮重放进 prepareReply，
// 只做判断、不调模型、不写库，统计旧的多处判断与回复计划的分歧。输出只含对话编号、分歧类别与原因码（合成评测数据）。
// 用法：node scripts/eval/decision-shadow/survey.mjs --raw a.raw.jsonl[,b.raw.jsonl] [--out report.json]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
// 与评测同口径：生产运行态开关清单（不含密钥）
const switches = JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '../../ops/runtime-switches.json'), 'utf8')).switches;
for (const [k, v] of Object.entries(switches)) if (!(k in process.env)) process.env[k] = String(v);
delete process.env.TOMORROW_SEMANTIC_JUDGE;
process.env.STORE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-survey-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.TOMORROW_AUTHN_ENABLED = '0';
const { prepareReply } = await import('../../../server/tomorrow/chat/reply.js');
const { decisionShadowOf } = await import('../../../server/tomorrow/chat/decisionShadow.js');

const rows = String(args.raw || '').split(',').filter(Boolean).flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
const turns = rows.filter((r) => r.type === 'turn' && typeof r.user === 'string');
const byDialog = new Map();
for (const t of turns) { if (!byDialog.has(t.dialog)) byDialog.set(t.dialog, []); byDialog.get(t.dialog).push(t); }

const out = []; const tally = {};
for (const [dialog, list] of byDialog) {
  const history = [];
  for (const t of list) {
    history.push({ role: 'user', content: t.user });
    let s = null;
    try {
      const r = prepareReply({ history: history.slice(), taskTurns: null, replay: null, memory: null, noTools: false, toolContext: {}, thinking: undefined,
        workMeta: { actor: 'survey-' + dialog, turnId: dialog + '-' + t.turn, conversationId: 'c-' + dialog } });
      s = decisionShadowOf({ plan: r.responsePlan, intent: r.intent, writeConsent: r.toolContext ? r.toolContext.__writeConsent : undefined,
        questions: Array.isArray(r.questions) ? r.questions.length : 0, rule: !!(r.model && r.model.requestMode === 'rule'), tools: r.tools, work: !!r.workAction });
    } catch (e) { s = { error: String(e && e.message || e).slice(0, 120) }; }
    if (s && Array.isArray(s.diffs)) for (const d of s.diffs) tally[d] = (tally[d] || 0) + 1;
    out.push({ dialog, turn: t.turn, ops: t.ops || [], asked: !!t.asked, shadow: s });
    history.push({ role: 'assistant', content: String(t.reply || '') });
  }
}
const total = out.length;
const agree = out.filter((x) => x.shadow && x.shadow.agree).length;
const report = { total, agree, agreeRate: total ? +(agree / total).toFixed(3) : 0, diffs: tally,
  samples: out.filter((x) => x.shadow && x.shadow.diffs && x.shadow.diffs.length).map((x) => ({ dialog: x.dialog, turn: x.turn, diffs: x.shadow.diffs, old: { route: x.shadow.old.route, reasonCode: x.shadow.old.reasonCode, ask: x.shadow.old.ask, write: x.shadow.old.write, work: x.shadow.old.work }, plan: x.shadow.plan, actual: { ops: x.ops, asked: x.asked } })) };
if (args.out) fs.writeFileSync(args.out, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ total, agree, agreeRate: report.agreeRate, diffs: tally }));
