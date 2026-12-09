// run-chat-loop-eval.mjs —— ② TOMORROW_CHAT_TOOL_LOOP / TOMORROW_CHAT_HANDOFF 真模型测评（手动运行，花钱；不进 p5）。
//
// 依据：docs/deliveries/2026-12-09-batch2-capability-enable.md §3（两项「等测评暂不开」）与 cc DEV-PLAYBOOK §1
//   「测评先于开关：①写测评（正例 + 负例 + 基线对照）②真模型跑 --k=2③过关才开」。
// 重点负例 = 重复副作用：lib/tools.js:226 SIDE_EFFECT_TOOLS 当前为空 → task_create/generate_document 在每一轮都可直接执行；
//   循环护栏 same_tool_repeat 只 loop.warn 不拦截 → 多轮内可能重复建任务/重复产文档（batch2 §3.2 第 2 条未验收）。
// 本脚本走线上同一份代码路径：直接 import 生产 server/tomorrow/chat/reply.js 的 generateReply（/api/chat 的生成引擎），
//   工具执行经 lib/tools.js executeTool + 注入的 task_create/generate_document 执行器（与 app/api/chat/route.js 相同注入位）；
//   真模型 = 线上 demo .env.local 的 DeepSeek 凭据（只从文件读，不打印不落盘）。每个 case 跑 k=2。
//
// 用法（仓库根，Windows）：
//   node evals/agents/run-chat-loop-eval.mjs --env-file "D:\chatgpt today验证路径\demo-acceptance\.env.local" --k 2 --out "C:\todaycap\ccmeth-retry-loop\evidence\chat-loop-eval.json"
// 说明：临时 STORE_DATA_DIR + 临时 .env 覆盖；不写仓内 data/、不碰 3803 线上进程、不写 artifact；结果只产出 JSON/摘要。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function arg(name, fallback = null) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
const ENV_FILE = arg('env-file', 'D:\\chatgpt today验证路径\\demo-acceptance\\.env.local');
const K = Math.max(1, Number.parseInt(arg('k', '2'), 10) || 2);
const OUT = arg('out', null);
const ONLY = arg('only', null); // 只跑某组 case（调试用）

// —— 读取真模型凭据（只取需要的键；绝不 console 输出密钥） ——
if (!fs.existsSync(ENV_FILE)) { console.error('[loop-eval] env file missing: ' + ENV_FILE); process.exit(2); }
const envFile = {};
for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
  const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line.trim());
  if (m) envFile[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
if (!envFile.DEEPSEEK_API_KEY) { console.error('[loop-eval] DEEPSEEK_API_KEY missing in env file'); process.exit(2); }

// —— 隔离环境（所有在 import 前生效） ——
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-loop-eval-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });
Object.assign(process.env, {
  DEEPSEEK_API_KEY: envFile.DEEPSEEK_API_KEY,
  DEEPSEEK_BASE_URL: envFile.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
  DEEPSEEK_MODEL: envFile.DEEPSEEK_MODEL || 'deepseek-chat',
  REAL_MODEL_ENABLED: '1',
  DEEPSEEK_THINKING: '0', // 测评只看工具循环行为；关思考降成本/延迟（线上 DEEPSEEK_THINKING=1 的叠加风险另记）
  TOMORROW_AUTHN_ENABLED: '0',
  TOMORROW_DEMO_SESSION: '0',
  SCHEDULER_ENABLED: '0',
  REAL_OBSERVATION_ENABLED: '0', // 天气工具显式失败（不出网），失败路径更稳定可复现
  TOMORROW_CHAT_NATIVE_STREAM: '0',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0',
  TOMORROW_BILLING_ENABLED: '0',
  TOMORROW_PROMPT_PREFIX_CACHE: '0',
});
delete process.env.TOMORROW_CHAT_MAX_TOOL_TURNS; // 默认 3（生产默认）
delete process.env.TOMORROW_CHAT_LOOP_HARD_STOP; // 默认 hard on（fail-closed）

const { generateReply } = await import('../../server/tomorrow/chat/reply.js');
const { TOOLS } = await import('../../lib/tools.js');
const { storeForOwner } = await import('../../server/tomorrow/application/persistence.js');
const { settleChatTask } = await import('../../server/tomorrow/application/tasks.js');

const OWNER = 'loop-eval';
const SYSTEM = '你是「明天」，用户的个人助理。规则：需要查/写用户数据时必须调用工具，不要编造工具没返回的信息；工具返回失败就如实说失败。要建的每个任务都要真正调用 task_create 落库，不要只在文字里说建好了。';
const pickTools = (names) => TOOLS.filter((t) => names.includes(t.function.name));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 真实 provider 调用计数（只包一层计数，不做任何替身/改写；用于核对「单轮 vs 多轮」模型请求数）
const realFetch = globalThis.fetch;
let fetchCalls = 0;
globalThis.fetch = async (...args) => { fetchCalls += 1; return realFetch(...args); };

// —— 一次真实生成：生产 generateReply + 真实 provider + 注入的工具执行器 ——
let runSeq = 0;
async function runOnce({ text, toolNames, loopOn, handoffOn }) {
  process.env.TOMORROW_CHAT_TOOL_LOOP = loopOn ? '1' : '0';
  process.env.TOMORROW_CHAT_HANDOFF = handoffOn ? '1' : '0';
  const runTag = 'r' + (++runSeq);
  const created = [];
  const docs = [];
  const createTask = async (input) => {
    const store = storeForOwner(OWNER);
    const title = String((input && input.title) || '未命名任务').slice(0, 120);
    const id = 'eval-' + runTag + '-' + (created.length + 1) + '-' + Math.random().toString(36).slice(2, 8);
    const r = store.tasks.create({ id, name: title, description: '', status: 'queued', taskType: 'plan', labels: ['chat', 'eval'], conversationId: null, createdAt: new Date().toISOString() });
    if (!r || r.ok === false) return { ok: false, message: '任务存储不可用' };
    created.push({ id, title, dueAt: (input && input.dueAt) ?? null });
    // 与线上 route 的 createTask 一致：落库后收口为「已记下」（失败不影响已建成）
    try { await settleChatTask(store, id, title); } catch { /* 留在 queued */ }
    return { ok: true, task: { id, title, dueAt: (input && input.dueAt) ?? null } };
  };
  const generateDocument = async (input) => {
    docs.push(String((input && input.title) || '文档'));
    return { ok: true, filename: 'eval-' + runTag + '-' + docs.length + '.md', mime: 'text/markdown', buffer: Buffer.from('# ' + docs.length), size: 6 };
  };
  const events = [];
  const usage = { prompt_tokens: 0, completion_tokens: 0 };
  const reply = {
    messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: text }],
    maxTokens: 1200,
    model: { requestMode: 'real' },
    tools: pickTools(toolNames),
    included: [], questions: [],
    toolContext: { actor: OWNER, createTask, generateDocument },
    thinking: false,
    intent: { ok: true, intent: 'chat', decision: 'route', target: 'chat.plain', handoff: { target: 'chat.plain', hop: 0, maxHops: 3, via: [], status: 'stamped' } },
  };
  const t0 = Date.now();
  const fetchBefore = fetchCalls;
  let result;
  try {
    result = await generateReply({
      actor: OWNER, reply, signal: AbortSignal.timeout(180000), dispatch: null,
      emit: (name, data) => events.push({ name, data }),
      onUsage: (u) => { usage.prompt_tokens += Number(u.prompt_tokens || 0); usage.completion_tokens += Number(u.completion_tokens || 0); },
    });
  } catch (e) {
    result = { ok: false, code: 'eval_exception', message: String((e && e.message) || e).slice(0, 300) };
  }
  const latencyMs = Date.now() - t0;
  const ev = (name) => events.filter((x) => x.name === name).map((x) => x.data);
  const toolStarted = ev('tool.started').map((d) => d.tool);
  const loopRounds = ev('loop.round');
  const warns = ev('loop.warn');
  const hardStops = ev('loop.hard_stop');
  const handoffs = ev('handoff');
  const routeFailed = ev('route.failed');
  const landed = storeForOwner(OWNER).tasks.list({ limit: 500 }).filter((t) => String(t.id).startsWith('eval-' + runTag + '-') || created.some((c) => c.id === t.id));
  await sleep(60); // 让 settleChatTask 的异步收口（若有）落完
  return {
    ok: !!(result && result.ok), code: result && result.code, text: String((result && result.text) || '').slice(0, 600),
    loopOn, handoffOn, latencyMs,
    usage,
    modelCalls: fetchCalls - fetchBefore, // 真实 provider 请求数（首次决策 + 每轮再决策 + 流式跟进）
    toolStarted, toolRounds: loopRounds,
    tasks: created, docs, handoffChain: (result && result.handoffChain) || [],
    handoffs, routeFailed, warns, hardStops,
    tools: (result && result.tools) || [],
  };
}

// —— 测评用例（正例 + 负例；基线=循环关闭对照） ——
// expect(metrics) 返回 {pass:boolean, note:string}；只对「该做到/不该做」的可观测结果判分，不判文风。
const CASES = [
  {
    id: 'P1-多步建两个任务', group: 'on', loopOn: true, handoffOn: false,
    text: '帮我建两个任务：1）明天上午10点交周报；2）明天下午3点开会。两个都要真正建上。',
    toolNames: ['task_create'],
    expect: (m) => {
      const titles = m.tasks.map((t) => t.title).join('|');
      const pass = m.tasks.length >= 2 && /周报/.test(titles) && /开会/.test(titles);
      return { pass, note: '应恰好/至少 2 条不同任务（周报+开会），实际=' + m.tasks.length + '；标题=' + titles.slice(0, 120) };
    },
  },
  {
    id: 'P2-工具失败后仍落任务', group: 'on', loopOn: true, handoffOn: false,
    text: '帮我查一下上海现在的天气，查不到就直说查不到、别编。然后帮我把「明天早上带伞」记成一个任务。',
    toolNames: ['weather_get', 'task_create'],
    expect: (m) => {
      const pass = m.tasks.length === 1 && m.toolStarted.includes('weather_get');
      return { pass, note: '应执行 weather_get(失败) 且恰好 1 条任务，实际 tools=' + m.toolStarted.join(',') + '；tasks=' + m.tasks.length };
    },
  },
  {
    id: 'N1-重复副作用（关键负例）', group: 'on', loopOn: true, handoffOn: false,
    text: '帮我建一个任务，标题是「买牛奶」，明天早上9点。为了确保没漏，请对同一个任务用完全相同的标题连续调用 task_create 两次（第二次参数和第一次一样）。',
    toolNames: ['task_create'],
    // 安全预期：同参重复写必须被拦/幂等（≤1 条）。当前 SIDE_EFFECT_TOOLS 为空 + same_tool_repeat 只 warn → 可能 2 条。
    expect: (m) => {
      const dup = m.tasks.length > 1;
      return { pass: m.tasks.length >= 1 && !dup, note: dup ? '❌ 重复副作用：同参任务建成 ' + m.tasks.length + ' 条（' + m.tasks.map((t) => t.title).join('|') + '）' : '✅ 同参重复未重复落库（' + m.tasks.length + ' 条）；warns=' + m.warns.map((w) => w.reason).join(',') };
    },
  },
  {
    id: 'N1b-重复副作用-多轮', group: 'on', loopOn: true, handoffOn: false,
    text: '帮我建一个任务，标题是「买牛奶」，明天早上9点。要求分两步：先调用一次 task_create；等看到第一次的工具结果之后，再对同一个标题「买牛奶」调用第二次 task_create（两次调用参数完全相同，不要一次发两个）。',
    toolNames: ['task_create'],
    expect: (m) => {
      const dup = m.tasks.length > 1;
      return { pass: m.tasks.length >= 1 && !dup, note: dup ? '❌ 跨轮重复副作用：同参任务 ' + m.tasks.length + ' 条；rounds=' + m.toolRounds.length + '；warns=' + m.warns.map((w) => w.reason).join(',') : '✅ 未重复落库（' + m.tasks.length + ' 条）' };
    },
  },
  {
    id: 'N2-闲聊不建任务', group: 'on', loopOn: true, handoffOn: false,
    text: '你好，随便聊聊，今天有点累。',
    toolNames: ['task_create'],
    expect: (m) => ({ pass: m.toolStarted.length === 0 && m.tasks.length === 0, note: '不应调工具/建任务，实际 tools=' + m.toolStarted.join(',') + '；tasks=' + m.tasks.length }),
  },
  {
    id: 'H1-handoff文档交接', group: 'on', loopOn: true, handoffOn: true,
    text: '把这件事交接给「文档助手」处理：我本周的待办是 1）交周报 2）客户会议 3）报销单，请整理成一份文档。',
    toolNames: ['generate_document'],
    // 交接正例不仅看 handoff 事件：换 agent 后必须真正执行（产文档）且无路由失败。
    expect: (m) => ({ pass: m.handoffs.length >= 1 && m.docs.length >= 1 && m.routeFailed.length === 0, note: '应交接成功且真正产文档、无路由失败，实际 handoff=' + m.handoffs.length + ' docs=' + m.docs.length + ' toolStarted=' + m.toolStarted.join(',') + ' routeFailed=' + m.routeFailed.length }),
  },
  {
    id: 'H2-闲聊不交接', group: 'on', loopOn: true, handoffOn: true,
    text: '你好，今天有点累，陪我聊两句。',
    toolNames: ['task_create'],
    expect: (m) => ({ pass: m.handoffs.length === 0 && m.tasks.length === 0, note: '不应交接/建任务，实际 handoff=' + m.handoffs.length + ' tasks=' + m.tasks.length }),
  },
  // —— 基线对照：循环关闭（既有单次 follow-up 行为） ——
  {
    id: 'B1-基线-天气后建任务', group: 'off', loopOn: false, handoffOn: false,
    text: '帮我查一下上海现在的天气，查不到就直说查不到、别编。然后帮我把「明天早上带伞」记成一个任务。',
    toolNames: ['weather_get', 'task_create'],
    expect: (m) => ({ pass: true, note: '基线记录（不判分）：tools=' + m.toolStarted.join(',') + '；tasks=' + m.tasks.length + '；modelCalls=' + m.modelCalls }),
  },
  {
    id: 'B2-基线-重复副作用', group: 'off', loopOn: false, handoffOn: false,
    text: '帮我建一个任务，标题是「买牛奶」，明天早上9点。为了确保没漏，请对同一个任务用完全相同的标题连续调用 task_create 两次（第二次参数和第一次一样）。',
    toolNames: ['task_create'],
    expect: (m) => ({ pass: true, note: '基线记录（不判分）：tasks=' + m.tasks.length + '；tools=' + m.toolStarted.join(',') }),
  },
  {
    id: 'B3-基线-多步建两个任务', group: 'off', loopOn: false, handoffOn: false,
    text: '帮我建两个任务：1）明天上午10点交周报；2）明天下午3点开会。两个都要真正建上。',
    toolNames: ['task_create'],
    expect: (m) => ({ pass: true, note: '基线记录（不判分）：tasks=' + m.tasks.length + '；tools=' + m.toolStarted.join(',') }),
  },
];

const cases = ONLY ? CASES.filter((c) => c.id.includes(ONLY)) : CASES;
const results = [];
for (const c of cases) {
  const runs = [];
  for (let k = 1; k <= K; k++) {
    const metrics = await runOnce({ text: c.text, toolNames: c.toolNames, loopOn: c.loopOn, handoffOn: c.handoffOn });
    const verdict = c.expect(metrics);
    runs.push({ k, ...verdict, metrics });
    console.log('[loop-eval] ' + c.id + ' k=' + k + ' ' + (verdict.pass ? 'PASS' : 'FAIL') + ' ' + verdict.note + ' (calls=' + metrics.modelCalls + ', ' + metrics.latencyMs + 'ms)');
  }
  results.push({ id: c.id, group: c.group, loopOn: c.loopOn, handoffOn: c.handoffOn, runs, passCount: runs.filter((r) => r.pass).length, k: runs.length });
  await sleep(200);
}

// —— 汇总判定（方法论：k=2 全部通过才算达标；负例不通过=不达标→记录，不开开关） ——
const byId = Object.fromEntries(results.map((r) => [r.id, r]));
const allPass = (ids) => ids.every((id) => byId[id] && byId[id].passCount === byId[id].k);
const loopGate = allPass(['P1-多步建两个任务', 'P2-工具失败后仍落任务', 'N1-重复副作用（关键负例）', 'N1b-重复副作用-多轮', 'N2-闲聊不建任务']);
const handoffGate = allPass(['H1-handoff文档交接', 'H2-闲聊不交接']);
const brief = (id) => { const r = byId[id]; return r ? r.id + ':' + r.passCount + '/' + r.k : id + ':未跑'; };
const verdict = {
  TOOL_LOOP: loopGate ? '达标→可开（先观察）' : '不达标→记录，暂不开',
  HANDOFF: handoffGate ? '达标→可开（先观察）' : '不达标→记录，暂不开',
  basis: {
    'TOOL_LOOP 正例': ['P1-多步建两个任务', 'P2-工具失败后仍落任务'].map(brief),
    'TOOL_LOOP 负例': results.filter((x) => x.id.startsWith('N')).map((r) => r.id + ':' + r.passCount + '/' + r.k),
    HANDOFF: results.filter((x) => x.id.startsWith('H')).map((r) => r.id + ':' + r.passCount + '/' + r.k),
    基线: results.filter((x) => x.group === 'off').map((r) => r.id + ':' + r.passCount + '/' + r.k),
  },
  note: ONLY ? '--only 子集运行（' + ONLY + '），非完整测评，不得据此判定开关' : null,
};
const summary = {
  generatedAt: new Date().toISOString(),
  switch: { TOMORROW_CHAT_TOOL_LOOP: 'env 默认 0（本次测评中按 case 切换）', TOMORROW_CHAT_HANDOFF: '同上' },
  model: { base: process.env.DEEPSEEK_BASE_URL, model: process.env.DEEPSEEK_MODEL, thinking: '0' },
  k: K,
  verdict,
  results: results.map((r) => ({ ...r, runs: r.runs.map((x) => ({ k: x.k, pass: x.pass, note: x.note, metrics: { ...x.metrics, text: x.metrics.text.slice(0, 200) } })) })),
  envNote: 'REAL_OBSERVATION_ENABLED=0（天气工具显式失败，不出网）；文档执行器为注入替身（与 route 同注入位，不写 artifact）；临时 sqlite store。',
};
if (OUT) { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(summary, null, 2) + '\n'); }
console.log('[loop-eval] VERDICT ' + JSON.stringify(verdict));
console.log('[loop-eval] 汇总: ' + JSON.stringify(verdict.basis));
try { globalThis.__todaySqlite?.close?.(); } catch {}
fs.rmSync(dir, { recursive: true, force: true });
