// chat-tool-loop.test.mjs —— 第二批 ④：工具回填多轮循环（max_turns + 回填重跑 + warn/hard 护栏）
// 基线：master 4362207。本文件只写断言，产品改动仅在 server/tomorrow/chat/reply.js。
// 用途：冻结「聊天核心循环化」的生产行为——真实 Next 路由 + 真实 SSE + 真实消息/任务存储，
//   只把模型 HTTP（globalThis.fetch）替换为脚本化替身（open-meteo 天气源同样由替身拦截，不出网）。
//   循环能力由 TOMORROW_CHAT_TOOL_LOOP='1' 开启（默认关闭 = 冻结单次 follow-up 行为零回退，
//   见 T6 反例）；max_turns 默认 3、hard 硬停默认开（fail-closed）。
// 验收对齐（本批任务书）：
//   ① 工具结果回填重跑（T1/T8）：runTools 结果回填 messages → 模型再决策一轮；
//   ② max_turns≈3 上限（T2/T4）：超限硬停，不执行第 4 轮、不无限循环；
//   ③ 护栏 warn（T3）/hard（T2；T4 降级仅改记录等级，机械封顶不可关）；
//   ④ 多步工具链解锁（T1）：查天气 → 建提醒 两轮工具调用成功且任务真落库；
//   ⑤ SSE 每轮事件序列清晰（T1）：loop.round 标记每轮边界，既有事件字段集与相对顺序不动；
//   ⑥ 预算多轮预占（T7）：回填后重新过 inputBudget，超限显式失败不静默截断；
//   ⑦ billing 多轮预占（T5）：同一预约内每轮决策映射唯一 phase，不重复派发、不绕过记账。
// 运行（仓库根）：node --test server/tomorrow/chat-tool-loop.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-tool-loop-'));
const owner = 'chat-tool-loop-owner';
const MODEL_BASE = 'https://provider.invalid/chat/completions';
const WEATHER_URL = 'https://api.open-meteo.com/v1/forecast';

Object.assign(process.env, {
  TOMORROW_CHAT_CONTEXT_WINDOW: '16000', // S1 扩容后默认 200k；T7 验"回填超预算显式失败"，钉小窗口（cc 2026-12-07）
  STORE_BACKEND: 'json', STORE_DATA_DIR: path.join(dir, 'store'), LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_STATE_PATH: path.join(dir, 'state.json'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_DEMO_ACTOR: owner, P5_SESSION_SECRET: 'chat-tool-loop-secret', TOMORROW_DEMO_SESSION: '1',
  SCHEDULER_ENABLED: '0', REAL_MODEL_ENABLED: '1', TOMORROW_EXTRACT_MODEL: '0',
  DEEPSEEK_BASE_URL: 'https://provider.invalid', DEEPSEEK_API_KEY: 'sk-tool-loop-stub',
  TOMORROW_CHAT_TOOL_LOOP: '1',
  // 天气工具门禁：开启后 getWeather 会 fetch open-meteo——同样由替身拦截并返回固定夹具，不出网。
  REAL_OBSERVATION_ENABLED: '1',
});
// 显式关掉会改变事件集合/外部调用的旁路能力，保证本文件基线可复现。
delete process.env.TOMORROW_AUTHN_ENABLED;
delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
delete process.env.TOMORROW_BILLING_ENABLED;
for (const d of [process.env.STORE_DATA_DIR, process.env.LEGACY_STORE_DIR]) {
  try { fs.mkdirSync(d, { recursive: true }); } catch (_) { /* ignore */ }
}

const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/server') {
      return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      for (const candidate of [base, base + '.js', path.join(base, 'index.js')]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return next(specifier, context);
  },
});
after(() => {
  try { hook.deregister(); } catch (_) { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

const { issueSession } = await import('../p5/auth.js');
const { POST } = await import('../../app/api/chat/route.js');
const { createMessageStore } = await import('./messageStore.js');
const { storeForOwner } = await import('./application/persistence.js');
const { billingRemaining, usageSummary } = await import('./usageLedger.js');
const { toolLoopPolicy, loopRoundDispatch, buildToolBackfill } = await import('./chat/reply.js');

const token = issueSession(owner);
assert.equal(typeof token, 'string', '夹具：P5_SESSION_SECRET 已配置，issueSession 必须能签发会话');

// ---------------- 通用助手（失败时给「待接线」人话，不得只是 JSON/语法噪音） ----------------
const preview = (value, max = 500) => {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > max ? text.slice(0, max) + '…' : text;
  } catch (_) { return String(value); }
};
const firstLine = (error) => String((error && error.message) || error).split('\n')[0].slice(0, 300);

// SSE 解析：冻结格式 `event: <name>\ndata: <json>\n\n`（data 中的换行由 JSON.stringify 转义，必为单行）。
function parseSse(raw) {
  const events = [];
  for (const chunk of String(raw).split('\n\n')) {
    if (!chunk.trim()) continue;
    const lines = chunk.split('\n');
    const eventLine = lines.find((line) => line.startsWith('event: '));
    const dataLine = lines.find((line) => line.startsWith('data: '));
    let data;
    try {
      data = dataLine === undefined ? undefined : JSON.parse(dataLine.slice('data: '.length));
    } catch (error) {
      assert.fail('❌ SSE 数据行不是合法 JSON（既有分块契约被破坏）：' + firstLine(error) + '；块=' + preview(chunk));
    }
    events.push({ chunk, event: eventLine === undefined ? null : eventLine.slice('event: '.length), data });
  }
  return events;
}

// 模型替身：脚本化按调用序号返回；open-meteo 由夹具拦截；其余 URL 即断言失败（防止实现偷偷联网）。
function captureFetch(t, script) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const urlStr = String(url);
    if (urlStr === MODEL_BASE) {
      const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : null;
      calls.push(body);
      const result = script(calls.length, body);
      if (result instanceof Response) return result;
      return Response.json(result);
    }
    if (urlStr.startsWith(WEATHER_URL)) {
      return Response.json(WEATHER_FIXTURE);
    }
    assert.fail('❌ 只允许被拦截的模型/天气替身（不得真联网）：实际 URL=' + preview(urlStr));
  });
  return calls;
}

// 天气夹具（满足 lib/sources.js isWeatherUsable 的全部字段口径）。
const WEATHER_FIXTURE = {
  current: { temperature_2m: 21.4, relative_humidity_2m: 62, weather_code: 61, wind_speed_10m: 8.2 },
  daily: {
    time: ['2026-12-05', '2026-12-06'],
    temperature_2m_max: [20.1, 18.9],
    temperature_2m_min: [13.2, 12.1],
    precipitation_probability_max: [85, 95],
    weather_code: [61, 63],
  },
};
const toolCall = (id, name, args) => ({
  choices: [{ message: { tool_calls: [{ id, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } }] } }],
});
const finalText = (content) => ({ choices: [{ message: { content } }] });

let serial = 0;
async function chat(text, { conversationId, turnId, noTools = false } = {}) {
  const conv = conversationId || 'tool-loop-' + ++serial;
  const tid = turnId || 'tool-loop-turn-' + ++serial;
  const res = await POST(new Request('http://local/api/chat', {
    method: 'POST',
    headers: { 'x-p5-session': token, 'content-type': 'application/json' },
    body: JSON.stringify({ text, conversationId: conv, turnId: tid, noTools }),
  }));
  assert.equal(res.status, 200, '❌ 夹具：POST /api/chat 应 200（真实链路失败时本文件无法验循环）');
  const raw = await res.text();
  return { events: parseSse(raw), conversationId: conv, turnId: tid };
}
const deltasOf = (events) => events.filter((item) => item.event === 'message.delta').map((item) => item.data.delta).join('');

// ==================================================================================
// T1 多步工具链：查天气 → 建提醒（两轮工具调用成功 + SSE 每轮序列 + 任务真落库）
// ==================================================================================
test('T1 多步工具链：查天气 → 建提醒 两轮工具调用成功，SSE 每轮序列清晰', async (t) => {
  const calls = captureFetch(t, (i) => {
    if (i === 1) return toolCall('c1', 'weather_get', '{}');
    if (i === 2) return toolCall('c2', 'task_create', { title: '带伞提醒', dueAt: '2026-12-06T08:00:00.000Z' });
    return finalText('明天下雨，我已经帮你建好「带伞提醒」。');
  });
  const { events, conversationId, turnId } = await chat('帮我查一下明天的天气，如果下雨就提醒我带伞');
  assert.equal(calls.length, 3, '两轮工具链 = 首次决策 + 第 2 轮决策 + 最终决策，实际请求=' + calls.length);

  // ⑤ SSE 每轮序列：loop.round 标记每轮边界；既有 turn.started → … → turn.completed 相对顺序不动。
  const types = events.map((item) => item.event);
  assert.equal(types[0], 'turn.started');
  const idx = (name, from = 0) => {
    const at = types.indexOf(name, from);
    assert.ok(at >= 0, '❌ 缺少事件 ' + name + '；序列=' + preview(types));
    return at;
  };
  const r1 = idx('loop.round');
  const ts1 = idx('tool.started');
  const tr1 = idx('tool.result');
  const r2 = idx('loop.round', r1 + 1);
  const ts2 = idx('tool.started', tr1 + 1);
  const tr2 = idx('tool.result', tr1 + 1);
  const d1 = idx('message.delta');
  const completed = idx('turn.completed');
  assert.ok(r1 < ts1 && ts1 < tr1 && tr1 < r2 && r2 < ts2 && ts2 < tr2 && tr2 < d1 && d1 < completed,
    '❌ 每轮事件序列应为 loop.round → tool.started → tool.result（下一轮再重复），实际=' + preview(types));

  // loop.round payload：round/maxTurns/tools（新事件，不改既有事件字段）。
  assert.deepEqual(events[r1].data, { round: 1, maxTurns: 3, tools: ['weather_get'] });
  assert.deepEqual(events[r2].data, { round: 2, maxTurns: 3, tools: ['task_create'] });

  // 既有 tool.started / tool.result payload 形状不变（含 ok/preview/demo）。
  assert.equal(events[ts1].data.tool, 'weather_get');
  assert.equal(events[tr1].data.tool, 'weather_get');
  assert.equal(events[tr1].data.ok, true, '天气工具应成功（夹具天气源被替身拦截）');
  assert.match(String(events[tr1].data.preview), /小雨|中雨|阵雨|天气获取失败/);
  assert.equal(events[ts2].data.tool, 'task_create');
  assert.equal(events[tr2].data.tool, 'task_create');
  assert.equal(events[tr2].data.ok, true, '建提醒工具应成功');

  // turn.completed.tools 汇总全部轮次工具名（顺序 = 执行顺序），字段集不变。
  assert.equal(completed > d1, true);
  assert.deepEqual(events[completed].data.tools, ['weather_get', 'task_create']);

  // 最终正文 === 模型最终决策正文（G7 守卫后逐字一致）。
  const text = deltasOf(events);
  assert.equal(text, '明天下雨，我已经帮你建好「带伞提醒」。');

  // 任务真落库（owner 域）：title 与 dueAt 都写进正式任务存储，不是「嘴上说建好了」。
  const tasks = storeForOwner(owner).tasks.list({ limit: 100 }).filter((x) => x.title === '带伞提醒' || x.name === '带伞提醒');
  assert.equal(tasks.length, 1, '任务应落库：' + preview(tasks));
  assert.equal(tasks[0].dueAt, Number(new Date('2026-12-06T08:00:00.000Z').getTime()), 'dueAt 应归一为 epoch ms 落库');

  // 消息读回：一轮对话仍恰 2 条（user/assistant），assistant 正文 === SSE 拼接（不持久化工具消息）。
  const listed = createMessageStore().list({ actor: owner, conversationId });
  const items = listed.items.slice().sort((a, b) => a.seq - b.seq);
  assert.equal(items.length, 2, '多轮循环不落中间消息：仍恰 2 条，实际=' + preview(items.map((x) => x.role)));
  assert.equal(items[1].text, text);
  assert.equal(items[1].id, 'assistant-' + turnId);
});

// ==================================================================================
// T2 max_turns 上限 + P0-A 降级：超限不执行第 4 轮；不再只回"步数上限"，而是无工具收尾给出正常答复（loop.hard_stop 保留）
// ==================================================================================
test('T2 max_turns 上限：超限硬停（默认开），不执行第 4 轮、不无限循环；降级为无工具收尾的正常答复', async (t) => {
  // 每轮参数不同（不同城市）→ 不是重复调用，不会提前收敛；正确触发 max_turns 封顶。
  const calls = captureFetch(t, (i) => (i <= 4
    ? toolCall('c' + i, 'weather_get', { city: 'c' + i })
    : finalText('按已经查到的天气：明天有雨，记得带伞。')));
  const { events } = await chat('帮我查天气');
  // 首次决策(1) + 3 轮再决策(2..4) + 1 次无工具收尾(5)：第 4 次决策返回的工具被硬停拒绝执行。
  assert.equal(calls.length, 5, '应恰好 5 次模型请求（1 首次 + 3 轮再决策 + 1 次无工具收尾），实际=' + calls.length);
  assert.equal(calls[4].tools, undefined, '收尾请求不再携带工具定义（模型只能基于已有上下文作答）');
  assert.equal(events.filter((e) => e.event === 'tool.result').length, 3, '只执行 3 轮工具');
  assert.deepEqual(events.filter((e) => e.event === 'loop.round').map((e) => e.data.round), [1, 2, 3]);

  const hard = events.find((e) => e.event === 'loop.hard_stop');
  assert.ok(hard, '❌ 缺少 loop.hard_stop；序列=' + preview(events.map((e) => e.event)));
  assert.deepEqual(hard.data, { round: 3, maxTurns: 3, reason: 'max_turns_exceeded', pendingTools: ['weather_get'], fallback: 'model_final' });

  const warns = events.filter((e) => e.event === 'loop.warn');
  assert.equal(warns.some((w) => w.data.reason === 'same_tool_repeat'), false, '参数不同的同工具调用不算重复（不再按工具名集合误报）');
  assert.ok(warns.some((w) => w.data.reason === 'approaching_limit'), '逼近上限应记 loop.warn(approaching_limit)');

  const completed = events.find((e) => e.event === 'turn.completed');
  assert.ok(completed, '硬停仍是受控出口，turn.completed 应存在');
  assert.equal(completed.data.tools.length, 3);
  const text = deltasOf(events);
  assert.match(text, /明天有雨/, 'P0-A：硬停后应交付正常答复（无工具收尾），不是只回步数上限');
  assert.doesNotMatch(text, /工具步数已达上限|步数上限/, '不得只回"步数上限"');
});

// T2b 硬停降级兜底：无工具收尾的模型调用失败/空正文 → 用已拿到的工具结果确定性收成正常答复
test('T2b 硬停降级兜底：收尾模型空正文 → 已拿到的工具结果直接收成答复（fallback=tool_results）', async (t) => {
  const calls = captureFetch(t, (i) => (i <= 4
    ? toolCall('c' + i, 'weather_get', { city: 'c' + i })
    : { choices: [{ message: { content: '' } }] }));
  const { events } = await chat('帮我查天气');
  assert.equal(calls.length, 5);
  const hard = events.find((e) => e.event === 'loop.hard_stop');
  assert.ok(hard, 'loop.hard_stop 仍可观测');
  assert.equal(hard.data.fallback, 'tool_results');
  const text = deltasOf(events);
  assert.match(text, /我先按已经拿到的结果说/, '确定性降级应带上已拿到的工具结果');
  assert.match(text, /天气|气温|温度|降水|current|precipitation|21\.4|61/i, '应包含工具结果里的内容');
  assert.doesNotMatch(text, /工具步数已达上限/, '不得只回步数上限');
  assert.ok(events.find((e) => e.event === 'turn.completed'));
});

// ==================================================================================
// T3 护栏 warn：同工具重复轮记录 loop.warn 且循环继续到最终答复
// ==================================================================================
test('T3 P0-A 重复收敛：同工具同参数重复不再执行/不再空转 → loop.warn(action:reused) + 基于已有结果正常答复', async (t) => {
  const calls = captureFetch(t, (i) => (i <= 2 ? toolCall('c' + i, 'weather_get', '{}') : finalText('天气查好了。')));
  const { events } = await chat('帮我查天气');
  assert.equal(calls.length, 3);
  const warns = events.filter((e) => e.event === 'loop.warn');
  assert.equal(warns.length, 1, '只有同工具重复一个 warn，实际=' + preview(warns.map((w) => w.data)));
  assert.equal(warns[0].data.reason, 'same_tool_repeat');
  assert.equal(warns[0].data.round, 2);
  assert.equal(warns[0].data.action, 'reused', '重复调用应复用上次结果、不再执行');
  assert.equal(events.some((e) => e.event === 'loop.hard_stop'), false, '未超上限不得硬停');
  const completed = events.find((e) => e.event === 'turn.completed');
  assert.ok(completed);
  assert.deepEqual(completed.data.tools, ['weather_get'], '同参重复调用只执行一次');
  assert.equal(deltasOf(events), '天气查好了。');
});

// ==================================================================================
// T4 hard 关闭只降级记录：超限仍被 max_turns 机械封顶（fail-closed，无 fail-open 配置）
// ==================================================================================
test('T4 hard 关闭只降级记录：超限仍被 max_turns 机械封顶（fail-closed），并同样走正常答复降级', async (t) => {
  const prev = process.env.TOMORROW_CHAT_LOOP_HARD_STOP;
  process.env.TOMORROW_CHAT_LOOP_HARD_STOP = '0';
  try {
    const calls = captureFetch(t, (i) => (i <= 4
      ? toolCall('c' + i, 'weather_get', { city: 'c' + i })
      : finalText('按已查到的天气：明天有雨，记得带伞。')));
    const { events } = await chat('帮我查天气');
    assert.equal(calls.length, 5, '3 轮工具 + 1 次无工具收尾');
    assert.equal(events.filter((e) => e.event === 'tool.result').length, 3, '降级记录不改机械封顶：仍只执行 3 轮');
    assert.equal(events.some((e) => e.event === 'loop.hard_stop'), false);
    const downgraded = events.filter((e) => e.event === 'loop.warn' && e.data.reason === 'max_turns_exceeded');
    assert.equal(downgraded.length, 1);
    assert.equal(downgraded[0].data.downgraded, true);
    assert.equal(downgraded[0].data.fallback, 'model_final');
    assert.ok(events.find((e) => e.event === 'turn.completed'), '降级后仍受控出口');
    assert.match(deltasOf(events), /明天有雨/, '同样交付正常答复');
  } finally {
    if (prev === undefined) delete process.env.TOMORROW_CHAT_LOOP_HARD_STOP;
    else process.env.TOMORROW_CHAT_LOOP_HARD_STOP = prev;
  }
});

// ==================================================================================
// T5 billing 多轮预占：同一预约内每轮决策映射唯一 phase，不重复派发、不绕过记账
// ==================================================================================
test('T5 billing 多轮预占：同一预约内多轮决策用唯一 phase，不重复派发', async (t) => {
  const prevEnabled = process.env.TOMORROW_BILLING_ENABLED;
  process.env.TOMORROW_BILLING_ENABLED = '1';
  process.env.TOMORROW_BILLING_DB = path.join(dir, 'billing.sqlite');
  process.env.TOMORROW_BILLING_CHAT_RUNS_LIMIT = '3';
  try {
    const usageBefore = usageSummary({ actor: owner, env: process.env });
    assert.equal(usageBefore.ok, true);
    const calls = captureFetch(t, (i) => {
      if (i === 1) return toolCall('c1', 'weather_get', '{}');
      if (i === 2) return toolCall('c2', 'task_create', { title: '带伞提醒' });
      return finalText('提醒已经建好。');
    });
    const { events } = await chat('查一下天气，如果明天有雨就提醒我带伞');
    assert.ok(events.find((e) => e.event === 'turn.completed'),
      '❌ billing 开启时循环应正常完成（无 duplicate/reconciliation 拒绝）；序列=' + preview(events.map((e) => e.event)));
    assert.equal(calls.length, 3);
    for (const body of calls) {
      assert.ok(Array.isArray(body.tools) && body.tools.length > 0, '每轮决策都必须携带工具定义');
      assert.equal(body.stream, false);
    }
    // 同一预约只结算一次（confirmed）；无 duplicate_dispatch / reconciliation_required 残留。
    const db = new DatabaseSync(process.env.TOMORROW_BILLING_DB, { readOnly: true });
    try {
      const rows = db.prepare("SELECT state FROM billing_dispatches WHERE actor = ? AND dimension = 'chat_runs' ORDER BY rowid").all(owner);
      assert.deepEqual(rows.map((r) => r.state), ['confirmed']);
    } finally {
      db.close();
    }
    const quota = billingRemaining({ actor: owner, env: process.env });
    assert.equal(quota.ok, true);
    const chatRuns = quota.dimensions.chat_runs;
    assert.deepEqual(
      { used: chatRuns.used, reserved: chatRuns.reserved, remaining: chatRuns.remaining },
      { used: 1, reserved: 0, remaining: 2 },
      '多轮 = 1 个 chat_runs 预约，不重复占额',
    );
    // 每轮真实调用都记用量（本轮新增 3 条 usage 事件 = 多轮 token 归因）。
    const summary = usageSummary({ actor: owner, env: process.env });
    assert.equal(summary.ok, true);
    assert.equal(summary.events - usageBefore.events, 3, '本轮 3 次真实模型调用都应有独立用量记录，实际新增=' + (summary.events - usageBefore.events));
  } finally {
    if (prevEnabled === undefined) delete process.env.TOMORROW_BILLING_ENABLED;
    else process.env.TOMORROW_BILLING_ENABLED = prevEnabled;
    delete process.env.TOMORROW_BILLING_DB;
    delete process.env.TOMORROW_BILLING_CHAT_RUNS_LIMIT;
  }
});

// ==================================================================================
// T6 默认关闭零回退：未开 TOMORROW_CHAT_TOOL_LOOP 时保持单次 follow-up（冻结请求形状）
// ==================================================================================
test('T6 默认关闭零回退：未开 TOMORROW_CHAT_TOOL_LOOP 时保持单次 follow-up（冻结请求形状）', async (t) => {
  const prev = process.env.TOMORROW_CHAT_TOOL_LOOP;
  process.env.TOMORROW_CHAT_TOOL_LOOP = '0';
  try {
    const calls = captureFetch(t, (i, body) => {
      if (body.stream) {
        return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '需要先确认。' } }] }) + '\n\ndata: [DONE]\n\n');
      }
      return toolCall('c1', 'task_create', '{}');
    });
    const { events } = await chat('帮我看看这条工具路径用合成数据', { noTools: false });
    assert.equal(calls.length, 2, '循环关闭 = 决策 + 单次流式跟进恰好 2 次请求');
    assert.equal(calls[0].stream, false);
    assert.equal(calls[1].stream, true);
    assert.equal(calls[1].tools, undefined, '冻结跟进流不带工具');
    assert.match(calls[1].messages[0].content, /工具结果仅作参考资料/, '冻结跟进流的工具结果参考资料口径不变');
    assert.ok(events.find((e) => e.event === 'tool.result'));
    assert.equal(deltasOf(events), '需要先确认。');
    const completed = events.find((e) => e.event === 'turn.completed');
    assert.deepEqual(completed.data.tools, ['task_create']);
    for (const item of events) {
      assert.ok(!/^loop\./.test(item.event || ''), '循环关闭不得出现任何 loop.* 事件，实际=' + preview(item.event));
    }
  } finally {
    if (prev === undefined) delete process.env.TOMORROW_CHAT_TOOL_LOOP;
    else process.env.TOMORROW_CHAT_TOOL_LOOP = prev;
  }
});

// ==================================================================================
// T7 预算多轮预占：回填后超 inputBudget → 显式失败，不静默截断工具结果
// ==================================================================================
test('T7 预算多轮预占：回填后超预算 → chat.tool_context_budget_exceeded 显式失败', async (t) => {
  // 估算改准后每条不再多算 512：用长参数把回填撑过 16k（cc 2026-12-07）
  const many = Array.from({ length: 200 }, (_, i) => ({ id: 'tc' + i, type: 'function', function: { name: 'task_create', arguments: JSON.stringify({ title: '任务' + i + '：' + '很长的标题'.repeat(40) }) } }));
  const calls = captureFetch(t, () => ({ choices: [{ message: { tool_calls: many } }] }));
  const { events } = await chat('帮我看看这条工具路径用合成数据', { noTools: false });
  assert.equal(calls.length, 1, '预算不足时不得发起下一轮决策');
  const failed = events.find((e) => e.event === 'turn.failed');
  assert.ok(failed, '❌ 缺少 turn.failed；序列=' + preview(events.map((e) => e.event)));
  assert.equal(failed.data.code, 'chat.tool_context_budget_exceeded');
  assert.equal(events.some((e) => e.event === 'turn.completed'), false, '失败不得产出助手消息');
});

// ==================================================================================
// T8 纯函数单元：toolLoopPolicy / loopRoundDispatch / buildToolBackfill
// ==================================================================================
test('T8a toolLoopPolicy：默认关闭、默认上限 3、钳制 1..8、hard 默认开', () => {
  assert.deepEqual(toolLoopPolicy({}), { enabled: false, maxTurns: 3, hardStop: true, maxMs: 120000 }); // maxMs：底座第一期 §2.4 时长上限（加性字段）
  assert.equal(toolLoopPolicy({ TOMORROW_CHAT_TOOL_LOOP: '1' }).enabled, true);
  assert.equal(toolLoopPolicy({ TOMORROW_CHAT_TOOL_LOOP: '1', TOMORROW_CHAT_MAX_TOOL_TURNS: '5' }).maxTurns, 5);
  assert.equal(toolLoopPolicy({ TOMORROW_CHAT_TOOL_LOOP: '1', TOMORROW_CHAT_MAX_TOOL_TURNS: '99' }).maxTurns, 8);
  assert.equal(toolLoopPolicy({ TOMORROW_CHAT_TOOL_LOOP: '1', TOMORROW_CHAT_MAX_TOOL_TURNS: '0' }).maxTurns, 1);
  assert.equal(toolLoopPolicy({ TOMORROW_CHAT_LOOP_HARD_STOP: '0' }).hardStop, false);
  assert.equal(toolLoopPolicy({ TOMORROW_CHAT_LOOP_MAX_MS: '5' }).maxMs, 30000, '时长上限钳制 30s..600s');
  assert.equal(toolLoopPolicy({ TOMORROW_CHAT_LOOP_MAX_MS: '9999999' }).maxMs, 600000);
  const src = fs.readFileSync(new URL('./chat/reply.js', import.meta.url), 'utf8');
  assert.match(src, /!\(rounds > 0 && overTime\(\)\)/, '超时后不再开新一轮工具');
  assert.match(src, /reason: rounds < loop\.maxTurns && overTime\(\) \? 'max_time_exceeded' : 'max_turns_exceeded'/);
});

test('T8b loopRoundDispatch：每轮映射唯一 phase，null dispatch 透传 null', () => {
  assert.equal(loopRoundDispatch(null, 2), null);
  const seen = [];
  const base = { beforeFetch: (p) => seen.push(p), confirmFetch: (p) => seen.push('ok:' + p), hasDispatched: () => true };
  const w2 = loopRoundDispatch(base, 2);
  w2.beforeFetch('decision');
  w2.confirmFetch('decision');
  const w5 = loopRoundDispatch(base, 5);
  w5.beforeFetch('decision');
  w5.confirmFetch('decision');
  assert.deepEqual(seen, ['decision.r2', 'ok:decision.r2', 'decision.r5', 'ok:decision.r5']);
  assert.equal(w2.hasDispatched(), true);
});

test('T8c buildToolBackfill：assistant.tool_calls 与 tool 消息按调用 id 成对回填', () => {
  const decision = { content: '', toolCalls: [{ id: 'c1', type: 'function', function: { name: 'weather_get', arguments: '{}' } }] };
  const notes = [{ name: 'weather_get', text: '上海 小雨 21°C', callId: 'c1', backfill: '上海 小雨 21°C' }];
  const [assistant, tool] = buildToolBackfill(decision, notes);
  assert.equal(assistant.role, 'assistant');
  assert.equal(assistant.content, null, '空正文回填为 null（OpenAI 工具轮 assistant.content 口径）');
  assert.deepEqual(assistant.tool_calls, [{ id: 'c1', type: 'function', function: { name: 'weather_get', arguments: '{}' } }]);
  assert.equal(tool.role, 'tool');
  assert.equal(tool.tool_call_id, 'c1');
  assert.equal(tool.content, '上海 小雨 21°C');
  const [a2, t2] = buildToolBackfill({ content: ' 前言 ', toolCalls: [{ id: 'c2', function: { name: 'task_create', arguments: '{"title":"x"}' } }] }, [{ name: 'task_create', text: '已创建任务：x', callId: 'c2' }]);
  assert.equal(a2.content, ' 前言 ', '有正文时保留模型文字前言');
  assert.equal(t2.tool_call_id, 'c2');
  assert.equal(t2.content, '已创建任务：x', 'notes 无 backfill 字段时回退 text 兜底');
});

// ==================================================================================
// 第五轮 P0-R1（2026-12-14）：显式待办句确定性建任务 + 「已记进待办」假回执 guard + 幂等
// 事故：长历史 main 里模型首轮不调 task_create 却回「已经记进待办里了」→ 任务未落库。
// ==================================================================================
test('T-R1a 任务意图轮次无工具却声称「已经记进待办里了」→ 追加如实更正 + chat.claim（不伪装完成）', async (t) => {
  // 用非显式任务句（ak7-task-time-action；不会走确定性建任务）触发模型路径，脚本让模型不调工具直接假回执。
  const calls = captureFetch(t, () => finalText('周五前把报销单交给财务，已经记进待办里了。'));
  const before = storeForOwner(owner).tasks.list({ limit: 200 }).filter((x) => /报销单/.test(String(x.title || x.name || ''))).length;
  const { events } = await chat('周五前把报销单交给财务');
  assert.equal(calls.length, 1, '时间+动作的任务意图仍走模型路径（非显式待办句），1 次模型调用');
  const text = deltasOf(events);
  const claims = events.filter((e) => e.event === 'chat.claim').map((e) => e.data);
  assert.ok(claims.some((c) => c && c.claim === 'task_create_receipt_unbacked' && c.corrected === true),
    '无 task_create 成功却声称已记进待办 → chat.claim task_create_receipt_unbacked；实际=' + preview(claims));
  assert.match(text, /更正：这一轮其实没把待办记上/, '必须追加如实更正（不把假完成当正常答复）');
  assert.equal(events.some((e) => e.event === 'tool.result' && e.data && e.data.tool === 'task_create' && e.data.ok === true), false, '本轮没有成功 task_create');
  const after = storeForOwner(owner).tasks.list({ limit: 200 }).filter((x) => /报销单/.test(String(x.title || x.name || ''))).length;
  assert.equal(after, before, '确实没有任务落库（因此才需要更正）');
});

test('T-R1b 任务意图说「已经在任务页里了」不误伤（不算动作声称，无工具也不追加更正）', async (t) => {
  const calls = captureFetch(t, () => finalText('这条待办已经在任务页里了，我没有再建一条。'));
  const { events } = await chat('周五前把报销单交给财务');
  assert.equal(calls.length, 1);
  const text = deltasOf(events);
  assert.equal(text, '这条待办已经在任务页里了，我没有再建一条。', '已有态说明不应被追加更正');
  assert.equal(events.filter((e) => e.event === 'chat.claim').length, 0, '不应发 chat.claim');
});

test('T-R1d 显式待办句走确定性建任务：长历史/零模型调用/真落库/同 turn 与同句幂等/新会话可建', async (t) => {
  const calls = captureFetch(t, () => { assert.fail('显式待办句不应调用模型'); });
  const conv = 'r1-long-' + Date.now();
  const ms = createMessageStore();
  for (let i = 0; i < 60; i++) {
    assert.ok(ms.append({ actor: owner, conversationId: conv, id: 'r1-u-' + i, role: 'user', text: '随便聊一句 ' + i }).ok);
    assert.ok(ms.append({ actor: owner, conversationId: conv, id: 'r1-a-' + i, role: 'assistant', text: '好的 ' + i }).ok);
  }
  const phrase = '帮我记一件待办：周五前把报销单交给财务';
  const title = '把报销单交给财务';
  const findMine = (cid) => storeForOwner(owner).tasks.list({ limit: 200 }).filter((x) => (String(x.title || x.name || '') === title) && x.conversationId === cid);
  const r1 = await chat(phrase, { conversationId: conv, turnId: 'r1-det-t1' });
  assert.equal(calls.length, 0, '确定性建任务：不调用模型（长历史也不受影响）');
  const text1 = deltasOf(r1.events);
  assert.match(text1, /已建好待办「把报销单交给财务」/, '回执=落库，明确已建好');
  assert.ok(r1.events.some((e) => e.event === 'tool.started' && e.data && e.data.tool === 'task_create' && e.data.via === 'rule'), 'SSE 有确定性 tool.started(via:rule)');
  assert.ok(r1.events.some((e) => e.event === 'tool.result' && e.data && e.data.tool === 'task_create' && e.data.ok === true), 'SSE 有 tool.result ok');
  const tc = r1.events.find((e) => e.event === 'turn.completed');
  assert.deepEqual(tc.data.tools, ['task_create'], 'turn.completed.tools 与 task_create 工具路径同形');
  assert.equal(findMine(conv).length, 1, '任务真落库（标题+conversationId）');
  assert.ok(calls.length === 0 && !r1.events.some((e) => e.event === 'loop.round'), '零模型调用、无 loop.round');

  // 同 turn 重发（同 turnId）：不能重复建；可能 200 replay/409，任务数都不增。
  const res2 = await POST(new Request('http://local/api/chat', { method: 'POST', headers: { 'x-p5-session': token, 'content-type': 'application/json' }, body: JSON.stringify({ text: phrase, conversationId: conv, turnId: 'r1-det-t1' }) }));
  await res2.text();
  assert.ok([200, 409].includes(res2.status), '同 turn 重发应被既有轮次幂等挡下（200 replay/409），实际=' + res2.status);
  assert.equal(findMine(conv).length, 1, '同 turn 重试不重复建');

  // 同句新 turn：幂等发现已有同名待办 → 如实说已有、不再建。
  const r3 = await chat(phrase, { conversationId: conv, turnId: 'r1-det-t2' });
  const text3 = deltasOf(r3.events);
  assert.match(text3, /已经在任务页里了/, '重复同一句 → 如实说已有，不重复建');
  assert.ok(!/已建好待办/.test(text3), '重复时不应再说「已建好」（新轮没有新建）');
  assert.equal(findMine(conv).length, 1, '同句重发幂等：任务数不增');
  assert.equal(calls.length, 0);

  // 全新会话同句：不同会话可正常建（同时验证模型未被调用）。
  const fresh = 'r1-fresh-' + Date.now();
  const r4 = await chat(phrase, { conversationId: fresh, turnId: 'r1-det-fresh' });
  assert.match(deltasOf(r4.events), /已建好待办「把报销单交给财务」/);
  assert.equal(findMine(fresh).length, 1, '全新会话同句正常落库');
  assert.equal(findMine(conv).length, 1, '原会话不受影响');
  assert.equal(calls.length, 0, '全程零模型调用');
});
