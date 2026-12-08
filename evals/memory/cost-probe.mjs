// 每轮成本/延迟/缓存命中探针（cc 2026-12-08，总问题清单 D2；记忆 v2.1 §8.5 第 4 条「先量再定全量档」）。
// 用法：node evals/memory/cost-probe.mjs <原话句数N> [轮数=6]
//   在一个全新数据目录里先铺 N 句别的会话的日常原话（同干草堆），再在新会话里连说若干轮，
//   每轮记录：provider 回报的 prompt_tokens / 缓存命中 token、首字延迟、整轮耗时，以及本轮 system 段字数。
// 走真实聊天路由（app/api/chat/route.js POST，真 DeepSeek），开 TOMORROW_PROMPT_PREFIX_CACHE=1 拿 prompt.cache 观察事件。
// 输出：stdout 最后一行 JSON { n, episodeChars, rounds:[...] }。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const n = Number(process.argv[2] || 0);
const rounds = Number(process.argv[3] || 6);
const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'costprobe-'));
const actor = 'costprobe-owner';
Object.assign(process.env, {
  TZ: 'Asia/Shanghai', STORE_BACKEND: 'json', STORE_DATA_DIR: path.join(dir, 'store'), LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'), TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_STATE_PATH: path.join(dir, 'state.json'), P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_DEMO_ACTOR: actor, P5_SESSION_SECRET: 'costprobe', TOMORROW_DEMO_SESSION: '1', SCHEDULER_ENABLED: '0',
  REAL_MODEL_ENABLED: '1', TOMORROW_EXTRACT_MODEL: '0', TOMORROW_PROMPT_PREFIX_CACHE: '1',
});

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

const { issueSession } = await import(pathToFileURL(path.join(root, 'server/p5/auth.js')).href);
const { POST } = await import(pathToFileURL(path.join(root, 'app/api/chat/route.js')).href);
const { createMessageStore } = await import(pathToFileURL(path.join(root, 'server/tomorrow/messageStore.js')).href);
const token = issueSession(actor);

let episodeChars = 0;
if (n > 0) {
  const { haystackPlan } = await import(pathToFileURL(path.join(root, 'evals/memory/haystack.mjs')).href);
  const store = createMessageStore();
  const plan = haystackPlan(n, Date.now(), { seed: 11 });
  const item = (h, i, role) => ({ id: (role === 'user' ? 'hu' : 'ha') + i, role, text: role === 'user' ? h.text : '嗯，听起来是。', ts: new Date(h.at).toISOString(), ...(role === 'user' ? {} : { mode: 'real' }) });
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
  episodeChars = plan.reduce((s, h) => s + h.text.length, 0);
}

const LINES = ['今天有点累，下午开了三个会', '晚上想吃点清淡的，有什么建议', '我最近在练早起，六点半起床', '周末想去爬山，天气怎么样不知道',
  '帮我想想怎么跟同事说项目延期的事', '对了我上次说的那家面馆你还记得吗', '明天早上提醒我带伞', '算了不用提醒了'];
let k = 0;
async function say(text) {
  const t0 = performance.now();
  const res = await POST(new Request('http://local/api/chat', {
    method: 'POST', headers: { 'x-p5-session': token, 'content-type': 'application/json', 'x-requested-with': 'fetch' },
    body: JSON.stringify({ text, conversationId: 'probe', turnId: 'p' + (++k) }),
  }));
  // 流式读，记首字时间
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = ''; let first = null; const events = [];
  for (;;) {
    const { value, done } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      const [t, d] = chunk.split('\n'); const name = t.slice(7);
      let data = null; try { data = JSON.parse(d.slice(6)); } catch {}
      if (name === 'message.delta' && first === null) first = performance.now() - t0;
      events.push([name, data]);
    }
  }
  const caches = events.filter(([e]) => e === 'prompt.cache').map(([, d]) => d);
  const sum = (f) => caches.reduce((s, c) => s + (Number(c[f]) || 0), 0);
  return { text, ttftMs: first === null ? null : Math.round(first), totalMs: Math.round(performance.now() - t0), calls: caches.length,
    promptTokens: sum('promptTokens'), hitTokens: sum('hitTokens'), missTokens: sum('missTokens'),
    prefixMessages: caches[0]?.prefixMessages ?? null, tools: events.filter(([e]) => e === 'tool.called' || e === 'tool.call').length };
}

const out = [];
for (let r = 0; r < rounds; r++) {
  const row = await say(LINES[r % LINES.length]);
  out.push(row);
  console.error(JSON.stringify(row));
}
hook.deregister();
console.log(JSON.stringify({ n, episodeChars, rounds: out }));
process.exit(0);
