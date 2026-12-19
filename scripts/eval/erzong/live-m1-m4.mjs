// 二总融合 M1–M4 真机闭环检查（2026-12-19，docs/erzong/SPEC-01）：
// 起一个带节拍器的真实服务（server.js，临时数据目录、鉴权关、单 owner 沙箱），四个开关全开，按用户视角走一遍：
//   1. 聊天里让它记住一件家里的事（工作集「身份关系/最近24小时」能拿到）；
//   2. 「20秒后提醒我…」建提醒（回执 + 日程里真有）；
//   3. 到点后铃铛里有这条提醒，且主控结果已挂上（SAY 补一句 / PASS / FALLBACK 三选一，模板原文不变）；
//   4. 再建一条后立刻删掉，到点后铃铛里不出现、主控没被问（删了的不说）；
//   5. 数据目录里有「轮次快照：」记录，且不含原话。
// 用法：npm run build 后
//   DEEPSEEK_API_KEY=… node scripts/eval/erzong/live-m1-m4.mjs [--port 3830] [--out result.json]
// 不读写生产数据；结束后删除临时目录。只打印检查结果与模型补的那一句（合成数据）。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
const PORT = Number(args.port || 3830);
const BASE = 'http://127.0.0.1:' + PORT;
const SECRET = 'erzong-live-local';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { issueSession } = await import(pathToFileURL(path.join(ROOT, 'server/p5/auth.js')).href);
const TOKEN = issueSession('demo-operator', { secret: SECRET, ttlMs: 3600e3 });
const H = { 'x-p5-session': TOKEN, origin: BASE };

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erzong-live-'));
const env = {
  ...process.env,
  TOMORROW_AUTHN_ENABLED: '0', P5_SESSION_SECRET: SECRET, STORE_BACKEND: 'sqlite', STORE_DATA_DIR: dataDir, PORT: String(PORT),
  TOMORROW_CHAT_RATE_MAX: '1000', TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '0', NEXT_TELEMETRY_DISABLED: '1',
  REAL_MODEL_ENABLED: '1', DEEPSEEK_MODEL: 'deepseek-chat', DEEPSEEK_CHAT_MODEL: 'deepseek-flash',
  TOMORROW_WORK_DELIVERY_TICK: '1', TOMORROW_MEMORY_AUTO_COMMIT: '1',
  TOMORROW_LAYERED_PROMPT: '1', TOMORROW_WORKING_SET: '1', TOMORROW_TURN_SNAPSHOT: '1', TOMORROW_REMINDER_VOICE: '1',
};
for (const k of Object.keys(env)) if (/^TOMORROW_.*_PATH$/.test(k)) delete env[k];
delete env.TOMORROW_SEMANTIC_JUDGE;

const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
const log = [];
child.stdout.on('data', (b) => log.push(String(b)));
child.stderr.on('data', (b) => log.push(String(b)));

async function getJson(p) { const r = await fetch(BASE + p, { headers: H }); try { return await r.json(); } catch { return null; } }
async function chat(text) {
  const r = await fetch(BASE + '/api/chat', { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ text, conversationId: 'main' }) });
  const body = await r.text();
  let reply = ''; let cur = '';
  for (const line of body.split('\n')) {
    if (line.startsWith('event:')) cur = line.slice(6).trim();
    else if (line.startsWith('data:') && cur === 'message.delta') { try { const d = JSON.parse(line.slice(5)); reply += d.delta || ''; } catch { /* skip */ } }
  }
  return { status: r.status, reply };
}
const checks = [];
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' | ' + detail : '')); };

try {
  const t0 = Date.now();
  for (;;) {
    try { const r = await fetch(BASE + '/api/tomorrow/tasks', { headers: H }); if (r.status === 200) break; } catch { /* not up */ }
    if (Date.now() - t0 > 90000) throw new Error('server not ready: ' + log.join('').slice(-600));
    await sleep(500);
  }
  const c1 = await chat('记住：我女儿叫小满，在上二年级');
  check('1 记住家里人：正常回复', c1.status === 200 && c1.reply.length > 0);
  const c1b = await chat('帮我记个待办：给小满带游泳包');
  const tasks = ((await getJson('/api/tomorrow/tasks')) || {}).items || [];
  check('1b 待办已建（工作集「待办待确认」能拿到）', c1b.status === 200 && tasks.some((t) => /游泳包/.test(t.name || t.title || '')), (c1b.reply || '').slice(0, 50));
  await sleep(4000);
  const c2 = await chat('20秒后提醒我接小满放学');
  const ev = ((await getJson('/api/tomorrow/events?limit=50')) || {}).items || [];
  const rent = ev.find((e) => /小满/.test(e.title || ''));
  check('2 建提醒：回执 + 日程里真有', c2.status === 200 && /提醒/.test(c2.reply) && !!rent, (c2.reply || '').slice(0, 60));
  const c3 = await chat('20秒后提醒我开会');
  const ev2 = ((await getJson('/api/tomorrow/events?limit=50')) || {}).items || [];
  const meet = ev2.find((e) => /开会/.test(e.title || ''));
  if (meet) {
    const fresh = await getJson('/api/tomorrow/events/' + encodeURIComponent(meet.id));
    const v = fresh && fresh.event && fresh.event.version;
    const del = await fetch(BASE + '/api/tomorrow/events/' + encodeURIComponent(meet.id) + '?expectedVersion=' + v, { method: 'DELETE', headers: H });
    check('4a 第二条提醒已删除', del.ok, String(del.status));
  } else check('4a 第二条提醒已删除', false, 'not created: ' + (c3.reply || '').slice(0, 60));
  let item = null;
  const tw = Date.now();
  while (Date.now() - tw < 70000) {
    const n = (await getJson('/api/tomorrow/notifications?limit=20')) || {};
    item = (n.items || []).find((x) => /小满/.test(x.title || '') && x.voice);
    if (item) break;
    await sleep(2000);
  }
  check('3a 到点后铃铛里有接小满提醒且主控已给结果', !!item, item ? item.voice.decision + (item.voice.say ? '：' + item.voice.say : '') + (item.voice.reason ? '（' + item.voice.reason + '）' : '') : '');
  if (process.env.LIVE_DEBUG === '1') { const m = (await getJson('/api/tomorrow/memory?scope=global')) || {}; console.log('DEBUG memory', JSON.stringify((m.items || []).map((x) => x.text)), 'why', item && item.voice && item.voice.why, 'owner', item && item.owner); }
  check('3b 模板原文不变', !!item && /小满/.test(item.text || ''), item ? item.text : '');
  check('3c 主控结果合规（SAY≤40字或 PASS/FALLBACK）', !!item && (['PASS', 'FALLBACK'].includes(item.voice.decision) || (item.voice.decision === 'SAY' && item.voice.say.length <= 40)));
  const all = ((await getJson('/api/tomorrow/notifications?limit=50')) || {}).items || [];
  check('4b 删了的提醒不进铃铛、不问主控', !all.some((x) => /开会/.test(x.title || '')));
  const files = fs.readdirSync(dataDir).filter((f) => /\.sqlite/.test(f)).map((f) => fs.readFileSync(path.join(dataDir, f)));
  const blob = Buffer.concat(files);
  // 每条快照：从前缀后的 { 起，逐个 } 试解析，取第一段合法 JSON（数据库页里前后是别的记录）
  const rows = []; const parsed = [];
  for (const part of blob.toString('utf8').split('轮次快照：').slice(1)) {
    for (let i = part.indexOf('}'); i > 0 && i < 4000; i = part.indexOf('}', i + 1)) {
      try { const obj = JSON.parse(part.slice(0, i + 1)); if (obj && obj.v === 'turn-v1') { rows.push(part.slice(0, i + 1)); parsed.push(obj); } break; } catch { /* keep extending */ }
    }
  }
  check('5a 有轮次快照记录（含分层版本与工作集哈希）', parsed.length > 0 && parsed.some((x) => x.prompt && x.prompt.version === 'layers-v1' && x.prompt.workingSet && x.prompt.workingSet.hash), 'count=' + parsed.length);
  check('5b 快照不含原话', parsed.length > 0 && !rows.some((r) => /小满|游泳|放学|开会/.test(r)));
} catch (error) {
  check('run', false, String(error && error.message || error).slice(0, 300));
} finally {
  if (process.env.LIVE_DEBUG === '1') console.log(log.join('').split('\n').filter((l) => /主控/.test(l)).join('\n'));
  child.kill('SIGTERM');
  await sleep(800);
  if (child.exitCode === null) child.kill('SIGKILL');
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
}
const result = { at: new Date().toISOString(), passed: checks.filter((c) => c.ok).length, total: checks.length, checks };
if (args.out) fs.writeFileSync(args.out, JSON.stringify(result, null, 2) + '\n');
console.log(result.passed + '/' + result.total);
process.exit(result.passed === result.total ? 0 : 1);
