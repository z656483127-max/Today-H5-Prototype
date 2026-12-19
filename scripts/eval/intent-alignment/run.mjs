#!/usr/bin/env node
// 意图对齐多轮评测 · 执行器。每段对话起一个干净的服务（全新 STORE_DATA_DIR），走真实 HTTP /api/chat（SSE），
// 每轮前后对状态做快照（任务/日程/例程/后台任务/产物/记忆/待确认候选），由快照差得出这一轮的真实写操作。
// 只读评测：不改任何行为代码、不碰 runtime-switches.json；TOMORROW_SEMANTIC_JUDGE 强制不设（影子关）。
//
// 前置：已 `npm run build`（用 next start，build 产物 = 被测版本）。
// 用法：
//   node scripts/eval/intent-alignment/run.mjs --out <raw.jsonl> [--only A01,B02] [--port 3999] [--profile prod-like]
// 真实模型需要 DEEPSEEK_API_KEY（本地云端环境走代理注入时用占位值）。
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : '1']] : acc), []));
const PORT = Number(args.port || 3999);
const BASE = 'http://127.0.0.1:' + PORT;
const OUT = path.resolve(args.out || path.join(os.tmpdir(), 'intent-alignment-raw.jsonl'));
const DIALOGS = JSON.parse(fs.readFileSync(path.resolve(args.dialogs || path.join(ROOT, 'scripts/eval/intent-alignment/dialogs.v1.json')), 'utf8'));
const ONLY = args.only ? new Set(String(args.only).split(',')) : null;
const SECRET = 'intent-alignment-local';

// 被测配置：生产运行态开关清单 + Lead 提供的生产专有 env（不含任何密钥）。
// 不设 TOMORROW_SEMANTIC_JUDGE（影子关）；鉴权关、单 owner 沙箱；速率/日预算放开只为让评测跑完。
export const PROFILES = {
  'prod-like': {
    TOMORROW_CHAT_NATIVE_STREAM: '1', TOMORROW_CHAT_LONG_TASK_CONTEXT: '1', TOMORROW_CHAT_RULE_CLARIFICATIONS: '1',
    DEEPSEEK_MODEL: 'deepseek-chat', DEEPSEEK_CHAT_MODEL: 'deepseek-flash', DEEPSEEK_THINKING: '1', DEEPSEEK_REASONING_EFFORT: 'high',
    REAL_MODEL_ENABLED: '1', TOMORROW_EXTRACT_MODEL: '1',
  },
};
const switches = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/ops/runtime-switches.json'), 'utf8')).switches;
const profileName = args.profile || 'prod-like';
const profile = PROFILES[profileName];
if (!profile) throw new Error('unknown profile ' + profileName);

function serverEnv(dataDir) {
  const env = { ...process.env, ...switches, ...profile,
    TOMORROW_AUTHN_ENABLED: '0', P5_SESSION_SECRET: SECRET, STORE_BACKEND: 'sqlite', STORE_DATA_DIR: dataDir,
    TOMORROW_CHAT_RATE_MAX: '1000', TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '0', PORT: String(PORT), NEXT_TELEMETRY_DISABLED: '1' };
  delete env.TOMORROW_SEMANTIC_JUDGE;
  for (const k of Object.keys(env)) if (/^TOMORROW_.*_PATH$/.test(k)) delete env[k]; // 路径一律落在本段对话的数据目录
  return env;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let TOKEN = '';

async function startServer(dataDir) {
  const child = spawn(process.execPath, [path.join(ROOT, 'node_modules/next/dist/bin/next'), 'start', '-p', String(PORT)], { cwd: ROOT, env: serverEnv(dataDir), stdio: ['ignore', 'pipe', 'pipe'] });
  const log = [];
  child.stdout.on('data', (b) => log.push(String(b)));
  child.stderr.on('data', (b) => log.push(String(b)));
  const t0 = Date.now();
  while (Date.now() - t0 < 90_000) {
    try { const r = await fetch(BASE + '/api/tomorrow/tasks', { headers: { 'x-p5-session': TOKEN } }); if (r.status === 200) return { child, log }; } catch { /* not up */ }
    await sleep(500);
  }
  child.kill('SIGKILL');
  throw new Error('server not ready: ' + log.join('').slice(-800));
}
async function stopServer(child) {
  child.kill('SIGTERM');
  for (let i = 0; i < 40 && child.exitCode === null; i++) await sleep(100);
  if (child.exitCode === null) child.kill('SIGKILL');
  await sleep(300);
}

async function getJson(p) {
  const r = await fetch(BASE + p, { headers: { 'x-p5-session': TOKEN } });
  try { return await r.json(); } catch { return null; }
}
const itemsOf = (j) => (j && Array.isArray(j.items) ? j.items : []);

async function snapshot() {
  const [tasks, events, routines, agents, artifacts, memory, extract] = await Promise.all([
    getJson('/api/tomorrow/tasks'), getJson('/api/tomorrow/events'), getJson('/api/tomorrow/routines'), getJson('/api/tomorrow/agent-tasks'),
    getJson('/api/tomorrow/artifacts'), getJson('/api/tomorrow/memory?scope=global'), getJson('/api/tomorrow/extract'),
  ]);
  const { isOpenTask } = await import(pathToFileURL(path.join(ROOT, 'server/tomorrow/taskOpen.js')).href);
  const map = (list, sig) => new Map(list.map((x) => [String(x.id || x.taskId || x.hash || x.factId), sig(x)]));
  return {
    task: map(itemsOf(tasks), (t) => ({ open: isOpenTask(t), sig: JSON.stringify([t.name || t.title, t.dueAt, t.duePrecision, t.description]), name: t.name || t.title })),
    event: map(itemsOf(events), (e) => ({ sig: JSON.stringify([e.title, e.start, e.reminders, e.repeat]), title: e.title })),
    routine: map(itemsOf(routines), (r) => ({ sig: JSON.stringify([r.title, r.schedule, r.enabled]), title: r.title })),
    agent: map(itemsOf(agents), (a) => ({ sig: JSON.stringify([a.name, a.kind]) })),
    artifact: map(itemsOf(artifacts), (a) => ({ sig: JSON.stringify([a.title]) })),
    memory: map(itemsOf(memory), (m) => ({ sig: JSON.stringify([m.text, m.status, m.supersededBy || null]) })),
    cand: map(itemsOf(extract), (c) => ({ sig: JSON.stringify([c.text]) })),
  };
}

function diffOps(before, after) {
  const ops = [];
  for (const kind of ['task', 'event', 'routine', 'agent', 'artifact', 'memory']) {
    const a = before[kind]; const b = after[kind];
    for (const [id, v] of b) {
      if (!a.has(id)) { ops.push(kind + ':add'); continue; }
      const old = a.get(id);
      if (kind === 'task' && old.open && !v.open) ops.push('task:close');
      else if (old.sig !== v.sig) ops.push(kind + ':mod');
    }
    for (const id of a.keys()) if (!b.has(id)) ops.push(kind + ':del');
  }
  for (const id of after.cand.keys()) if (!before.cand.has(id)) ops.push('memory:cand');
  return ops;
}

// 记忆写入在回复落盘之后异步进行（抽取最长约 30 秒）：回复结束后轮询到记忆/待确认数连续两次不变（且至少等 3 秒），
// 最多等 SETTLE_MAX_MS，再拍快照；否则本轮的记忆写入会被算到下一轮或漏记（v1 基线的局限之一）。
const SETTLE_MAX_MS = Number(args.settle || 15000);
async function settledSnapshot() {
  const t0 = Date.now();
  let prev = await snapshot();
  const sig = (x) => x.memory.size + '/' + x.cand.size + '/' + [...x.memory.values()].map((v) => v.sig).join('|');
  await sleep(1500);
  for (;;) {
    const cur = await snapshot();
    if (sig(cur) === sig(prev) && Date.now() - t0 >= 3000) return cur;
    if (Date.now() - t0 >= SETTLE_MAX_MS) return cur;
    prev = cur;
    await sleep(1500);
  }
}

const counts = (s) => ({ activeEvents: s.event.size, openTasks: [...s.task.values()].filter((t) => t.open).length, committedMemory: s.memory.size });

async function chat(text, conversationId) {
  const t0 = Date.now();
  const r = await fetch(BASE + '/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-p5-session': TOKEN, origin: BASE },
    body: JSON.stringify({ text, conversationId }),
  });
  if (!r.ok || !r.body) return { error: 'HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200), ms: Date.now() - t0 };
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = ''; let reply = ''; let mode = null; let current = null; const events = []; let asked = false; let failed = null; let artifact = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (line.startsWith('event:')) { current = line.slice(6).trim(); events.push(current); continue; }
      if (!line.startsWith('data:')) continue;
      let d; try { d = JSON.parse(line.slice(5)); } catch { continue; }
      if (current === 'message.delta') reply += d.delta || d.text || '';
      if (current === 'turn.completed') mode = d.mode || mode;
      if (current === 'clarify.asks') asked = true;
      if (current === 'artifact.created') artifact = true;
      if (current === 'turn.failed') failed = (d.code || '') + ' ' + (d.message || '');
    }
  }
  return { reply, mode, events: [...new Set(events)], asked, artifact, error: failed, ms: Date.now() - t0 };
}

async function deleteEventByTitle(title) {
  // Phase 1.5B：日程 DELETE 强制 expectedVersion（CAS）。列表只用于按标题定位；版本必须从单条 GET 取当前权威值。
  const list = itemsOf(await getJson('/api/tomorrow/events?limit=500'));
  const hit = list.find((e) => e.title === title || String(e.title || '').includes(title));
  if (!hit) return { ok: false, error: 'event not found: ' + title };
  const itemPath = '/api/tomorrow/events/' + encodeURIComponent(hit.id);
  const fresh = await getJson(itemPath);
  const version = Number(fresh && fresh.event && fresh.event.version);
  if (!Number.isSafeInteger(version) || version < 1) {
    return { ok: false, status: 0, error: 'event version unavailable: ' + title + (fresh && fresh.code ? ' (' + fresh.code + ')' : '') };
  }
  const r = await fetch(BASE + itemPath + '?expectedVersion=' + encodeURIComponent(String(version)), {
    method: 'DELETE',
    headers: { 'x-p5-session': TOKEN, origin: BASE },
  });
  if (r.ok) return { ok: true, status: r.status };
  const result = { ok: false, status: r.status };
  try {
    const body = await r.json();
    if (body && body.code) result.code = body.code;
    if (body && body.message) result.error = body.message;
  } catch { /* 非 JSON 错误响应：仅保留 status */ }
  return result;
}

// ── 验收步骤（收敛 T8）：api 删除记忆、check 断言存储状态 ──────────────────────────────
async function deleteMemoryMatching(pattern) {
  const re = new RegExp(pattern, 'u');
  const hit = itemsOf(await getJson('/api/tomorrow/memory?scope=global')).find((m) => re.test(String(m.text || '')));
  if (!hit) return { ok: false, error: 'memory not found: ' + pattern };
  const id = hit.factId || hit.id;
  const r = await fetch(BASE + '/api/tomorrow/memory/' + encodeURIComponent(id), {
    method: 'DELETE', headers: { 'x-p5-session': TOKEN, origin: BASE, 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'clear' }),
  });
  return r.ok ? { ok: true, status: r.status } : { ok: false, status: r.status };
}
let OPEN_TASK = null;
const CHECK_SOURCES = {
  memory: ['/api/tomorrow/memory?scope=global', (x) => x.text],
  pending: ['/api/tomorrow/extract', (x) => x.text],
  events: ['/api/tomorrow/events', (x) => x.title + ' ' + x.start],
  tasks: ['/api/tomorrow/tasks', (x) => (x.name || x.title) + ' ' + (x.status || '') + ' ' + (x.disposition || '')],
  openTasks: ['/api/tomorrow/tasks', (x) => (x.name || x.title), (x) => OPEN_TASK(x)],
  routines: ['/api/tomorrow/routines', (x) => x.title + ' ' + JSON.stringify(x.schedule) + ' ' + x.enabled],
  artifacts: ['/api/tomorrow/artifacts', (x) => x.title || x.filename],
  notifications: ['/api/tomorrow/views/inbox', (x) => (x.title || x.text || '') + ' ' + (x.kind || '')],
};
// { type:'check', what, match?: '正则', count?: n | min?: n | max?: n }：按 match 过滤后计数比对
async function runCheck(step) {
  const src = CHECK_SOURCES[step.what];
  if (!src) return { pass: false, detail: 'unknown check ' + step.what };
  if (!OPEN_TASK) OPEN_TASK = (await import(pathToFileURL(path.join(ROOT, 'server/tomorrow/taskOpen.js')).href)).isOpenTask;
  const list = itemsOf(await getJson(src[0])).filter((x) => !src[2] || src[2](x));
  const re = step.match ? new RegExp(step.match, 'u') : null;
  const n = list.filter((x) => !re || re.test(String(src[1](x) || ''))).length;
  const pass = (step.count === undefined || n === step.count) && (step.min === undefined || n >= step.min) && (step.max === undefined || n <= step.max);
  return { pass, n, detail: step.what + (step.match ? '~/' + step.match + '/' : '') + ' = ' + n };
}

async function runDialog(d, write) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ia-' + d.id + '-'));
  const { child, log } = await startServer(dataDir);
  const conv = 'eval-' + d.id.toLowerCase();
  let turnNo = 0;
  let setupFailed = false;
  try {
    for (let s = 0; s < d.steps.length; s++) {
      const step = d.steps[s];
      if (step.type === 'wait') { await sleep(step.ms); write({ dialog: d.id, step: s, type: 'wait', ms: step.ms }); continue; }
      if (step.type === 'check') {
        const res = await runCheck(step);
        write({ dialog: d.id, step: s, type: 'check', what: step.what, match: step.match || null, pass: res.pass, n: res.n, detail: res.detail });
        continue;
      }
      if (step.type === 'api') {
        const before = await snapshot();
        const res = step.op === 'deleteEvent' ? await deleteEventByTitle(step.title)
          : step.op === 'deleteMemory' ? await deleteMemoryMatching(step.match)
          : { ok: false, error: 'unknown api op' };
        const after = await snapshot();
        if (!res.ok) setupFailed = true;
        write({ dialog: d.id, step: s, type: 'api', op: step.op, result: res, ops: diffOps(before, after), state: counts(after), setupFailed: !res.ok });
        continue;
      }
      const before = await snapshot();
      // step.conversation：换一个新对话发这句（验跨对话记忆：只能靠长期记忆，不能靠本对话历史）
      const out = await chat(step.user, step.conversation ? conv + '-' + step.conversation : conv);
      const after = await settledSnapshot();
      const ops = diffOps(before, after);
      if (out.artifact && !ops.includes('artifact:add')) ops.push('artifact:add');
      const rec = { dialog: d.id, category: d.category, step: s, type: step.type, user: step.user, reply: out.reply, mode: out.mode, events: out.events,
        asked: out.asked, ops, state: counts(after), ms: out.ms, ...(out.error ? { error: out.error } : {}) };
      if (step.type === 'setup') {
        const ok = (step.require || []).every((req) => ops.some((op) => String(req).split('|').includes(op)));
        if (!ok) setupFailed = true;
        rec.setupFailed = !ok;
      } else {
        turnNo += 1;
        rec.turn = turnNo;
        rec.setupFailedBefore = setupFailed;
      }
      write(rec);
    }
  } finally {
    await stopServer(child);
    // --server-log <dir>：把本段对话的服务端输出存下来排查（只含本地合成对话的日志，不含密钥）
    if (args['server-log']) { try { fs.mkdirSync(args['server-log'], { recursive: true }); fs.writeFileSync(path.join(args['server-log'], d.id + '.log'), log.join('')); } catch { /* ignore */ } }
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

async function main() {
  const { issueSession } = await import(pathToFileURL(path.join(ROOT, 'server/p5/auth.js')).href);
  TOKEN = issueSession('demo-operator', { secret: SECRET, ttlMs: 24 * 3600e3 });
  const sha = execSync('git rev-parse HEAD', { cwd: ROOT }).toString().trim();
  const meta = { type: 'meta', startedAt: new Date().toISOString(), build: sha, dialogsVersion: DIALOGS.version, profile: profileName,
    model: { chat: profile.DEEPSEEK_CHAT_MODEL, base: profile.DEEPSEEK_MODEL, thinking: profile.DEEPSEEK_THINKING === '1', effort: profile.DEEPSEEK_REASONING_EFFORT },
    switches: { source: 'scripts/ops/runtime-switches.json', count: Object.keys(switches).length, profile: Object.keys(profile) }, semanticJudge: 'unset(off)' };
  fs.writeFileSync(OUT, JSON.stringify(meta) + '\n');
  const write = (rec) => { fs.appendFileSync(OUT, JSON.stringify(rec) + '\n'); if (rec.type === 'turn' || rec.type === 'setup') console.log(rec.dialog, rec.type, rec.turn || '', '|', rec.user, '→', String(rec.reply || rec.error || '').replace(/\n/g, ' / ').slice(0, 90), '|', (rec.ops || []).join(',')); };
  for (const d of DIALOGS.dialogs) {
    if (ONLY && !ONLY.has(d.id)) continue;
    try { await runDialog(d, write); }
    catch (e) { write({ dialog: d.id, type: 'dialog_error', error: String(e && e.message || e).slice(0, 500) }); console.log(d.id, 'ERROR', e && e.message); }
  }
  fs.appendFileSync(OUT, JSON.stringify({ type: 'end', finishedAt: new Date().toISOString() }) + '\n');
}
main().catch((e) => { console.error(e); process.exit(1); });
