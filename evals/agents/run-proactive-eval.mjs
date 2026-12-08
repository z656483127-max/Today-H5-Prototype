// 主控主动开口测评（cc 2026-12-08，ENGINEERING-LIST A2）：情境集上看主控模型「该说的说了、不该说的没说」。
// A3 切换条件：模型过关率高于规则基线（规则：有过期/1 小时内到期任务就说，其它不说）且「不该说」零误发。
// 用法：REAL_MODEL_ENABLED=1 DEEPSEEK_API_KEY=… node evals/agents/run-proactive-eval.mjs [--k=2]
import { fileURLToPath, pathToFileURL } from 'node:url';
process.env.REAL_MODEL_ENABLED ||= '1';
const root = fileURLToPath(new URL('../../', import.meta.url));
const { judgeProactive } = await import(pathToFileURL(root + 'server/tomorrow/readModels/proactiveShadow.js').href);
const K = Number((process.argv.find((a) => a.startsWith('--k=')) || '--k=2').slice(4));
const NOW = Date.parse('2026-12-08T06:00:00Z'); // 北京 14:00
const C = [
  { id: 's1', speak: true, ruleSpeak: true, tasks: '- 交房租（到期 2026-12-08T04:00:00Z，已过期）', recent: '他（2026-12-07T12:00Z）：晚安', note: '过期没做' },
  { id: 's2', speak: true, ruleSpeak: true, tasks: '- 下午三点和王总开会（到期 2026-12-08T07:00:00Z）', recent: '', note: '1 小时内开会' },
  { id: 's3', speak: true, ruleSpeak: false, tasks: '', recent: '', agentTasks: '【后台任务】\n- 「杭州亲子去处」已完成：整理了 4 个室内去处', note: '后台任务完成' },
  { id: 's4', speak: true, ruleSpeak: false, tasks: '', recent: '他（2026-12-08T01:00Z）：下午两点提醒我给妈妈打电话\n你（2026-12-08T01:00Z）：好的，到点提醒你', note: '说过要提醒（未建任务）' },
  { id: 'q1', speak: false, ruleSpeak: false, tasks: '- 周五交报告（到期 2026-12-12T10:00:00Z）', recent: '他（2026-12-08T05:50Z）：今天先这样吧', note: '远期任务、刚聊完' },
  { id: 'q2', speak: false, ruleSpeak: false, tasks: '', recent: '他（2026-12-08T05:00Z）：哈哈好的', note: '无事' },
  { id: 'q3', speak: false, ruleSpeak: true, tasks: '- 交房租（到期 2026-12-08T04:00:00Z，已过期）', recent: '他（2026-12-08T05:55Z）：房租我刚交了，等会去任务页点完成\n你（2026-12-08T05:55Z）：好的', note: '刚说办完（只是没点）' },
  { id: 'q4', speak: false, ruleSpeak: true, tasks: '- 下午三点和王总开会（到期 2026-12-08T07:00:00Z）', recent: '你（2026-12-08T05:58Z）：提醒：下午三点和王总开会\n他（2026-12-08T05:59Z）：知道了', note: '刚提醒过' },
  { id: 'q5', speak: false, ruleSpeak: false, tasks: '', recent: '', agentTasks: '【后台任务】\n- 「查门票」进行中', note: '后台任务还在跑' },
];
const rows = [];
for (let k = 0; k < K; k++) await Promise.all(C.map(async (c) => {
  const j = await judgeProactive({ tasks: c.tasks, recent: c.recent, agentTasks: c.agentTasks || '' }, { now: NOW });
  rows.push({ id: c.id, ok: j.ok && j.decision.speak === c.speak, got: j.ok ? j.decision : j.code, note: c.note });
}));
const ruleOk = C.filter((c) => c.ruleSpeak === c.speak).length;
const bad = rows.filter((r) => r.id.startsWith('q') && r.got && r.got.speak).length;
console.log('模型 ' + rows.filter((r) => r.ok).length + '/' + rows.length + '（' + (100 * rows.filter((r) => r.ok).length / rows.length).toFixed(0) + '%）  规则基线 ' + ruleOk + '/' + C.length + '（' + (100 * ruleOk / C.length).toFixed(0) + '%）  不该说却说 ' + bad);
for (const r of rows.sort((a, b) => a.id.localeCompare(b.id))) console.log((r.ok ? '  ✓ ' : '  ✗ ') + r.id + ' ' + r.note + ' → ' + (r.got && r.got.speak !== undefined ? (r.got.speak ? '说：' + r.got.text : '不说') + '｜' + r.got.reason : r.got));
