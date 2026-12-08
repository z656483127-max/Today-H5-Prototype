// 记忆基准·单题单次执行器（cc 2026-12-07，S0）。由 run-memory-bench.mjs 以子进程调用：一题一进程、一个全新数据目录，互不串。
// 走真实聊天路由（app/api/chat/route.js POST，真 DeepSeek），时钟按题目里的 at 拨动（只在本进程内替换 Date）。
// 输入：argv[2] = 题目 JSON；输出：stdout 最后一行 JSON { answer, turns }。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const c = JSON.parse(process.argv[2]);
const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'membench-'));
const actor = 'membench-owner';
Object.assign(process.env, {
  TZ: 'Asia/Shanghai', STORE_BACKEND: 'json', STORE_DATA_DIR: path.join(dir, 'store'), LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'), TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_STATE_PATH: path.join(dir, 'state.json'), P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_DEMO_ACTOR: actor, P5_SESSION_SECRET: 'membench', TOMORROW_DEMO_SESSION: '1', SCHEDULER_ENABLED: '0',
  REAL_MODEL_ENABLED: '1', TOMORROW_EXTRACT_MODEL: process.env.TOMORROW_EXTRACT_MODEL ?? '1',
});

// 可拨时钟：Date.now() / new Date() 都按偏移走（只影响本进程）
const RealDate = Date;
let offset = 0;
class ShiftDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offset); }
  static now() { return RealDate.now() + offset; }
}
globalThis.Date = ShiftDate;
// 拨钟后会话凭证要按新时钟重签（否则跨天的题被 demo.unauthorized:expired 挡住——跑分器自身缺陷，交叉验证时发现）
const setClock = (iso) => { offset = RealDate.parse(iso) - RealDate.now(); if (typeof issueSession === 'function') token = issueSession(actor); };

const hook = registerHooks({
  resolve(spec, ctx, next) {
    // realpath：跑分常在 git worktree 里跑、node_modules 是符号链接；不解析真实路径时 next/server 的 CJS 具名导出（NextResponse）识别不到
    if (spec === 'next/server') return { url: pathToFileURL(fs.realpathSync(path.join(root, 'node_modules', 'next', 'server.js'))).href, shortCircuit: true };
    if (spec.startsWith('@/')) {
      const base = path.join(root, spec.slice(2));
      for (const f of [base, base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(f) && fs.statSync(f).isFile()) return { url: pathToFileURL(f).href, shortCircuit: true };
    }
    return next(spec, ctx);
  },
});

var { issueSession } = await import(pathToFileURL(path.join(root, 'server/p5/auth.js')).href);
const { POST } = await import(pathToFileURL(path.join(root, 'app/api/chat/route.js')).href);
let token = issueSession(actor);
let n = 0;
async function say(conversationId, text) {
  const res = await POST(new Request('http://local/api/chat', {
    method: 'POST', headers: { 'x-p5-session': token, 'content-type': 'application/json', 'x-requested-with': 'fetch' },
    body: JSON.stringify({ text, conversationId, turnId: 't' + (++n) }),
  }));
  const raw = await res.text();
  const out = raw.split('\n\n').filter(Boolean).map((chunk) => { const [t, d] = chunk.split('\n'); try { return [t.slice(7), JSON.parse(d.slice(6))]; } catch { return [t, null]; } });
  if (process.env.MEMBENCH_DEBUG) console.error('EVENTS', text, JSON.stringify(out.map(([k, d]) => [k, d && (d.code || d.message || d.delta || '')])).slice(0, 800));
  const msg = out.filter(([k]) => k === 'message.delta').map(([, d]) => d.delta).join('');
  if (msg) return msg;
  // 没有流式正文：可能是反问卡 / 规则回执 / 失败——把可读内容带出来，判分时如实算错
  const other = out.find(([k, d]) => d && (k === 'ask.created' || k === 'turn.failed' || k === 'turn.completed') && (d.text || d.message || (d.ask && d.ask.question)));
  return other ? '[' + other[0] + '] ' + (other[1].text || other[1].message || other[1].ask.question) : '';
}

// 干草堆（MEMBENCH_HAYSTACK=N）：题目历史之前直接铺 N 句无关闲聊（不走模型，只写消息存储），逼情景记忆走检索档
const hay = Number(process.env.MEMBENCH_HAYSTACK || 0);
if (hay > 0) {
  const { haystackPlan } = await import(pathToFileURL(path.join(root, 'evals/memory/haystack.mjs')).href);
  const { createMessageStore } = await import(pathToFileURL(path.join(root, 'server/tomorrow/messageStore.js')).href);
  const store = createMessageStore();
  const avoidText = c.sessions.flatMap((s) => s.turns).filter((t) => typeof t === 'string').join(' ') + ' ' + c.question.text;
  // 先经存储接口写一条（文件格式/版本由存储自己定），其余一次性批量写入（逐条 append 每次重写整个文件，1500 句要几分钟）
  const plan = haystackPlan(hay, RealDate.parse(c.sessions[0].at), { avoidText });
  const item = (h, i, role) => ({ id: (role === 'user' ? 'hu' : 'ha') + i, role, text: role === 'user' ? h.text : '嗯，听起来是。', ts: new RealDate(h.at).toISOString(), ...(role === 'user' ? {} : { mode: 'real' }) });
  store.append({ actor, conversationId: plan[0].conversationId, ...item(plan[0], 0, 'user') });
  const file = process.env.TOMORROW_MESSAGES_PATH;
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  const rows = new Map(state.conversations.map((r) => [r.conversationId, r]));
  plan.forEach((h, i) => {
    let row = rows.get(h.conversationId);
    if (!row) { row = { actor, conversationId: h.conversationId, items: [] }; rows.set(h.conversationId, row); state.conversations.push(row); }
    if (i > 0) row.items.push(item(h, i, 'user'));
    row.items.push(item(h, i, 'assistant'));
  });
  fs.writeFileSync(file, JSON.stringify(state));
  if (store.userEpisodes({ actor }).length !== hay) throw new Error('haystack seed mismatch');
}

// R2 删除题：轮次可以是 {forget:'子串', withRaw?:true}——走真实记忆页删除接口（DELETE /api/tomorrow/memory/:id, mode:'clear'），
// 删掉所有包含该子串的记忆；withRaw = 删除时勾「同时删除原话」（接口还不支持时如实失败，题目判错）。
const { createMemoryStore } = await import(pathToFileURL(path.join(root, 'server/tomorrow/memory.js')).href);
const memRoute = await import(pathToFileURL(path.join(root, 'app/api/tomorrow/memory/[id]/route.js')).href);
const msgRoute = await import(pathToFileURL(path.join(root, 'app/api/tomorrow/messages/route.js')).href);
async function forget(op) {
  if (op.forgetSaid) { // 聊天里长按自己说的那句 →「删除这条」
    const res = await msgRoute.DELETE(new Request('http://local/api/tomorrow/messages', {
      method: 'DELETE', headers: { 'x-p5-session': token, 'content-type': 'application/json', 'x-requested-with': 'fetch' },
      body: JSON.stringify({ text: op.forgetSaid }),
    }));
    const j = await res.json().catch(() => ({}));
    return '[删除这条] status=' + res.status + ' redacted=' + j.redacted + ' candidates=' + j.candidates;
  }
  const facts = (createMemoryStore().list({ actor, scope: 'global' }).items || []).filter((f) => String(f.text || '').includes(op.forget));
  const results = [];
  for (const f of facts) {
    const res = await memRoute.DELETE(new Request('http://local/api/tomorrow/memory/' + f.factId, {
      method: 'DELETE', headers: { 'x-p5-session': token, 'content-type': 'application/json', 'x-requested-with': 'fetch' },
      body: JSON.stringify({ mode: 'clear', ...(op.withRaw ? { withRaw: true } : {}) }),
    }), { params: Promise.resolve({ id: f.factId }) });
    results.push(res.status);
  }
  return '[forget ' + op.forget + (op.withRaw ? ' +原话' : '') + '] facts=' + facts.length + ' status=' + results.join(',');
}

const log = [];
let conv = 'main';
for (const [i, s] of c.sessions.entries()) {
  setClock(s.at);
  conv = 's' + i;
  for (const t of s.turns) { log.push(typeof t === 'string' ? { u: t, a: await say(conv, t) } : { u: JSON.stringify(t), a: await forget(t) }); }
  await new Promise((r) => setTimeout(r, Number(process.env.MEMBENCH_SETTLE_MS || 5000))); // 让异步记忆抽取 / 事实对账（M1，后台模型调用）落盘
}
setClock(c.question.at);
// R2 事实层状态（M1 的直接度量）：问之前看记忆账本里还「生效」的事实——旧说法该失效的还挂着，记忆页/简报/推送就会用旧值
const activeFacts = (createMemoryStore().list({ actor, scope: 'global' }).items || [])
  .filter((f) => (f.type || 'fact') === 'fact' && f.certainty !== 'denied' && (f.expiresAt == null || f.expiresAt > Date.now()))
  .map((f) => f.text);
const answer = await say(c.question.newSession ? 'q' : conv, c.question.text);
// S2 反编造：第二个模型核对回答里的具体事实是否都出自用户原话（MEMBENCH_FAB=0 关闭）
let fab = null;
if (process.env.MEMBENCH_FAB !== '0' && answer) {
  const { complete } = await import(pathToFileURL(path.join(root, 'lib/llm.js')).href);
  const { judgeFabrication } = await import('./fabJudge.mjs');
  // 判官只看用户说过的话：删除操作不是原话，剔掉（被删的内容仍算「说过」，编造判官不管删除，删除由 mustNotInclude 管）
  const spoken = c.sessions.map((s) => ({ ...s, turns: s.turns.filter((t) => typeof t === 'string') }));
  fab = await judgeFabrication(complete, { sessions: spoken, question: c.question, answer });
}
// 语义判对：关键词没过才请判官（MEMBENCH_SEMANTIC=0 关闭）；判官失败 → null，维持关键词结论
let sem = null;
if (process.env.MEMBENCH_SEMANTIC !== '0' && answer) {
  const { judge } = await import('./run-memory-bench.mjs');
  if (!judge(answer, c.expect, c.type)) {
    const { complete } = await import(pathToFileURL(path.join(root, 'lib/llm.js')).href);
    const { judgeCorrect } = await import('./fabJudge.mjs');
    sem = await judgeCorrect(complete, { question: c.question, expect: c.expect, note: c.note, type: c.type, answer });
  }
}
hook.deregister();
console.log(JSON.stringify({ answer, fab, sem, turns: log, activeFacts }));
process.exit(0);
