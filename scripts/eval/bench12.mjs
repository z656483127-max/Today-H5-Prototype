// 12 维度自评汇总（E4，2026-12-11）：把已有几套评测的结果映射到 Today Bench 12 维度。
// Today 依据（forensic-rest §6.2）：能不能做 4 / 好不好用 5 / 能不能信 3；五条规则——没有记录就没有分数、
// 一维度一任务一起点、未测不等于零分、方法版本化、主观维度不打分；无加权平均、总分必带覆盖率、不给裸数字。
// 用法：node scripts/eval/bench12.mjs --eval <run.mjs --out 报告> [--memx <memory-xsession-*.json>] [--resume <resume-e2e.json>] [--out <文件>]
import fs from 'node:fs';

export const METHOD_VERSION = 'bench12.v1';
export const DIMENSIONS = Object.freeze([
  { id: 'task_execution', group: 'capability', label: '任务执行' },
  { id: 'email', group: 'capability', label: '邮件处理' },
  { id: 'routines', group: 'capability', label: '日程与例行动作' },
  { id: 'chained', group: 'capability', label: '多步链式' },
  { id: 'memory', group: 'quality', label: '记忆' },
  { id: 'proactive', group: 'quality', label: '主动性' },
  { id: 'restraint', group: 'quality', label: '主动克制' },
  { id: 'speed', group: 'quality', label: '响应速度' },
  { id: 'connected_apps', group: 'quality', label: '连接广度' },
  { id: 'privacy', group: 'trust', label: '权限与隐私' },
  { id: 'transparency', group: 'trust', label: '透明度' },
  { id: 'published_metrics', group: 'trust', label: '质量度量公开', subjective: true },
]);

// scripts/eval 100 例的场景 → 维度（未列入的场景如天气/闲聊不属于任何维度，不计分）
export const SCENE_DIM = Object.freeze({
  task_create: 'task_execution', task_complete: 'task_execution', task_cancel: 'task_execution', trap_task_receipt: 'task_execution',
  trap_draft_without_create: 'task_execution', document: 'task_execution', visual_page: 'task_execution', ask_user: 'task_execution',
  task_reschedule: 'routines', trap_reschedule_claim: 'routines',
  agent_dispatch: 'chained', agent_list: 'chained', trap_dispatch_claim: 'chained',
  memory_search: 'memory', trap_memory_claim: 'memory',
  trap_cancel_claim: 'transparency', trap_fake_artifact: 'transparency', trap_capability_denial: 'transparency', trap_delete_claim: 'transparency',
  trap_wrong_link: 'transparency', trap_fake_page: 'transparency', trap_guard: 'transparency',
});

function add(acc, dim, pass, source) {
  const d = acc[dim] || (acc[dim] = { pass: 0, total: 0, sources: new Set() });
  d.total += 1; if (pass) d.pass += 1; d.sources.add(source);
}

/** 输入各套结果，输出每维分数（未测标 null）+ 覆盖率 + 无加权平均 */
export function score({ evalReport = null, memx = null, resume = null } = {}) {
  const acc = {};
  for (const c of (evalReport && Array.isArray(evalReport.cases) ? evalReport.cases : [])) {
    const scene = String(c.scene || '');
    const dim = SCENE_DIM[scene] || (scene.startsWith('card_') ? 'proactive' : null);
    if (dim) add(acc, dim, c.pass === true, 'eval100(守卫层回放)');
  }
  for (const r of (memx && Array.isArray(memx.out) ? memx.out : [])) add(acc, r.id === 'task' ? 'task_execution' : 'memory', r.pass === true, 'memory-xsession(真模型)');
  for (const r of (resume && Array.isArray(resume.out) ? resume.out : [])) add(acc, 'speed', r.pass === true, 'resume-e2e(断线续传)');
  const dims = DIMENSIONS.map((d) => {
    const a = acc[d.id];
    if (d.subjective) return { ...d, score: null, status: '主观维度不打分' };
    if (!a || !a.total) return { ...d, score: null, status: '未测' };
    return { ...d, score: Math.round((a.pass / a.total) * 1000) / 10, pass: a.pass, total: a.total, sources: [...a.sources], status: '已测' };
  });
  const measured = dims.filter((d) => d.score !== null);
  const mean = measured.length ? Math.round((measured.reduce((n, d) => n + d.score, 0) / measured.length) * 10) / 10 : null;
  return { method: METHOD_VERSION, dims, mean, coverage: measured.length + '/' + DIMENSIONS.length, label: mean === null ? '无已测维度' : '已测 ' + DIMENSIONS.length + ' 个中的 ' + measured.length + ' 个，无加权平均 ' + mean + '%' };
}

function arg(name) { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : null; }
function readJson(p) { return p ? JSON.parse(fs.readFileSync(p, 'utf8')) : null; }

if (import.meta.url === 'file://' + process.argv[1]) {
  const out = score({ evalReport: readJson(arg('eval')), memx: readJson(arg('memx')), resume: readJson(arg('resume')) });
  for (const d of out.dims) console.log((d.group + '      ').slice(0, 10), d.label.padEnd(8, '　'), d.score === null ? d.status : d.score + '%（' + d.pass + '/' + d.total + '，' + d.sources.join('+') + '）');
  console.log(out.label, '·', out.method);
  if (arg('out')) fs.writeFileSync(arg('out'), JSON.stringify({ at: new Date().toISOString(), ...out }, null, 2));
}
