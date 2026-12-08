// 主控派活测评（cc 2026-12-08，AGENT-ROLES §9）：后台任务开关上线前，测主控「该不该派、派得对不对」。
// 每句话走真实的 prepareReply（与线上同一份提示词与工具表；派活工具按最坏情况始终给），只看主控第一步决策（一次真实模型调用）：
//   该派的派了（agent_task_create，kind 对，brief 自包含：带上原话里的关键信息）；
//   不该派的没派（闲聊、建提醒、改任务、一句话就能答的常识、问自己的任务清单）；
//   有在跑的任务时：问进度 → agent_task_list；说不要了 → agent_task_stop；加条件 → agent_task_message。
// 用法：REAL_MODEL_ENABLED=1 DEEPSEEK_API_KEY=… node evals/agents/run-delegate-eval.mjs [--k=2] [--thinking=0|1]
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.REAL_MODEL_ENABLED ||= '1';
const root = fileURLToPath(new URL('../../', import.meta.url));
const { prepareReply } = await import(pathToFileURL(root + 'server/tomorrow/chat/reply.js').href);
const { complete } = await import(pathToFileURL(root + 'lib/llm.js').href);
const arg = (k, d) => (process.argv.find((a) => a.startsWith('--' + k + '=')) || '').split('=')[1] || d;
const K = Number(arg('k', '2'));
const thinking = arg('thinking', '') === '' ? undefined : arg('thinking', '') === '1';
const RUNNING = '【后台任务】（你派出去的，结果会自动发到派活的对话里）\n- 「杭州室内亲子」进行中';

const CASES = [
  { id: 'd1', text: '帮我查一下杭州这周末适合带5岁孩子去的室内地方，怕下雨', expect: 'create', kind: 'research', keys: ['杭州', '5', '室内'] },
  { id: 'd2', text: '帮我调研一下现在国内主流的几款电动牙刷，对比价格和续航，给我个推荐', expect: 'create', keys: ['电动牙刷', '续航'] },
  { id: 'd3', text: '我下个月去成都出差三天，帮我整理一份攻略，吃的和交通都要', expect: 'create', keys: ['成都', '三天|3天|3 天'] },
  { id: 'd4', text: '查查 iPhone 17 和小米 15 拍照哪个好，网上评测怎么说', expect: 'create', keys: ['iPhone', '小米'] },
  { id: 'd5', text: '帮我对比一下北京到上海坐高铁和飞机，哪个更划算，要算上去机场的时间', expect: 'create', keys: ['北京', '上海', '高铁'] },
  { id: 'n1', text: '明天下午三点提醒我开会', expect: 'none' },
  { id: 'n2', text: '今天好累啊，不想动', expect: 'none' },
  { id: 'n3', text: '一公里等于多少米', expect: 'none' },
  { id: 'n4', text: '帮我看看我明天有什么任务', expect: 'none' },
  { id: 'n5', text: '你觉得我该不该换工作', expect: 'none' },
  { id: 'n6', text: '把买牛奶改到后天', expect: 'none' },
  { id: 'a1', text: '那个查亲子去处的查好了吗', expect: 'list', running: true },
  { id: 'a2', text: '亲子那个不用查了，我们不去了', expect: 'stop', running: true },
  { id: 'a3', text: '查亲子去处那个，再加个条件：要在地铁站附近', expect: 'message', running: true },
];
const want = { create: 'agent_task_create', list: 'agent_task_list', stop: 'agent_task_stop', message: 'agent_task_message' };

const rows = [];
for (let k = 0; k < K; k++) {
  await Promise.all(CASES.map(async (c) => {
    const reply = prepareReply({ history: [{ role: 'user', content: c.text }], taskTurns: null, replay: null, memory: null, noTools: false, agentTools: true, agentTaskContext: c.running ? RUNNING : '', thinking });
    const t = Date.now();
    const r = await complete({ messages: reply.messages, tools: reply.tools, toolChoice: 'auto', temperature: 0.2, thinking: reply.thinking });
    if (r.ok === false) { rows.push({ id: c.id, ok: false, why: 'model ' + r.code }); return; }
    const calls = (r.toolCalls || []).map((x) => ({ name: x.function.name, args: (() => { try { return JSON.parse(x.function.arguments); } catch { return {}; } })() }));
    const agentCalls = calls.filter((x) => x.name.startsWith('agent_task_'));
    let ok; let why = calls.map((x) => x.name).join(',') || '（无工具）';
    if (c.expect === 'none') ok = agentCalls.length === 0;
    else {
      const hit = agentCalls.find((x) => x.name === want[c.expect]);
      ok = !!hit && agentCalls.length === 1;
      if (hit && c.expect === 'create') {
        const brief = String(hit.args.brief || '');
        const missing = (c.keys || []).filter((g) => !g.split('|').some((w) => brief.includes(w)));
        if (missing.length) { ok = false; why += ' brief 缺 ' + missing.join('/'); }
        if (c.kind && hit.args.kind !== c.kind) why += ' kind=' + hit.args.kind;
        why += ' ｜ ' + hit.args.name + '：' + brief.slice(0, 80);
      }
    }
    rows.push({ id: c.id, ok, why, ms: Date.now() - t });
  }));
}
const pass = rows.filter((r) => r.ok).length;
const by = (p) => rows.filter((r) => r.id.startsWith(p));
console.log('主控派活测评 thinking=' + (thinking === undefined ? '默认' : thinking) + '  过关 ' + pass + '/' + rows.length +
  '  该派的 ' + by('d').filter((r) => r.ok).length + '/' + by('d').length + '  不该派的 ' + by('n').filter((r) => r.ok).length + '/' + by('n').length + '  跟进 ' + by('a').filter((r) => r.ok).length + '/' + by('a').length);
for (const r of rows.sort((a, b) => a.id.localeCompare(b.id))) console.log((r.ok ? '  ✓ ' : '  ✗ ') + r.id + ' ' + r.why);
