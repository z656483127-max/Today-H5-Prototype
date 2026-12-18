// Phase2B-2/2C-1 手动只读 shadow 探针测试（node:test）。unit 全部 fake callModel / reader；不调真实外部 LLM 服务、不读真实 DB、不启动服务。
// 覆盖：runTurnShadowProbe 成功/业务失败/安全投影/非法输入/无写副作用；CLI 无 key/未启用/非法 stdin/超 64KiB/import 守卫；
// 可控 provider 失败（仅向本地 127.0.0.1 已关闭端口发起一次真实失败连接，验证 exit0 安全 stdout 且 stderr 固定常量/为空）；
// CLI main 专用诊断静默窗口 helper 的恢复语义；导出 runTurnShadowProbe 不吞调用方并发 warning/console；
// Phase2C-2 本地 127.0.0.1 mock HTTP E2E（真实 CLI + lib/llm + 两个真实 reader + 临时 STORE，三请求固化对象 toolChoice 强制补读/忽略补读 fail-closed）。
// 除 provider 失败与本地 mock HTTP E2E 用例外，其余 CLI spawn 用例只走「配置缺失」或「配置就绪但输入非法」提前拒绝路径，不发起任何网络请求。
// 不读 DB 的 CLI 用例把 STORE_DATA_DIR 指向临时目录下不存在的路径并断言未创建；E2E 用例用临时 STORE 并断言仅既有 app.sqlite 初始化。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  TURN_SHADOW_PROBE_ERRORS,
  TURN_SHADOW_PROBE_INPUT_KEYS,
  TURN_SHADOW_PROBE_MAX_ACTOR_LENGTH,
  TURN_SHADOW_PROBE_MAX_STDIN_BYTES,
  TURN_SHADOW_PROBE_MODE,
  TURN_SHADOW_PROBE_VERSION,
  runTurnShadowProbe,
  withCliConsoleSilenced,
  withCliEmitWarningSilenced,
} from '../../scripts/turn-shadow-probe.mjs';

const SCRIPT_URL = new URL('../../scripts/turn-shadow-probe.mjs', import.meta.url);
const SCRIPT_PATH = fileURLToPath(SCRIPT_URL);
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PROBE_SOURCE = readFileSync(SCRIPT_URL, 'utf8');
const NOW = Date.UTC(2026, 11, 17, 0, 30, 0); // 2026-12-17T00:30:00.000Z = Asia/Shanghai 08:30:00
const NOW_ISO = new Date(NOW).toISOString();
const SH_TZ = 'Asia/Shanghai';
const FAKE_KEY = 'sk-test-only-not-a-real-key-000';
const FAKE_BASE_URL = 'http://127.0.0.1:1';

function evt(id, title, extra = {}) {
  return {
    id,
    title,
    start: '2026-12-17T09:00:00+08:00',
    end: '2026-12-17T10:00:00+08:00',
    allDay: false,
    timeZone: SH_TZ,
    repeat: null,
    reminders: [10],
    version: 1,
    updatedAt: '2026-12-16T00:00:00.000Z',
    ...extra,
  };
}

function snapshot(events, extra = {}) {
  return { ok: true, readAt: NOW_ISO, timeZone: SH_TZ, events, hasMore: false, returned: events.length, limit: 50, ...extra };
}

function taskItem(id, title, extra = {}) {
  return {
    id,
    title,
    status: 'queued',
    disposition: 'pending',
    dueAt: null,
    completedAt: null,
    updatedAt: '2026-12-16T00:00:00.000Z',
    createdAt: '2026-12-16T00:00:00.000Z',
    projectId: null,
    version: 1,
    ...extra,
  };
}

function taskSnapshot(tasks, extra = {}) {
  return { ok: true, readAt: NOW_ISO, timeZone: SH_TZ, tasks, hasMore: false, returned: tasks.length, limit: 50, ...extra };
}

// fake reader：记录每次 (actor, opts)；responder 为 Error 时抛出。
function makeReader(responder) {
  const calls = [];
  const readScheduleState = async (actor, opts) => {
    calls.push({ actor, opts: { ...opts } });
    if (responder instanceof Error) throw responder;
    if (typeof responder === 'function') return responder(calls.length, actor, opts);
    return responder;
  };
  readScheduleState.calls = calls;
  return readScheduleState;
}

// fake readTaskState：记录每次 (actor, opts)；responder 为 Error 时抛出。
function makeTaskReader(responder) {
  const calls = [];
  const readTaskState = async (actor, opts) => {
    calls.push({ actor, opts: { ...opts } });
    if (responder instanceof Error) throw responder;
    if (typeof responder === 'function') return responder(calls.length, actor, opts);
    return responder;
  };
  readTaskState.calls = calls;
  return readTaskState;
}

// 既有探针用例统一注入的空任务读取器（模型只调 get_calendar_state 时 0 次任务读取）。
const taskReader = makeTaskReader(taskSnapshot([]));

// fake model：按脚本依次返回；记录每次请求；Error 项抛错；函数项以 (request, 调用序号) 计算。
function makeModel(...steps) {
  const queue = steps.slice();
  const calls = [];
  const callModel = async (request) => {
    calls.push(request);
    const next = queue.shift();
    if (next === undefined) throw new Error('fake callModel: unexpected extra call');
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next(request, calls.length);
    return next;
  };
  callModel.calls = calls;
  return callModel;
}

function toolCall(name, args = {}, id = 'call-1') {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

function finalAnswer(content, extra = {}) {
  return { ok: true, content, toolCalls: [], ...extra };
}

// 去掉注释，便于静态核对 import/禁用依赖（与 turn-engine.test.mjs 同口径；本文件注释均为行首 // 或块注释）。
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

function importSpecifiers(source) {
  const specs = [];
  const re = /(?:\bfrom\s+|\bimport\s*\(\s*)['"]([^'"]+)['"]/g;
  let match;
  while ((match = re.exec(source)) !== null) specs.push({ spec: match[1], index: match.index });
  return specs.sort((a, b) => a.index - b.index).map((entry) => entry.spec);
}

// 仅保留运行 Node 所需的基础环境，剥离宿主可能存在的 DEEPSEEK_*/REAL_MODEL_*/STORE_*/TOMORROW_* 等业务开关。
function cleanEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== 'string') continue;
    if (
      /^(DEEPSEEK_|REAL_MODEL_|TOMORROW_|STORE_|LEGACY_STORE_|LLM_|P5_|MANAGE_|GENERATE_|COLLECT_|CLASSIFY_|FEED_|SCHEDULER_|EXTERNAL_ACTION|REAL_OBSERVATION|PUSH_|GUARDIAN_|TAVILY_|DASHSCOPE_|VOLC_|CARD_SCHEMA_)/i.test(
        key,
      )
    ) {
      continue;
    }
    env[key] = value;
  }
  return { ...env, ...extra };
}

function fakeKeyEnv(storeDir) {
  return cleanEnv({
    STORE_DATA_DIR: storeDir,
    DEEPSEEK_API_KEY: FAKE_KEY,
    REAL_MODEL_ENABLED: '1',
    DEEPSEEK_BASE_URL: FAKE_BASE_URL,
    LLM_RETRY_DELAYS_MS: '0',
  });
}

function spawnNode(args, { env, input = '' } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: REPO_ROOT,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let finished = false;
    let timer = null;
    const finish = (fn, value) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      fn(value);
    };
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish(reject, new Error('CLI spawn 超时'));
    }, 20000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => finish(reject, error));
    child.on('close', (code, signal) => finish(resolve, { code, signal, stdout, stderr }));
    // 子进程可能在读取 stdin 前就退出（无 key/超限/提前拒绝），忽略父进程写入侧的 EPIPE。
    child.stdin.on('error', () => {});
    child.stdin.end(input, 'utf8');
  });
}

function runCli(input, env) {
  return spawnNode([SCRIPT_PATH], { env, input });
}

function makeProbeTemp() {
  const root = mkdtempSync(path.join(tmpdir(), 'today-turn-shadow-probe-'));
  return {
    root,
    storeDir: path.join(root, 'store-must-not-exist'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

// 取一个刚关闭的本地端口：后续 CLI 对 127.0.0.1:<port> 的 fetch 会稳定ECONNREFUSED/fetch failed，且不触达任何外部网络。
function getClosedLocalPort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      if (!port) {
        server.close();
        reject(new Error('无法分配本地临时端口'));
        return;
      }
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

// ============================ runTurnShadowProbe：成功路径 ============================

test('runTurnShadowProbe：成功只读一轮 → 安全 report 含 content/rounds/reads/modelCalls/toolCalls，且不泄漏 actor/日程/原始响应', async () => {
  const secretActor = 'actor-SECRET-OWNER-7731';
  const secretTitle = 'SECRET_EVENT_TITLE_991';
  const secretExtra = 'SECRET_INTERNAL_FIELD';
  const reader = makeReader(
    snapshot([evt('e1', '周会', { owner: secretActor, internalNote: secretExtra }), evt('e2', secretTitle)]),
  );
  const model = makeModel(
    { ok: true, content: null, toolCalls: [toolCall('get_calendar_state', { limit: 50 }), toolCall('get_task_state', { limit: 50 })] },
    {
      ok: true,
      content: '今天有 2 条日程。',
      toolCalls: [],
      usage: { total_tokens: 999 },
      reasoning: 'SECRET_REASONING',
      apiKey: 'sk-SECRET-MODEL',
    },
  );

  const taskReaderLocal = makeTaskReader(taskSnapshot([taskItem('t1', '写周报')]));
  const report = await runTurnShadowProbe(
    { actor: secretActor, text: '今天有什么安排？', nowMs: NOW },
    { callModel: model, readScheduleState: reader, readTaskState: taskReaderLocal },
  );

  assert.deepEqual(report, {
    probeVersion: 1,
    mode: 'shadow',
    readOnly: true,
    ok: true,
    content: '今天有 2 条日程。',
    rounds: 1,
    reads: 2,
    modelCalls: 2,
    toolCalls: [
      { name: 'get_calendar_state', args: { limit: 50 }, ok: true },
      { name: 'get_task_state', args: { limit: 50 }, ok: true },
    ],
  });
  assert.deepEqual(Object.keys(report).sort(), [
    'content',
    'mode',
    'modelCalls',
    'ok',
    'probeVersion',
    'readOnly',
    'reads',
    'rounds',
    'toolCalls',
  ]);

  // 注入契约：reader 只被调用一次，actor/nowMs 来自调用方上下文，limit 固定 50。
  assert.equal(reader.calls.length, 1);
  assert.deepEqual(reader.calls[0], { actor: secretActor, opts: { nowMs: NOW, limit: 50 } });
  assert.equal(taskReaderLocal.calls.length, 1);
  assert.deepEqual(taskReaderLocal.calls[0], { actor: secretActor, opts: { nowMs: NOW, limit: 50 } });
  // 注入契约：callModel 只收到 loop 定义的四个字段；首轮 required、后续 auto、temperature 0、两个只读工具。
  assert.equal(model.calls.length, 2);
  assert.deepEqual(Object.keys(model.calls[0]).sort(), ['messages', 'temperature', 'toolChoice', 'tools']);
  assert.equal(model.calls[0].toolChoice, 'required');
  assert.equal(model.calls[1].toolChoice, 'auto');
  assert.equal(model.calls[0].temperature, 0);
  assert.equal(model.calls[0].tools.length, 2);
  assert.deepEqual(model.calls[0].tools.map((t) => t.function.name), ['get_calendar_state', 'get_task_state']);

  // report 不含 actor、全量日程/内部字段、原始模型响应/usage/reasoning、密钥。
  assert.equal('actor' in report, false);
  const serialized = JSON.stringify(report);
  for (const secret of [secretActor, secretTitle, secretExtra, 'SECRET_REASONING', 'sk-SECRET-MODEL', 'total_tokens']) {
    assert.equal(serialized.includes(secret), false, 'report 不应包含 ' + secret);
  }
  assert.equal(serialized.includes('events'), false);
});

test('runTurnShadowProbe(Phase2C-3): 完整快照读满足覆盖 + 局部 query/limit 仍生效（额外查询）；report 仅含工具审计 args，不泄漏被读取日程/内部字段', async () => {
  const reader = makeReader(
    snapshot([
      evt('e1', '周会 A', { owner: 'SECRET_OWNER_A', privateNote: 'SECRET_NOTE_A' }),
      evt('e2', '周会 B', { owner: 'SECRET_OWNER_B', privateNote: 'SECRET_NOTE_B' }),
      evt('e3', '其他日程', { owner: 'SECRET_OWNER_C' }),
    ]),
  );
  const model = makeModel(
    // 与真实 lib/llm.js complete 成功响应一致：不带 ok 字段（仅 undefined/true 可继续）。
    // 第 1 轮 3 个调用：日程局部 query limit1（不满足覆盖）+ 任务完整快照 {limit:50} + 日程完整快照 {limit:50} → 两域覆盖成立。
    { content: '', toolCalls: [
      toolCall('get_calendar_state', { query: '周会', limit: 1 }, 'tc-1'),
      toolCall('get_task_state', { limit: 50 }, 'tc-task-1'),
      toolCall('get_calendar_state', { limit: 50 }, 'tc-cal-full'),
    ] },
    () => ({ content: '找到 2 条周会日程，另有 2 条任务。', toolCalls: [] }),
  );
  const taskReaderLocal = makeTaskReader(taskSnapshot([taskItem('t1', '写周报'), taskItem('t2', '整理资料')]));

  const report = await runTurnShadowProbe(
    { actor: 'actor-1', text: '下周会有哪些？', nowMs: NOW },
    { callModel: model, readScheduleState: reader, readTaskState: taskReaderLocal },
  );

  assert.equal(report.ok, true);
  assert.equal(report.content, '找到 2 条周会日程，另有 2 条任务。');
  assert.deepEqual(report.toolCalls, [
    { name: 'get_calendar_state', args: { query: '周会', limit: 1 }, ok: true },
    { name: 'get_task_state', args: { limit: 50 }, ok: true },
    { name: 'get_calendar_state', args: { limit: 50 }, ok: true },
  ]);
  assert.deepEqual({ rounds: report.rounds, reads: report.reads, modelCalls: report.modelCalls }, { rounds: 1, reads: 3, modelCalls: 2 });
  assert.equal(reader.calls.length, 2);
  assert.equal(taskReaderLocal.calls.length, 1);
  assert.deepEqual(taskReaderLocal.calls[0], { actor: 'actor-1', opts: { nowMs: NOW, limit: 50 } });

  // 回填给模型的 tool 消息（不进入 report）：局部 query 只含 1 条过滤/截断后的周会 A；完整快照含全部 3 条日程；任务 2 条。
  const toolMessage = model.calls[1].messages.find((message) => message.role === 'tool' && message.tool_call_id === 'tc-1');
  assert.ok(toolMessage, '第二轮模型请求应包含局部 query 的 tool 回填消息');
  const toolResult = JSON.parse(toolMessage.content);
  assert.equal(toolResult.ok, true);
  assert.equal(toolResult.returned, 1);
  assert.equal(toolResult.events.length, 1);
  assert.equal(toolResult.events[0].title, '周会 A');
  assert.equal(toolResult.hasMore, true);
  assert.equal('owner' in toolResult.events[0], false);
  assert.equal('privateNote' in toolResult.events[0], false);
  const fullCalMessage = model.calls[1].messages.find((message) => message.role === 'tool' && message.tool_call_id === 'tc-cal-full');
  assert.ok(fullCalMessage, '第二轮模型请求应包含日程完整快照的 tool 回填消息');
  const fullCalResult = JSON.parse(fullCalMessage.content);
  assert.equal(fullCalResult.ok, true);
  assert.equal(fullCalResult.returned, 3);
  assert.equal(fullCalResult.events.length, 3);
  assert.equal(fullCalResult.hasMore, false);
  assert.equal('owner' in fullCalResult.events[0], false);
  assert.equal('privateNote' in fullCalResult.events[0], false);
  const taskToolMessage = model.calls[1].messages.find((message) => message.role === 'tool' && message.tool_call_id === 'tc-task-1');
  assert.ok(taskToolMessage, '第二轮模型请求应包含任务 tool 回填消息');
  const taskToolResult = JSON.parse(taskToolMessage.content);
  assert.equal(taskToolResult.ok, true);
  assert.equal(taskToolResult.tasks.length, 2);
  assert.deepEqual(taskToolResult.tasks.map((t) => t.id), ['t1', 't2']);

  const serialized = JSON.stringify(report);
  for (const secret of ['周会 A', '周会 B', '其他日程', 'SECRET_OWNER_A', 'SECRET_NOTE_A', 'SECRET_NOTE_B', 'SECRET_OWNER_C', '写周报', '整理资料']) {
    assert.equal(serialized.includes(secret), false, 'report 不应包含日程/内部字段：' + secret);
  }
  assert.equal('events' in report, false);
});

test('runTurnShadowProbe(Phase2C-3): 任务域完整快照先读 → 第二次请求对象 toolChoice 强制补读 get_calendar_state → 两域齐后 auto final；report 形状不变、不泄漏任务/日程全量', async () => {
  const secretActor = 'actor-TASK-SECRET-OWNER-5521';
  const secretTitle = 'SECRET_TASK_TITLE_881';
  const secretScheduleTitle = 'SECRET_SCHEDULE_TITLE_882';
  const reader = makeReader(snapshot([evt('e1', secretScheduleTitle), evt('e2', '评审会')]));
  const taskReaderLocal = makeTaskReader(
    taskSnapshot([
      taskItem('t1', '写周报', { description: 'SECRET_TASK_DESCRIPTION', result: { big: 'SECRET_RESULT' } }),
      taskItem('t2', secretTitle),
      taskItem('t3', '写周报（补充）'),
    ]),
  );
  const rawTaskCall = toolCall('get_task_state', { limit: 50 }, 'tc-task-1');
  const rawCalCall = toolCall('get_calendar_state', { limit: 50 }, 'tc-cal-1');
  const model = makeModel(
    { ok: true, content: null, toolCalls: [rawTaskCall] },
    (req, n) => {
      assert.equal(n, 2);
      assert.deepEqual(req.toolChoice, { type: 'function', function: { name: 'get_calendar_state' } });
      return { ok: true, content: null, toolCalls: [rawCalCall] };
    },
    (req, n) => {
      assert.equal(n, 3);
      assert.equal(req.toolChoice, 'auto');
      return { content: '你有三条写周报相关任务。', toolCalls: [] };
    },
  );

  const report = await runTurnShadowProbe(
    { actor: secretActor, text: '我的待办有哪些？', nowMs: NOW },
    { callModel: model, readScheduleState: reader, readTaskState: taskReaderLocal },
  );

  assert.deepEqual(report, {
    probeVersion: 1,
    mode: 'shadow',
    readOnly: true,
    ok: true,
    content: '你有三条写周报相关任务。',
    rounds: 2,
    reads: 2,
    modelCalls: 3,
    toolCalls: [
      { name: 'get_task_state', args: { limit: 50 }, ok: true },
      { name: 'get_calendar_state', args: { limit: 50 }, ok: true },
    ],
  });
  assert.deepEqual(Object.keys(report).sort(), [
    'content',
    'mode',
    'modelCalls',
    'ok',
    'probeVersion',
    'readOnly',
    'reads',
    'rounds',
    'toolCalls',
  ]);

  // 注入契约：两个 reader 各调用一次；actor/nowMs 来自调用方上下文，limit 固定 50。
  assert.equal(taskReaderLocal.calls.length, 1);
  assert.deepEqual(taskReaderLocal.calls[0], { actor: secretActor, opts: { nowMs: NOW, limit: 50 } });
  assert.equal(reader.calls.length, 1);
  assert.deepEqual(reader.calls[0], { actor: secretActor, opts: { nowMs: NOW, limit: 50 } });
  assert.equal(model.calls.length, 3);
  assert.deepEqual(model.calls.map((c) => c.toolChoice), [
    'required',
    { type: 'function', function: { name: 'get_calendar_state' } },
    'auto',
  ]);
  assert.deepEqual(model.calls[0].tools.map((t) => t.function.name), ['get_calendar_state', 'get_task_state']);

  // 回填给模型的 tool 结果只含白名单字段（任务 3 条 + 日程 2 条；完整快照不截断）。
  const toolMessages = model.calls[2].messages.filter((m) => m.role === 'tool');
  assert.equal(toolMessages.length, 2);
  assert.equal(toolMessages[0].tool_call_id, 'tc-task-1');
  assert.equal(toolMessages[1].tool_call_id, 'tc-cal-1');
  const taskResult = JSON.parse(toolMessages[0].content);
  assert.equal(taskResult.ok, true);
  assert.equal(taskResult.returned, 3);
  assert.equal(taskResult.tasks.length, 3);
  assert.equal(taskResult.tasks[0].id, 't1');
  assert.equal(taskResult.tasks[0].title, '写周报');
  assert.equal(taskResult.hasMore, false);
  assert.equal('description' in taskResult.tasks[0], false);
  assert.equal('result' in taskResult.tasks[0], false);
  assert.equal('events' in taskResult, false);
  const calResult = JSON.parse(toolMessages[1].content);
  assert.equal(calResult.ok, true);
  assert.equal(calResult.returned, 2);
  assert.deepEqual(calResult.events.map((e) => e.title), [secretScheduleTitle, '评审会']);

  // report 不含 actor、全量任务/日程/内部字段/密钥；只保留工具审计 args。
  assert.equal('actor' in report, false);
  const serialized = JSON.stringify(report);
  for (const secret of [secretActor, secretTitle, secretScheduleTitle, 'SECRET_TASK_DESCRIPTION', 'SECRET_RESULT', 't1', 't2', 'tasks']) {
    assert.equal(serialized.includes(secret), false, 'report 不应包含 ' + secret);
  }
});

// ============================ runTurnShadowProbe：业务失败透传 ============================

test('runTurnShadowProbe：TURN_TOOL_NOT_ALLOWED 透传安全失败（写工具被拒），0 读取、不返回 content', async () => {
  const reader = makeReader(snapshot([evt('e1', '秘密日程')]));
  const model = makeModel({ ok: true, content: 'SECRET_MODEL_TEXT', toolCalls: [toolCall('delete_event', { id: 'e1' }, 'tc-bad')] });

  const report = await runTurnShadowProbe(
    { actor: 'actor-1', text: '删掉日程', nowMs: NOW },
    { callModel: model, readScheduleState: reader, readTaskState: taskReader },
  );

  assert.equal(report.ok, false);
  assert.equal(report.code, 'TURN_TOOL_NOT_ALLOWED');
  assert.equal(report.message, '只读验证模式不允许调用工具「delete_event」；仅允许 get_calendar_state、get_task_state，未执行任何操作。');
  assert.deepEqual({ rounds: report.rounds, reads: report.reads, modelCalls: report.modelCalls }, { rounds: 0, reads: 0, modelCalls: 1 });
  assert.equal('content' in report, false);
  assert.equal('toolCalls' in report, false);
  assert.equal(reader.calls.length, 0);
  assert.equal(model.calls.length, 1);
  assert.equal(report.probeVersion, 1);
  assert.equal(report.mode, 'shadow');
  assert.equal(report.readOnly, true);

  const serialized = JSON.stringify(report);
  for (const secret of ['SECRET_MODEL_TEXT', '秘密日程', 'actor-1']) {
    assert.equal(serialized.includes(secret), false, '失败 report 不应包含 ' + secret);
  }
});

test('runTurnShadowProbe：TURN_TOOL_ARGS_INVALID 透传（未知参数，如试图指定 owner），整批 0 读取', async () => {
  const reader = makeReader(snapshot([evt('e1', '周会')]));
  const model = makeModel({
    ok: true,
    content: '',
    toolCalls: [toolCall('get_calendar_state', { owner: 'other-actor-SECRET' })],
  });

  const report = await runTurnShadowProbe(
    { actor: 'actor-1', text: '看看别人的日程', nowMs: NOW },
    { callModel: model, readScheduleState: reader, readTaskState: taskReader },
  );

  assert.equal(report.ok, false);
  assert.equal(report.code, 'TURN_TOOL_ARGS_INVALID');
  assert.equal(report.message, '工具参数无效：包含未知参数（仅允许 query、limit）；未读取日程。');
  assert.deepEqual({ rounds: report.rounds, reads: report.reads, modelCalls: report.modelCalls }, { rounds: 0, reads: 0, modelCalls: 1 });
  assert.equal(reader.calls.length, 0);
  assert.equal(model.calls.length, 1);
  assert.equal('content' in report, false);
  assert.equal('toolCalls' in report, false);
  assert.equal(JSON.stringify(report).includes('other-actor-SECRET'), false);
});

test('runTurnShadowProbe：TURN_READ_FAILED 透传固定安全文案，不透传原始异常/DB 路径/日程', async () => {
  const reader = makeReader(new Error('SQLITE_SECRET_PATH C:\\secret\\app.sqlite: database is locked'));
  const model = makeModel({ ok: true, content: '', toolCalls: [toolCall('get_calendar_state', {})] });

  const report = await runTurnShadowProbe(
    { actor: 'actor-1', text: '今天有什么安排？', nowMs: NOW },
    { callModel: model, readScheduleState: reader, readTaskState: taskReader },
  );

  assert.equal(report.ok, false);
  assert.equal(report.code, 'TURN_READ_FAILED');
  assert.equal(report.message, '读取当前日程或任务状态失败，未完成本轮回答。');
  assert.deepEqual({ rounds: report.rounds, reads: report.reads, modelCalls: report.modelCalls }, { rounds: 1, reads: 0, modelCalls: 1 });
  assert.equal('content' in report, false);
  assert.equal('toolCalls' in report, false);
  assert.equal(reader.calls.length, 1);
  assert.equal(model.calls.length, 1);

  const serialized = JSON.stringify(report);
  for (const secret of ['SQLITE_SECRET_PATH', 'app.sqlite', 'database is locked', 'Error:']) {
    assert.equal(serialized.includes(secret), false, '失败 report 不应包含原始异常：' + secret);
  }
});

test('runTurnShadowProbe：TURN_MODEL_FAILED 透传固定安全文案，不透传原始异常/密钥，且不读取日程', async () => {
  const reader = makeReader(snapshot([evt('e1', '周会')]));
  const model = makeModel(new Error('sk-live-SECRET-KEY-LEAK provider exploded at C:\\secret\\llm.js'));

  const report = await runTurnShadowProbe(
    { actor: 'actor-1', text: '今天有什么安排？', nowMs: NOW },
    { callModel: model, readScheduleState: reader, readTaskState: taskReader },
  );

  assert.equal(report.ok, false);
  assert.equal(report.code, 'TURN_MODEL_FAILED');
  assert.equal(report.message, '模型调用失败，未完成本轮回答。');
  assert.deepEqual({ rounds: report.rounds, reads: report.reads, modelCalls: report.modelCalls }, { rounds: 0, reads: 0, modelCalls: 1 });
  assert.equal(reader.calls.length, 0);
  assert.equal(model.calls.length, 1);
  assert.equal('content' in report, false);
  assert.equal('toolCalls' in report, false);

  const serialized = JSON.stringify(report);
  for (const secret of ['sk-live-SECRET-KEY-LEAK', 'provider exploded', 'llm.js', 'Error:']) {
    assert.equal(serialized.includes(secret), false, '失败 report 不应包含原始异常/密钥：' + secret);
  }
});

test('runTurnShadowProbe：TURN_REQUIRED_READ_MISSING 拒绝未读直接作答，不泄漏模型原文/日程', async () => {
  const secretAnswer = 'SECRET_DIRECT_ANSWER_未读直接作答';
  const reader = makeReader(snapshot([evt('e1', 'SECRET_SCHEDULE_TITLE')]));
  const model = makeModel({ ok: true, content: secretAnswer, toolCalls: [] });

  const report = await runTurnShadowProbe(
    { actor: 'actor-1', text: '今天有什么安排？', nowMs: NOW },
    { callModel: model, readScheduleState: reader, readTaskState: taskReader },
  );

  assert.equal(report.ok, false);
  assert.equal(report.code, 'TURN_REQUIRED_READ_MISSING');
  assert.equal(report.message, '模型未先读取当前日程和任务状态，已拒绝直接作答。');
  assert.deepEqual({ rounds: report.rounds, reads: report.reads, modelCalls: report.modelCalls }, { rounds: 0, reads: 0, modelCalls: 1 });
  assert.equal(reader.calls.length, 0);
  assert.equal(model.calls.length, 1);
  assert.equal('content' in report, false);
  assert.equal('toolCalls' in report, false);

  const serialized = JSON.stringify(report);
  for (const secret of [secretAnswer, 'SECRET_SCHEDULE_TITLE']) {
    assert.equal(serialized.includes(secret), false, '失败 report 不应包含模型原文/日程：' + secret);
  }
});

test('runTurnShadowProbe：默认上限生效，TURN_MAX_TOOL_ROUNDS 透传（最多 4 轮读取 + 第 5 次模型调用被拒）', async () => {
  const reader = makeReader(snapshot([evt('e1', '周会')]));
  const looping = () => ({ ok: true, content: '', toolCalls: [toolCall('get_calendar_state', {}, 'tc-loop')] });
  const model = makeModel(looping(), looping(), looping(), looping(), looping());

  const report = await runTurnShadowProbe(
    { actor: 'actor-1', text: '一直读', nowMs: NOW },
    { callModel: model, readScheduleState: reader, readTaskState: taskReader },
  );

  assert.equal(report.ok, false);
  assert.equal(report.code, 'TURN_MAX_TOOL_ROUNDS');
  assert.equal(report.message, '工具调用轮数超过上限（最多 4 轮），已停止。');
  assert.deepEqual({ rounds: report.rounds, reads: report.reads, modelCalls: report.modelCalls }, { rounds: 4, reads: 4, modelCalls: 5 });
  assert.equal(reader.calls.length, 4);
  assert.equal(model.calls.length, 5);
  assert.equal('content' in report, false);
  assert.equal('toolCalls' in report, false);
});

// ============================ runTurnShadowProbe：输入/依赖安全 ============================

test('runTurnShadowProbe：非法输入/未知键/注入覆盖/非法依赖 → 安全 SHADOW_INVALID_INPUT，不调用任何依赖、不回显入参', async () => {
  const secretActor = 'SECRET_INPUT_ACTOR_4242';
  const reader = makeReader(snapshot([]));
  const model = makeModel({ ok: true, content: 'SHOULD_NOT_RUN', toolCalls: [] });
  const valid = { actor: secretActor, text: 'hi', nowMs: NOW };
  const cases = [
    ['null', null],
    ['数组', [valid]],
    ['字符串', 'x'],
    ['数字', 1],
    ['缺 actor', { text: 'hi', nowMs: NOW }],
    ['缺 text', { actor: secretActor, nowMs: NOW }],
    ['空 actor', { actor: '   ', text: 'hi', nowMs: NOW }],
    ['actor 非字符串', { actor: 123, text: 'hi', nowMs: NOW }],
    ['actor 过长', { actor: 'a'.repeat(TURN_SHADOW_PROBE_MAX_ACTOR_LENGTH + 1), text: 'hi', nowMs: NOW }],
    ['空 text', { actor: secretActor, text: '  ', nowMs: NOW }],
    ['text 非字符串', { actor: secretActor, text: 42, nowMs: NOW }],
    ['未知顶层键', { ...valid, extra: 'SECRET_EXTRA' }],
    ['input 注入 callModel', { ...valid, callModel: model }],
    ['input 注入 reader', { ...valid, readScheduleState: reader, readTaskState: taskReader }],
    ['input 注入 task reader', { ...valid, readTaskState: reader }],
    ['input 注入 maxToolRounds', { ...valid, maxToolRounds: 99 }],
    ['history 非数组', { ...valid, history: 'SECRET_HISTORY' }],
    ['nowMs 字符串', { ...valid, nowMs: 'SECRET_NOW' }],
    ['nowMs null', { ...valid, nowMs: null }],
    ['nowMs 极端值', { ...valid, nowMs: 8.64e15 }],
    ['nowMs NaN', { ...valid, nowMs: Number.NaN }],
    ['nowMs Infinity', { ...valid, nowMs: Number.POSITIVE_INFINITY }],
  ];

  for (const [label, input] of cases) {
    const report = await runTurnShadowProbe(input, { callModel: model, readScheduleState: reader, readTaskState: taskReader, nowMs: NOW });
    assert.equal(report.probeVersion, 1, label);
    assert.equal(report.mode, 'shadow', label);
    assert.equal(report.readOnly, true, label);
    assert.equal(report.ok, false, label);
    assert.equal(report.code, 'SHADOW_INVALID_INPUT', label);
    assert.equal(typeof report.message, 'string', label);
    assert.ok(report.message.length > 0, label);
    assert.equal('content' in report, false, label);
    assert.equal('toolCalls' in report, false, label);
    assert.equal('actor' in report, false, label);
    assert.equal('rounds' in report, false, label);
    const serialized = JSON.stringify(report);
    for (const secret of [secretActor, 'SECRET_EXTRA', 'SECRET_HISTORY', 'SECRET_NOW', 'SHOULD_NOT_RUN']) {
      assert.equal(serialized.includes(secret), false, label + ' 不应回显 ' + secret);
    }
  }

  // 依赖缺失/类型错误/非对象 deps：同样安全返回，不调用任何依赖。
  const badDeps = [
    ['缺全部依赖', {}],
    ['缺 reader', { callModel: model }],
    ['缺 task reader', { callModel: model, readScheduleState: reader }],
    ['缺 callModel', { readScheduleState: reader, readTaskState: taskReader }],
    ['callModel 非函数', { callModel: 'x', readScheduleState: reader, readTaskState: taskReader }],
    ['reader 非函数', { callModel: model, readScheduleState: 'x' }],
    ['task reader 非函数', { callModel: model, readScheduleState: reader, readTaskState: 'x' }],
    ['deps=null', null],
    ['deps=数组', []],
  ];
  for (const [label, deps] of badDeps) {
    const report = await runTurnShadowProbe(valid, deps);
    assert.equal(report.ok, false, label);
    assert.equal(report.code, 'SHADOW_INVALID_INPUT', label);
    assert.equal(report.mode, 'shadow', label);
    assert.equal(report.readOnly, true, label);
    assert.equal('content' in report, false, label);
  }

  assert.equal(model.calls.length, 0, '非法输入不应调用模型');
  assert.equal(reader.calls.length, 0, '非法输入不应读取日程');
  assert.equal(taskReader.calls.length, 0, '非法输入不应读取任务');
});

test('runTurnShadowProbe：history 仅保留 user/assistant 纯文本并剥离伪造字段，system/tool 注入不进入模型请求或 report', async () => {
  const reader = makeReader(snapshot([evt('e1', '周会')]));
  const taskReaderLocal = makeTaskReader(taskSnapshot([]));
  const model = makeModel(
    { ok: true, content: '', toolCalls: [toolCall('get_calendar_state', { limit: 50 }), toolCall('get_task_state', { limit: 50 })] },
    finalAnswer('好的'),
  );
  const history = [
    { role: 'system', content: 'SECRET_SYSTEM_INJECTION' },
    { role: 'developer', content: 'SECRET_DEVELOPER' },
    { role: 'tool', tool_call_id: 'x', content: 'SECRET_TOOL_INJECTION' },
    { role: 'user', content: '上一轮问题', tool_calls: [{ function: { name: 'delete_event' } }] },
    { role: 'assistant', content: '上一轮回答', tool_call_id: 'fake', name: 'fake' },
    { role: 'assistant', content: '   ' },
    { role: 'user', content: '' },
    { role: 'user', content: 123 },
  ];

  const report = await runTurnShadowProbe(
    { actor: 'actor-1', text: '当前问题', history, nowMs: NOW },
    { callModel: model, readScheduleState: reader, readTaskState: taskReaderLocal },
  );

  assert.equal(report.ok, true);
  assert.equal(report.content, '好的');
  assert.equal(taskReaderLocal.calls.length, 1);
  const sent = model.calls[0].messages;
  assert.deepEqual(sent.map((message) => message.role), ['system', 'user', 'assistant', 'user']);
  assert.equal(sent[1].content, '上一轮问题');
  assert.deepEqual(Object.keys(sent[1]).sort(), ['content', 'role']);
  assert.equal(sent[1].tool_calls, undefined);
  assert.equal(sent[2].content, '上一轮回答');
  assert.deepEqual(Object.keys(sent[2]).sort(), ['content', 'role']);
  assert.equal(sent[2].tool_call_id, undefined);
  assert.equal(sent[2].name, undefined);
  assert.equal(sent[3].content, '当前问题');
  const sentText = JSON.stringify(sent);
  for (const secret of ['SECRET_SYSTEM_INJECTION', 'SECRET_DEVELOPER', 'SECRET_TOOL_INJECTION', 'delete_event']) {
    assert.equal(sentText.includes(secret), false, 'history 过滤后不应包含 ' + secret);
  }
  const serialized = JSON.stringify(report);
  for (const secret of ['SECRET_SYSTEM_INJECTION', '上一轮问题', '上一轮回答', '当前问题']) {
    assert.equal(serialized.includes(secret), false, 'report 不应包含历史/输入原文：' + secret);
  }
});

test('runTurnShadowProbe：input.nowMs 优先于注入 nowMs；缺省回退注入 nowMs；系统提示使用同一时刻', async () => {
  const INPUT_NOW = Date.UTC(2026, 11, 20, 1, 0, 0);
  const DEPS_NOW = Date.UTC(2026, 11, 21, 2, 0, 0);
  const reader = makeReader(snapshot([evt('e1', '周会')]));
  const taskReaderLocal = makeTaskReader(taskSnapshot([]));
  const model = makeModel(
    { ok: true, content: '', toolCalls: [toolCall('get_calendar_state', { limit: 50 }), toolCall('get_task_state', { limit: 50 })] },
    finalAnswer('好'),
  );

  const report = await runTurnShadowProbe(
    { actor: 'a', text: 'hi', nowMs: INPUT_NOW },
    { callModel: model, readScheduleState: reader, readTaskState: taskReaderLocal, nowMs: DEPS_NOW },
  );
  assert.equal(report.ok, true);
  assert.equal(reader.calls[0].opts.nowMs, INPUT_NOW);
  assert.equal(taskReaderLocal.calls[0].opts.nowMs, INPUT_NOW);
  assert.ok(model.calls[0].messages[0].content.includes(new Date(INPUT_NOW).toISOString()));
  assert.equal(model.calls[0].messages[0].content.includes(new Date(DEPS_NOW).toISOString()), false);

  const reader2 = makeReader(snapshot([]));
  const taskReaderLocal2 = makeTaskReader(taskSnapshot([]));
  const model2 = makeModel(
    { ok: true, content: '', toolCalls: [toolCall('get_calendar_state', { limit: 50 }), toolCall('get_task_state', { limit: 50 })] },
    finalAnswer('好'),
  );
  const report2 = await runTurnShadowProbe(
    { actor: 'a', text: 'hi' },
    { callModel: model2, readScheduleState: reader2, readTaskState: taskReaderLocal2, nowMs: DEPS_NOW },
  );
  assert.equal(report2.ok, true);
  assert.equal(reader2.calls[0].opts.nowMs, DEPS_NOW);
  assert.equal(taskReaderLocal2.calls[0].opts.nowMs, DEPS_NOW);
  assert.ok(model2.calls[0].messages[0].content.includes(new Date(DEPS_NOW).toISOString()));
});

test('runTurnShadowProbe：只触碰注入 reader/callModel，不打开真实 SQLite（globalThis.__todaySqlite 保持未设置），不修改入参', async () => {
  assert.equal(globalThis.__todaySqlite, undefined);
  const reader = makeReader(snapshot([evt('e1', '周会')]));
  const taskReaderLocal = makeTaskReader(taskSnapshot([]));
  const model = makeModel(
    { ok: true, content: '', toolCalls: [toolCall('get_calendar_state', { limit: 50 }), toolCall('get_task_state', { limit: 50 })] },
    finalAnswer('好'),
  );
  const input = Object.freeze({ actor: 'actor-1', text: '今天？', nowMs: NOW });
  const deps = Object.freeze({ callModel: model, readScheduleState: reader, readTaskState: taskReaderLocal });

  const report = await runTurnShadowProbe(input, deps);

  assert.equal(report.ok, true);
  assert.equal(globalThis.__todaySqlite, undefined, '注入路径不应触发真实 DB 单例');
  assert.equal(reader.calls.length, 1);
  assert.equal(taskReaderLocal.calls.length, 1);
  assert.equal(model.calls.length, 2);
  assert.deepEqual(input, { actor: 'actor-1', text: '今天？', nowMs: NOW });
  assert.equal(Object.keys(deps).length, 3);
});

// ============================ 静态边界 ============================

test('静态边界：probe 仅依赖 node:url 与五个现有模块；无 fs/DB/网络/写入依赖；两个真实 reader 只在 CLI 注入；头部声明手动/非生产/非 A-B/64KiB', () => {
  const code = stripComments(PROBE_SOURCE);
  const specs = importSpecifiers(code);
  assert.equal(specs.length, 6, '静态 + 动态 import 说明符应恰好 6 个：' + specs.join(', '));
  assert.deepEqual(
    [...specs].sort(),
    [
      '../lib/llm.js',
      '../server/tomorrow/readModels/turnState.js',
      '../server/tomorrow/turnEngine/loop.js',
      '../server/tomorrow/turnEngine/shadow.js',
      '../server/tomorrow/turnEngine/taskState.js',
      'node:url',
    ].sort(),
  );
  assert.equal(new Set(specs).size, 6, '不应重复 import 同一模块');

  // 明确不允许文件写入/DB/子进程/网络依赖（stdout/stderr.write 与 process.stdin 是 CLI 必要 IO，不在禁用项内）。
  for (const forbidden of [
    'node:fs',
    'node:child_process',
    'node:net',
    'node:http',
    'node:https',
    'node:sqlite',
    'writeFile',
    'appendFile',
    'createWriteStream',
    'mkdirSync',
    'mkdir(',
    'rmSync',
    'unlinkSync',
    'renameSync',
    'copyFileSync',
    'DatabaseSync',
    'ensureSqlite',
    'insertScheduleEvent',
    'updateScheduleEvent',
    'softDeleteScheduleEvent',
    'execSync',
    'spawnSync',
    'spawn(',
    'fetch(',
    'process.exit(',
  ]) {
    assert.equal(code.includes(forbidden), false, 'probe 不应包含 ' + forbidden);
  }

  // 只读管线：先 validateReadOnlyTurnInput，再 runShadowReadOnlyTurn；真实 complete/reader 只在 CLI 注入。
  assert.match(code, /import\('\.\.\/server\/tomorrow\/turnEngine\/loop\.js'\)/);
  assert.match(code, /import\('\.\.\/server\/tomorrow\/turnEngine\/shadow\.js'\)/);
  assert.match(code, /import\('\.\.\/lib\/llm\.js'\)/);
  assert.match(code, /import\('\.\.\/server\/tomorrow\/readModels\/turnState\.js'\)/);
  assert.match(code, /import\('\.\.\/server\/tomorrow\/turnEngine\/taskState\.js'\)/);
  assert.match(code, /validateReadOnlyTurnInput\(options\)/);
  assert.match(code, /runShadowReadOnlyTurn\(prepared\.options\)/);
  assert.match(code, /callModel:\s*real\.complete/);
  assert.match(code, /readScheduleState:\s*real\.readTurnScheduleState/);
  assert.match(code, /readTaskState:\s*real\.readTurnTaskState/);
  assert.match(code, /const readTaskState = depsObj\.readTaskState/);
  assert.match(code, /readScheduleState,\s*readTaskState,/);
  // 直接执行守卫：import 不执行 main。
  assert.match(code, /import\.meta\.url === pathToFileURL\(entry\)\.href/);
  assert.match(code, /if \(isDirectExecution\(\)\) \{\s*await main\(\);\s*\}/);

  // 诊断静默仅限 CLI main 专用 helper：loadProbeCore/loadRealProbeDeps 与导出 runTurnShadowProbe 不修改
  // process.emitWarning / console.*，因此导出函数调用方的并发 warning/console 不会被吞。
  const loaderRegion = code.slice(code.indexOf('let corePromise'), code.indexOf('function parseProbeInput(raw)'));
  const exportedRegion = code.slice(
    code.indexOf('export async function runTurnShadowProbe'),
    code.indexOf('function hasDeepSeekKey(env = process.env)'),
  );
  for (const [label, region] of [
    ['loadProbeCore/loadRealProbeDeps', loaderRegion],
    ['exported runTurnShadowProbe', exportedRegion],
  ]) {
    assert.ok(region.length > 0, label + ' 区域应存在');
    assert.equal(region.includes('process.emitWarning'), false, label + ' 不应触碰 process.emitWarning');
    assert.equal(region.includes('console.'), false, label + ' 不应触碰 console');
    assert.equal(region.includes('withCli'), false, label + ' 不应调用 CLI 专用静默 helper');
  }
  // 全文件只在两个 CLI main 专用 helper 内各「替换 + finally 恢复」一次诊断函数；导出路径无替换。
  assert.equal((code.match(/process\.emitWarning\s*=/g) || []).length, 2, 'process.emitWarning 仅允许在 withCliEmitWarningSilenced 中替换一次并恢复一次');
  assert.equal((code.match(/console\.error\s*=/g) || []).length, 2, 'console.error 仅允许在 withCliConsoleSilenced 中替换一次并恢复一次');
  assert.equal((code.match(/console\.warn\s*=/g) || []).length, 2, 'console.warn 仅允许在 withCliConsoleSilenced 中替换一次并恢复一次');
  assert.equal((code.match(/console\.log\s*=/g) || []).length, 2, 'console.log 仅允许在 withCliConsoleSilenced 中替换一次并恢复一次');
  assert.match(code, /export async function withCliEmitWarningSilenced\(run\)/);
  assert.match(code, /export async function withCliConsoleSilenced\(run\)/);
  assert.equal((code.match(/withCliEmitWarningSilenced\(/g) || []).length, 2, 'emitWarning 窗口：1 处定义 + 1 处 main 调用');
  assert.equal((code.match(/withCliConsoleSilenced\(/g) || []).length, 2, 'console 窗口：1 处定义 + 1 处 main 调用');
  // CLI main 的诊断窗口必须包住真实依赖加载 + runTurnShadowProbe 的真实 complete 调用；结果在窗口外输出。
  const mainRegion = code.slice(code.indexOf('async function main()'), code.indexOf('function isDirectExecution()'));
  assert.ok(mainRegion.length > 0, 'main 区域应存在');
  assert.match(mainRegion, /withCliEmitWarningSilenced\(async \(\) =>/);
  assert.match(mainRegion, /withCliConsoleSilenced\(async \(\) =>/);
  assert.match(mainRegion, /real = await loadRealProbeDeps\(\)/);
  assert.match(mainRegion, /report = await runTurnShadowProbe\(parsed,/);
  // 两个窗口均使用 finally 恢复原函数；且 provider 失败不改变退出码（业务失败仍输出 report）。
  assert.equal((code.match(/finally \{\s*process\.emitWarning = originalEmitWarning;\s*\}/) || []).length, 1);
  assert.equal((code.match(/finally \{\s*console\.error = originalError;\s*console\.warn = originalWarn;\s*console\.log = originalLog;\s*\}/) || []).length, 1);
  assert.match(code, /if \(!report \|\| typeof report !== 'object' \|\| report\.code === 'SHADOW_INVALID_INPUT'\)/);

  // 常量口径。
  assert.equal(TURN_SHADOW_PROBE_VERSION, 1);
  assert.equal(TURN_SHADOW_PROBE_MODE, 'shadow');
  assert.equal(TURN_SHADOW_PROBE_MAX_STDIN_BYTES, 64 * 1024);
  assert.equal(TURN_SHADOW_PROBE_MAX_ACTOR_LENGTH, 256);
  assert.deepEqual([...TURN_SHADOW_PROBE_INPUT_KEYS], ['actor', 'text', 'history', 'nowMs']);
  assert.equal(Object.isFrozen(TURN_SHADOW_PROBE_ERRORS), true);

  // 头部文档：手动探针 / 非生产接线 / 非 A-B 自动对比 / 不自动启动 / 不返回用户路径 / 隔离 STORE_DATA_DIR / 密钥与环境 / ensure 口径。
  for (const phrase of [
    '手动只读 shadow 探针',
    '非生产接线',
    '不是生产 shadow hook',
    'A/B 自动对比',
    '不自动启动',
    '不返回用户路径',
    'STORE_DATA_DIR',
    'DEEPSEEK_API_KEY',
    'REAL_MODEL_ENABLED',
    'eventStore ensure',
    '64KiB',
    'import.meta.url',
    '真实 provider 失败',
    'console.error/warn',
    'runTurnShadowProbe 不修改',
    'get_task_state',
    'readTurnTaskState',
  ]) {
    assert.equal(PROBE_SOURCE.includes(phrase), true, '头部文档应包含：' + phrase);
  }
});

// ============================ CLI spawn：配置 / 输入 / 超限 / import 守卫 ============================

test('CLI：无 DEEPSEEK_API_KEY → 固定 stderr、exit 2、stdout 空；不回显输入；不创建 STORE_DATA_DIR', async (t) => {
  const tmp = makeProbeTemp();
  t.after(tmp.cleanup);
  const env = cleanEnv({ STORE_DATA_DIR: tmp.storeDir });
  assert.equal(env.DEEPSEEK_API_KEY, undefined);
  assert.equal(env.REAL_MODEL_ENABLED, undefined);
  const secretInput = JSON.stringify({ actor: 'actor-CLI-SECRET-ACTOR', text: 'SECRET_CLI_TEXT_今天有什么安排' });

  const result = await runCli(secretInput, env);

  assert.equal(result.code, 2);
  assert.equal(result.signal, null);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, TURN_SHADOW_PROBE_ERRORS.CONFIG + '\n');
  for (const secret of ['actor-CLI-SECRET-ACTOR', 'SECRET_CLI_TEXT', FAKE_KEY]) {
    assert.equal((result.stdout + result.stderr).includes(secret), false, 'CLI 输出不应包含 ' + secret);
  }
  assert.equal(existsSync(tmp.storeDir), false, '无 key 时不应创建 STORE_DATA_DIR');
});

test('CLI：key 与 REAL_MODEL_ENABLED=1 任一缺失/不合规都按未配置拒绝（固定 stderr、exit 2、不建库、不泄漏 key）', async (t) => {
  const tmp = makeProbeTemp();
  t.after(tmp.cleanup);
  const input = JSON.stringify({ actor: 'actor-a', text: 'hi' });
  const variants = [
    ['无 key 无开关', { STORE_DATA_DIR: tmp.storeDir }],
    ['有 key 无开关', { STORE_DATA_DIR: tmp.storeDir, DEEPSEEK_API_KEY: FAKE_KEY }],
    ['无 key 有开关', { STORE_DATA_DIR: tmp.storeDir, REAL_MODEL_ENABLED: '1' }],
    ['key 非 sk- 前缀', { STORE_DATA_DIR: tmp.storeDir, DEEPSEEK_API_KEY: 'not-sk-key', REAL_MODEL_ENABLED: '1' }],
    ['开关非 1', { STORE_DATA_DIR: tmp.storeDir, DEEPSEEK_API_KEY: FAKE_KEY, REAL_MODEL_ENABLED: 'true' }],
  ];
  for (const [label, extra] of variants) {
    const result = await runCli(input, cleanEnv(extra));
    assert.equal(result.code, 2, label);
    assert.equal(result.stdout, '', label);
    assert.equal(result.stderr, TURN_SHADOW_PROBE_ERRORS.CONFIG + '\n', label);
    assert.equal(result.stderr.includes(FAKE_KEY), false, label);
    assert.equal(result.stderr.includes('not-sk-key'), false, label);
    assert.equal(existsSync(tmp.storeDir), false, label + ' 不应创建 STORE_DATA_DIR');
  }
});

test('CLI：无 key 时配置错误优先于 stdin 解析（不解析/不回显非法输入、不建库）', async (t) => {
  const tmp = makeProbeTemp();
  t.after(tmp.cleanup);
  const result = await runCli('{bad json SECRET_CONFIG_PRIORITY', cleanEnv({ STORE_DATA_DIR: tmp.storeDir }));

  assert.equal(result.code, 2);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, TURN_SHADOW_PROBE_ERRORS.CONFIG + '\n');
  assert.equal(result.stderr.includes('SECRET_CONFIG_PRIORITY'), false);
  assert.equal(existsSync(tmp.storeDir), false);
});

test('CLI：非法 stdin（坏 JSON/空输入/数组/非对象/未知顶层键）→ 固定 stderr、exit 2、不回显、不建库、不进入模型', async (t) => {
  const tmp = makeProbeTemp();
  t.after(tmp.cleanup);
  const env = fakeKeyEnv(tmp.storeDir);
  const cases = [
    ['空输入', ''],
    ['仅空白', '   \n\t '],
    ['坏 JSON', '{"actor": "a", "text": "SECRET_BAD_JSON'],
    ['数组', '[{"actor":"a","text":"hi"}]'],
    ['null', 'null'],
    ['字符串', '"SECRET_STRING_INPUT"'],
    ['数字', '123'],
    ['布尔', 'true'],
    ['未知顶层键', JSON.stringify({ actor: 'a', text: 'hi', extra: 'SECRET_EXTRA_VALUE' })],
    ['顶层多对象拼接', JSON.stringify({ actor: 'a', text: 'hi' }) + JSON.stringify({ actor: 'b', text: 'yo' })],
  ];
  for (const [label, input] of cases) {
    const result = await runCli(input, env);
    assert.equal(result.code, 2, label);
    assert.equal(result.signal, null, label);
    assert.equal(result.stdout, '', label);
    assert.equal(result.stderr, TURN_SHADOW_PROBE_ERRORS.INPUT + '\n', label);
    for (const secret of ['SECRET_BAD_JSON', 'SECRET_STRING_INPUT', 'SECRET_EXTRA_VALUE', FAKE_KEY]) {
      assert.equal((result.stdout + result.stderr).includes(secret), false, label + ' 不应回显 ' + secret);
    }
    assert.equal(existsSync(tmp.storeDir), false, label + ' 不应创建 STORE_DATA_DIR');
  }
});

test('CLI：非法字段（缺失/空白/超长 actor、空白 text、坏 history、坏 nowMs）→ 固定 stderr、exit 2、不回显、不建库', async (t) => {
  const tmp = makeProbeTemp();
  t.after(tmp.cleanup);
  const env = fakeKeyEnv(tmp.storeDir);
  const cases = [
    ['缺 actor', JSON.stringify({ text: 'hi' })],
    ['缺 text', JSON.stringify({ actor: 'a' })],
    ['空白 actor', JSON.stringify({ actor: '   ', text: 'hi' })],
    ['空白 text', JSON.stringify({ actor: 'a', text: ' \t ' })],
    ['actor 非字符串', JSON.stringify({ actor: 123, text: 'hi' })],
    ['text 非字符串', JSON.stringify({ actor: 'a', text: 123 })],
    ['actor 过长', JSON.stringify({ actor: 'a'.repeat(TURN_SHADOW_PROBE_MAX_ACTOR_LENGTH + 1), text: 'hi' })],
    ['history 字符串', JSON.stringify({ actor: 'a', text: 'hi', history: 'SECRET_HISTORY_VALUE' })],
    ['history 对象', JSON.stringify({ actor: 'a', text: 'hi', history: { role: 'user', content: 'x' } })],
    ['nowMs 字符串', JSON.stringify({ actor: 'a', text: 'hi', nowMs: 'SECRET_NOW_VALUE' })],
    ['nowMs null', JSON.stringify({ actor: 'a', text: 'hi', nowMs: null })],
    ['nowMs 极端值', JSON.stringify({ actor: 'a', text: 'hi', nowMs: 8.64e15 })],
    ['nowMs 溢出 Infinity', '{"actor":"a","text":"hi","nowMs":1e309}'],
  ];
  for (const [label, input] of cases) {
    const result = await runCli(input, env);
    assert.equal(result.code, 2, label);
    assert.equal(result.signal, null, label);
    assert.equal(result.stdout, '', label);
    assert.equal(result.stderr, TURN_SHADOW_PROBE_ERRORS.INPUT + '\n', label);
    for (const secret of ['SECRET_HISTORY_VALUE', 'SECRET_NOW_VALUE', FAKE_KEY]) {
      assert.equal((result.stdout + result.stderr).includes(secret), false, label + ' 不应回显 ' + secret);
    }
    assert.equal(existsSync(tmp.storeDir), false, label + ' 不应创建 STORE_DATA_DIR');
  }
});

test('CLI：stdin 超过 64KiB → 固定 stderr（不读取日程/不调模型/不回显）、exit 2、不建库', async (t) => {
  const tmp = makeProbeTemp();
  t.after(tmp.cleanup);
  const env = fakeKeyEnv(tmp.storeDir);
  const marker = 'SECRET_OVERSIZE_MARKER_1234567890';
  const huge = JSON.stringify({ actor: 'actor-a', text: marker + 'x'.repeat(TURN_SHADOW_PROBE_MAX_STDIN_BYTES) });
  assert.ok(Buffer.byteLength(huge, 'utf8') > TURN_SHADOW_PROBE_MAX_STDIN_BYTES, '测试输入应超过 64KiB');

  const result = await runCli(huge, env);

  assert.equal(result.code, 2);
  assert.equal(result.signal, null);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, TURN_SHADOW_PROBE_ERRORS.STDIN_TOO_LARGE + '\n');
  assert.equal(result.stderr.includes(marker), false);
  assert.equal(result.stderr.includes('xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'), false);
  assert.equal(existsSync(tmp.storeDir), false, '超限输入不应创建 STORE_DATA_DIR');
});

test('CLI：import 不执行 main（不读 stdin/不建库/无 key 也成功），可导出 runTurnShadowProbe，且无 stderr 警告噪声', async (t) => {
  const tmp = makeProbeTemp();
  t.after(tmp.cleanup);
  const moduleUrl = pathToFileURL(SCRIPT_PATH).href;
  const code =
    'const m = await import(' +
    JSON.stringify(moduleUrl) +
    '); console.log(JSON.stringify({ fn: typeof m.runTurnShadowProbe, version: m.TURN_SHADOW_PROBE_VERSION, mode: m.TURN_SHADOW_PROBE_MODE, max: m.TURN_SHADOW_PROBE_MAX_STDIN_BYTES }));';

  const result = await spawnNode(['--input-type=module', '-e', code], {
    env: cleanEnv({ STORE_DATA_DIR: tmp.storeDir }),
    input: '',
  });

  assert.equal(result.code, 0);
  assert.equal(result.signal, null);
  assert.equal(result.stderr, '', 'import 阶段不应有 Node 警告或错误输出');
  assert.deepEqual(JSON.parse(result.stdout), { fn: 'function', version: 1, mode: 'shadow', max: 65536 });
  assert.equal(existsSync(tmp.storeDir), false, '单纯 import 不应创建 STORE_DATA_DIR');
});

// ============================ CLI：可控 provider 失败（本地不可达端口）与诊断静默窗口 ============================

test('CLI：可控 provider 失败（本地不可达端口）→ exit0 单行安全 report；stderr 为空，无 [llm]/raw/fetch failed/actor/text/key/端口/日程；不建库', async (t) => {
  const tmp = makeProbeTemp();
  t.after(tmp.cleanup);
  const port = await getClosedLocalPort();
  assert.ok(Number.isInteger(port) && port > 0, '应取得本地已关闭端口');
  const secretActor = 'actor-CLI-PROVIDER-SECRET-9001';
  const secretText = 'SECRET_PROVIDER_TEXT_今天有什么安排？';
  const secretKey = 'sk-provider-failure-secret-9001';
  const secretScheduleTitle = 'SECRET_PROVIDER_SCHEDULE_NEVER_READ';
  const env = cleanEnv({
    STORE_DATA_DIR: tmp.storeDir,
    DEEPSEEK_API_KEY: secretKey,
    REAL_MODEL_ENABLED: '1',
    DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + port,
    LLM_RETRY_DELAYS_MS: '0',
    LLM_COMPLETE_TIMEOUT_MS: '1500',
  });
  const input = JSON.stringify({ actor: secretActor, text: secretText, nowMs: NOW });

  const result = await runCli(input, env);

  // 业务失败仍以安全 report 为准（exit0），而不是把 provider 异常打成 stderr/exit2。
  assert.equal(result.code, 0);
  assert.equal(result.signal, null);
  assert.equal(result.stderr, '', 'provider 失败时 CLI stderr 必须为空（lib/llm 的 [llm] 诊断被 main 窗口静默）');
  assert.ok(result.stdout.endsWith('\n'), 'stdout 应为单行 JSON（带换行）');
  const lines = result.stdout.trim().split('\n');
  assert.equal(lines.length, 1, 'stdout 必须只有一行 report，不应混入其他输出');
  const report = JSON.parse(lines[0]);
  assert.deepEqual(report, {
    probeVersion: 1,
    mode: 'shadow',
    readOnly: true,
    ok: false,
    code: 'TURN_MODEL_FAILED',
    // lib/llm.complete 失败返回 {ok:false,...} → loop 固定安全文案（不透传 provider 原始 message）。
    message: '模型响应 ok 非法（仅 undefined 或 true 可继续），未完成本轮回答。',
    rounds: 0,
    reads: 0,
    modelCalls: 1,
  });
  assert.equal('content' in report, false);
  assert.equal('toolCalls' in report, false);
  assert.equal('actor' in report, false);

  // 合并检查 stdout/stderr：不得出现 lib 诊断、原始 fetch/网络异常、请求元数据、actor/text/key/日程/本地端口。
  const combined = result.stdout + result.stderr;
  const combinedLower = combined.toLowerCase();
  for (const forbidden of [
    '[llm]',
    'fetch failed',
    'provider error',
    'provider_error',
    'provider timeout',
    'provider_timeout',
    'econnrefused',
    'econnreset',
    'und_err',
    'error:',
    '"error"',
    'transport',
    'request',
    'circuit',
    '127.0.0.1',
    String(port),
    secretActor,
    secretText,
    secretKey,
    secretScheduleTitle,
    '"events"',
  ]) {
    assert.equal(combinedLower.includes(forbidden.toLowerCase()), false, 'provider 失败输出不应包含 ' + forbidden);
  }
  // provider 失败发生在任何工具调用/读取之前：不应触发既有 eventStore ensure，也不应创建 STORE_DATA_DIR。
  assert.equal(existsSync(tmp.storeDir), false, 'provider 失败不应创建 STORE_DATA_DIR');
});

test('CLI main 诊断窗口 helper：withCliEmitWarningSilenced 仅静默 emitWarning，成功/抛错后都恢复，不动 console', async () => {
  const originalEmitWarning = process.emitWarning;
  const originalError = console.error;
  const originalWarn = console.warn;
  const originalLog = console.log;
  let inside = null;

  const value = await withCliEmitWarningSilenced(async () => {
    inside = {
      emitReplaced: process.emitWarning !== originalEmitWarning,
      consoleUntouched: console.error === originalError && console.warn === originalWarn && console.log === originalLog,
    };
    process.emitWarning('PROBE_SHOULD_NOT_BE_EMITTED'); // 被临时静默，不应打出警告
    return 42;
  });

  assert.equal(value, 42);
  assert.deepEqual(inside, { emitReplaced: true, consoleUntouched: true });
  assert.equal(process.emitWarning, originalEmitWarning);
  assert.equal(console.error, originalError);
  assert.equal(console.warn, originalWarn);
  assert.equal(console.log, originalLog);

  await assert.rejects(
    () =>
      withCliEmitWarningSilenced(async () => {
        throw new Error('emit-window-boom');
      }),
    /emit-window-boom/,
  );
  assert.equal(process.emitWarning, originalEmitWarning, '抛错后 finally 必须恢复 process.emitWarning');
  assert.equal(console.error, originalError);
});

test('CLI main 诊断窗口 helper：withCliConsoleSilenced 仅静默 console.error/warn/log，成功/抛错后都恢复，不动 emitWarning', async () => {
  const originalEmitWarning = process.emitWarning;
  const originalError = console.error;
  const originalWarn = console.warn;
  const originalLog = console.log;
  let inside = null;

  const value = await withCliConsoleSilenced(async () => {
    inside = {
      errorReplaced: console.error !== originalError,
      warnReplaced: console.warn !== originalWarn,
      logReplaced: console.log !== originalLog,
      emitUntouched: process.emitWarning === originalEmitWarning,
    };
    // 被临时静默：以下三行不应出现在测试输出/stderr。
    console.error('PROBE_SHOULD_NOT_PRINT_ERROR');
    console.warn('PROBE_SHOULD_NOT_PRINT_WARN');
    console.log('PROBE_SHOULD_NOT_PRINT_LOG');
    return 'ok';
  });

  assert.equal(value, 'ok');
  assert.deepEqual(inside, { errorReplaced: true, warnReplaced: true, logReplaced: true, emitUntouched: true });
  assert.equal(console.error, originalError);
  assert.equal(console.warn, originalWarn);
  assert.equal(console.log, originalLog);
  assert.equal(process.emitWarning, originalEmitWarning);

  await assert.rejects(
    () =>
      withCliConsoleSilenced(async () => {
        throw new Error('console-window-boom');
      }),
    /console-window-boom/,
  );
  assert.equal(console.error, originalError, '抛错后 finally 必须恢复 console.error');
  assert.equal(console.warn, originalWarn, '抛错后 finally 必须恢复 console.warn');
  assert.equal(console.log, originalLog, '抛错后 finally 必须恢复 console.log');
  assert.equal(process.emitWarning, originalEmitWarning);
});

test('exported runTurnShadowProbe 不吞并发 warning/console：调用期间原函数保持不变，自定义 warning 事件仍送达', async (t) => {
  const tmp = makeProbeTemp();
  t.after(tmp.cleanup);
  const moduleUrl = pathToFileURL(SCRIPT_PATH).href;
  const marker = 'probe-concurrent-warning-marker-7788';
  const childCode = [
    'const m = await import(' + JSON.stringify(moduleUrl) + ');',
    'const originalEmit = process.emitWarning;',
    'const originalError = console.error;',
    'const originalWarn = console.warn;',
    'const originalLog = console.log;',
    'const marker = ' + JSON.stringify(marker) + ';',
    'let warningSeen = null;',
    'const warningPromise = new Promise((resolve) => {',
    '  process.on("warning", (w) => { if (w && w.message === marker) { warningSeen = w.name; resolve(w.message); } });',
    '});',
    'let calls = 0;',
    'let identity = null;',
    'const callModel = async () => {',
    '  calls += 1;',
    '  if (calls === 1) {',
    '    identity = { emit: process.emitWarning === originalEmit, error: console.error === originalError, warn: console.warn === originalWarn, log: console.log === originalLog };',
    '    process.emitWarning(marker, { type: "ProbeConcurrentWarning", code: "PROBE_TEST" });',
    '    return { content: "", toolCalls: [{ id: "tc-1", type: "function", function: { name: "get_calendar_state", arguments: JSON.stringify({ limit: 50 }) } }, { id: "tc-2", type: "function", function: { name: "get_task_state", arguments: JSON.stringify({ limit: 50 }) } }] };',
    '  }',
    '  return { content: "并发 warning 未受阻", toolCalls: [] };',
    '};',
    'const readScheduleState = async () => ({ ok: true, readAt: new Date().toISOString(), timeZone: "Asia/Shanghai", events: [], hasMore: false, returned: 0, limit: 50 });',
    'const readTaskState = async () => ({ ok: true, readAt: new Date().toISOString(), timeZone: "Asia/Shanghai", tasks: [], hasMore: false, returned: 0, limit: 50 });',
    'const report = await m.runTurnShadowProbe({ actor: "actor-1", text: "今天？" }, { callModel, readScheduleState, readTaskState });',
    'const delivered = await Promise.race([warningPromise, new Promise((resolve) => { const t = setTimeout(() => resolve(null), 1500); t.unref?.(); })]);',
    'console.log(JSON.stringify({ identity, warningSeen, delivered, ok: report.ok, content: report.content, afterEmit: process.emitWarning === originalEmit, afterConsole: console.error === originalError && console.warn === originalWarn && console.log === originalLog }));',
  ].join('\n');

  const result = await spawnNode(['--input-type=module', '-e', childCode], {
    env: cleanEnv({ STORE_DATA_DIR: tmp.storeDir }),
    input: '',
  });

  assert.equal(result.code, 0, 'child exit: ' + result.stderr);
  const lines = result.stdout.trim().split('\n');
  const verdict = JSON.parse(lines[lines.length - 1]);
  assert.deepEqual(verdict.identity, { emit: true, error: true, warn: true, log: true }, '导出函数调用期间不应替换 process.emitWarning/console.*');
  assert.equal(verdict.warningSeen, 'ProbeConcurrentWarning');
  assert.equal(verdict.delivered, marker, '并发 warning 事件仍应送达监听器');
  assert.equal(verdict.ok, true);
  assert.equal(verdict.content, '并发 warning 未受阻');
  assert.equal(verdict.afterEmit, true);
  assert.equal(verdict.afterConsole, true);
  // 导出函数不再吞 warning：自定义并发 warning 仍由 Node 输出到子进程 stderr（非静默）。
  assert.ok(
    result.stderr.includes(marker) || result.stderr.includes('ProbeConcurrentWarning'),
    '导出函数调用期间的并发 warning 不应被静默（stderr 应含自定义 warning）',
  );
  assert.equal(existsSync(tmp.storeDir), false);
});

// ============================ Phase2C-2：两域覆盖 / 忽略强制补读 fail-closed ============================

test('runTurnShadowProbe(Phase2C-3): 只做 limit:20 局部日程读后忽略强制补读任务直接 final → TURN_REQUIRED_READ_MISSING；第二次请求 toolChoice 为对象强制 get_task_state、无 content', async () => {
  const secretAnswer = 'SECRET_IGNORED_FINAL_只读一个域';
  const reader = makeReader(snapshot([evt('e1', 'SECRET_SCHEDULE_TITLE_882')]));
  const taskReaderLocal = makeTaskReader(taskSnapshot([taskItem('t1', '写周报')]));
  const model = makeModel(
    { ok: true, content: null, toolCalls: [toolCall('get_calendar_state', { limit: 20 })] },
    () => ({ ok: true, content: secretAnswer, toolCalls: [] }),
  );

  const report = await runTurnShadowProbe(
    { actor: 'actor-1', text: '今天有什么安排和任务？', nowMs: NOW },
    { callModel: model, readScheduleState: reader, readTaskState: taskReaderLocal },
  );

  assert.equal(report.ok, false);
  assert.equal(report.code, 'TURN_REQUIRED_READ_MISSING');
  assert.equal(report.message, '模型未先读取当前日程和任务状态，已拒绝直接作答。');
  assert.deepEqual({ rounds: report.rounds, reads: report.reads, modelCalls: report.modelCalls }, { rounds: 1, reads: 1, modelCalls: 2 });
  assert.equal(reader.calls.length, 1);
  assert.equal(taskReaderLocal.calls.length, 0);
  assert.equal(model.calls.length, 2);
  assert.deepEqual(model.calls[1].toolChoice, { type: 'function', function: { name: 'get_task_state' } });
  assert.equal('content' in report, false);
  assert.equal('toolCalls' in report, false);
  const serialized = JSON.stringify(report);
  for (const secret of [secretAnswer, 'SECRET_SCHEDULE_TITLE_882', '写周报']) {
    assert.equal(serialized.includes(secret), false, '失败 report 不应包含模型原文/任务/日程：' + secret);
  }
});

// ============================ Phase2C-2 本地 mock HTTP E2E：真实 CLI + lib/llm + 两个真实 reader ============================

// 临时 demo STORE 初始化的既有示例任务标题；E2E 中这些标题会通过真实 readTurnTaskState 进入工具结果/模型请求，
// 但绝不能出现在 CLI 的 stdout report 或 stderr 中。
const DEMO_TASK_TITLES = [
  '查 Today 能力与 Muse 区别',
  '做 Agent 产品差异化 HTML 页',
  '查 Today 背后团队信息',
  '确认图片与视频生成能力',
  '做「你眼中的我」个人画像页',
  '设今天下午买白板提醒',
  '查 Today 云端运行环境',
  '输出 Today 全功能复刻结构清单',
];

// OpenAI/DeepSeek chat/completions 兼容响应（lib/llm 解析 choices[0].message.content/tool_calls）。
function mockCompletion({ content = null, toolCalls = null } = {}) {
  const message = { role: 'assistant', content };
  if (toolCalls) message.tool_calls = toolCalls;
  return {
    id: 'chatcmpl-turn-shadow-e2e',
    object: 'chat.completion',
    created: Math.floor(NOW / 1000),
    model: 'deepseek-chat',
    choices: [
      {
        index: 0,
        message,
        finish_reason: toolCalls && toolCalls.length > 0 ? 'tool_calls' : 'stop',
      },
    ],
    usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
  };
}

function mockToolCall(id, name, args = {}) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

// 在测试进程内起 127.0.0.1 随机端口 mock HTTP 服务，收集每次请求的真实 body（含 messages/tools/tool_choice）后按 index 响应。
// 返回的 close() 会关闭全部连接并带 1s 兜底，避免 keep-alive/测试失败时挂起。
async function startMockProvider(handler) {
  const requests = [];
  const server = createHttpServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('error', () => {});
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try {
        body = JSON.parse(raw);
      } catch {
        body = null;
      }
      const entry = { method: req.method, url: req.url, headers: { ...req.headers }, raw, body };
      const index = requests.length;
      requests.push(entry);
      let payload;
      try {
        payload = handler(entry, index, requests);
      } catch {
        payload = { error: { type: 'mock_handler_error', message: 'mock handler error' } };
      }
      const isError = !payload || typeof payload !== 'object' || payload.error;
      const json = JSON.stringify(payload || { error: { type: 'mock_empty', message: 'mock empty response' } });
      res.writeHead(isError ? 500 : 200, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(json),
      });
      res.end(json);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  if (!port) {
    server.close();
    throw new Error('mock provider 端口分配失败');
  }
  let closed = false;
  return {
    port,
    requests,
    close: async () => {
      if (closed) return;
      closed = true;
      try {
        server.closeAllConnections?.();
      } catch {}
      await new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        const timer = setTimeout(done, 1000);
        timer.unref?.();
        server.close(() => {
          clearTimeout(timer);
          done();
        });
      });
    },
  };
}

// E2E CLI 环境：真实 lib/llm.complete + 两个真实 reader + 临时 demo STORE；DEEPSEEK_BASE_URL 只指向测试进程内的 127.0.0.1 mock。
function mockCliEnv(storeDir, port, apiKey) {
  return cleanEnv({
    STORE_DATA_DIR: storeDir,
    DEEPSEEK_API_KEY: apiKey,
    REAL_MODEL_ENABLED: '1',
    DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + port,
    LLM_RETRY_DELAYS_MS: '0',
    LLM_COMPLETE_TIMEOUT_MS: '5000',
    TOMORROW_AUTHN_ENABLED: '0',
  });
}

// 断言 messages 中的 assistant.tool_calls 与紧随其后的 role:'tool' 回填按 id 一一成对，且顺序/名称符合 expected。
function assertAssistantToolPairs(messages, expected) {
  const calls = [];
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i];
    if (!message || message.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue;
    for (const call of message.tool_calls) {
      calls.push({ id: call.id, name: call.function && call.function.name });
    }
    const following = messages.slice(i + 1, i + 1 + message.tool_calls.length);
    assert.equal(following.length, message.tool_calls.length, 'assistant.tool_calls 后应紧跟同数量 role:tool 回填');
    for (let j = 0; j < message.tool_calls.length; j += 1) {
      assert.equal(following[j].role, 'tool', 'tool_call 回填顺序应为 role:tool');
      assert.equal(following[j].tool_call_id, message.tool_calls[j].id, 'tool_call_id 应与 assistant.tool_calls 的 id 成对');
    }
  }
  assert.deepEqual(calls, expected, 'assistant.tool_calls 的顺序/名称应与预期一致');
}

test(
  'CLI E2E（本地 mock HTTP）：真实 CLI+lib/llm+两个真实 reader；3 请求 required→对象强制 get_task_state→auto；report rounds2/reads2/modelCalls3、stderr 空、无泄漏、tool 回填成对',
  { timeout: 20000 },
  async (t) => {
    const tmp = makeProbeTemp();
    t.after(tmp.cleanup);
    const storeDir = path.join(tmp.root, 'store');
    const secretKey = 'sk-e2e-mock-only-secret-8421';
    const secretActor = 'actor-E2E-SECRET-8421';
    const secretText = 'SECRET_E2E_TEXT_今天有什么安排和任务？';
    const finalContent = '日程与任务均已读取。';

    const mock = await startMockProvider((entry, index) => {
      if (index === 0) return mockCompletion({ toolCalls: [mockToolCall('call_cal_1', 'get_calendar_state', { limit: 50 })] });
      if (index === 1) return mockCompletion({ toolCalls: [mockToolCall('call_task_1', 'get_task_state', { limit: 50 })] });
      return mockCompletion({ content: finalContent });
    });
    t.after(() => mock.close());

    assert.equal(existsSync(storeDir), false, 'E2E 开始前临时 STORE 不应存在');
    const input = JSON.stringify({ actor: secretActor, text: secretText, nowMs: NOW });
    const result = await runCli(input, mockCliEnv(storeDir, mock.port, secretKey));

    assert.equal(result.code, 0, '真实 CLI 应 exit0（业务成功）: ' + result.stderr);
    assert.equal(result.signal, null);
    assert.equal(result.stderr, '', '本地 mock 成功 E2E 的 CLI stderr 必须为空');
    assert.ok(result.stdout.endsWith('\n'), 'stdout 应为单行 JSON（带换行）');
    const lines = result.stdout.trim().split('\n');
    assert.equal(lines.length, 1, 'stdout 必须只有一行 report');

    // ---- 收集到的真实请求体：3 次请求、统一 tools/temperature/stream/auth，tool_choice 依次 required → 对象 → auto ----
    assert.equal(mock.requests.length, 3, '真实 CLI 应恰好发出 3 次模型请求');
    for (const [i, request] of mock.requests.entries()) {
      const label = '请求#' + (i + 1);
      assert.equal(request.method, 'POST', label + ' method');
      assert.equal(request.url, '/chat/completions', label + ' path');
      assert.equal(request.headers.authorization, 'Bearer ' + secretKey, label + ' Authorization');
      assert.ok(request.body && typeof request.body === 'object', label + ' body 应为 JSON 对象');
      assert.equal(request.body.model, 'deepseek-chat', label + ' model');
      assert.equal(request.body.stream, false, label + ' stream');
      assert.equal(request.body.temperature, 0, label + ' temperature');
      assert.deepEqual(
        request.body.tools.map((tool) => tool.function && tool.function.name),
        ['get_calendar_state', 'get_task_state'],
        label + ' tools 应同时含 get_calendar_state / get_task_state',
      );
      assert.ok(
        request.body.messages.some((message) => message.role === 'user' && message.content === secretText),
        label + ' messages 应包含当前用户 text',
      );
    }

    const first = mock.requests[0].body;
    assert.equal(first.tool_choice, 'required', '第1请求 tool_choice 必须为字符串 required');
    assert.equal(typeof first.tool_choice, 'string');
    assert.deepEqual(first.messages.map((message) => message.role), ['system', 'user']);
    assert.equal(first.messages[1].content, secretText);
    assert.equal(first.messages.some((message) => message.role === 'tool'), false, '第1请求尚无 tool 回填');
    // 仅允许两个只读工具；system prompt 同时告知两域都要读。
    assert.equal(first.messages[0].role, 'system');
    assert.ok(first.messages[0].content.includes('get_calendar_state'));
    assert.ok(first.messages[0].content.includes('get_task_state'));

    const second = mock.requests[1].body;
    assert.deepEqual(
      second.tool_choice,
      { type: 'function', function: { name: 'get_task_state' } },
      '第2请求 tool_choice 必须精确为对象 {type:"function",function:{name:"get_task_state"}}',
    );
    assert.equal(typeof second.tool_choice, 'object', '第2请求 tool_choice 不应是字符串');
    assert.equal(Array.isArray(second.tool_choice), false);
    assert.notEqual(second.tool_choice, 'required');
    assert.notEqual(second.tool_choice, 'auto');
    assert.deepEqual(second.messages.map((message) => message.role), ['system', 'user', 'assistant', 'tool']);
    assertAssistantToolPairs(second.messages, [{ id: 'call_cal_1', name: 'get_calendar_state' }]);
    assert.equal(second.messages[2].tool_calls[0].function.arguments, '{"limit":50}');
    const calendarResult = JSON.parse(second.messages[3].content);
    assert.equal(calendarResult.ok, true, '第2请求中 calendar 工具回填应为 ok:true');
    assert.ok(Array.isArray(calendarResult.events), 'calendar 工具结果应含 events 数组');
    assert.equal(calendarResult.returned, calendarResult.events.length);
    assert.equal(calendarResult.timeZone, 'Asia/Shanghai');
    assert.equal('tasks' in calendarResult, false, 'calendar 工具结果不应混入 tasks');
    assert.equal(second.messages[3].tool_call_id, 'call_cal_1');

    const third = mock.requests[2].body;
    assert.equal(third.tool_choice, 'auto', '第3请求（两域齐后）tool_choice 必须为字符串 auto');
    assert.equal(typeof third.tool_choice, 'string');
    assert.deepEqual(third.messages.map((message) => message.role), [
      'system',
      'user',
      'assistant',
      'tool',
      'assistant',
      'tool',
    ]);
    assertAssistantToolPairs(third.messages, [
      { id: 'call_cal_1', name: 'get_calendar_state' },
      { id: 'call_task_1', name: 'get_task_state' },
    ]);
    assert.equal(third.messages[4].tool_calls[0].function.arguments, '{"limit":50}');
    const taskResult = JSON.parse(third.messages[5].content);
    assert.equal(taskResult.ok, true, '第3请求中 task 工具回填应为 ok:true');
    assert.ok(Array.isArray(taskResult.tasks), 'task 工具结果应含 tasks 数组');
    assert.equal(taskResult.returned, taskResult.tasks.length);
    assert.ok(taskResult.tasks.length > 0, '临时 demo STORE 应初始化既有示例任务，真实 readTurnTaskState 返回非空任务');
    assert.ok(
      taskResult.tasks.some((task) => task.title === DEMO_TASK_TITLES[0]),
      'task 工具结果应来自真实 readTurnTaskState 的既有 demo 任务',
    );
    assert.equal(taskResult.timeZone, 'Asia/Shanghai');
    assert.equal('events' in taskResult, false, 'task 工具结果不应混入 events');
    assert.equal(third.messages[5].tool_call_id, 'call_task_1');

    // ---- CLI 输出：安全 report（两域两轮两读三次模型调用、两个工具审计），无敏感/全量状态泄漏 ----
    const report = JSON.parse(lines[0]);
    assert.deepEqual(report, {
      probeVersion: 1,
      mode: 'shadow',
      readOnly: true,
      ok: true,
      content: finalContent,
      rounds: 2,
      reads: 2,
      modelCalls: 3,
      toolCalls: [
        { name: 'get_calendar_state', args: { limit: 50 }, ok: true },
        { name: 'get_task_state', args: { limit: 50 }, ok: true },
      ],
    });
    assert.equal('events' in report, false);
    assert.equal('tasks' in report, false);
    assert.equal('actor' in report, false);
    const combined = result.stdout + result.stderr;
    for (const forbidden of [
      secretActor,
      secretText,
      secretKey,
      'Bearer ',
      'app.sqlite',
      'STORE_DATA_DIR',
      'events',
      'tasks',
      'readTurnScheduleState',
      'readTurnTaskState',
      ...DEMO_TASK_TITLES,
    ]) {
      assert.equal(combined.includes(forbidden), false, 'CLI stdout/stderr 不应泄漏 ' + forbidden);
    }

    // ---- 真实 reader 已访问临时 STORE：只初始化既有 app.sqlite，不触碰生产库/不产生额外文件 ----
    assert.equal(existsSync(storeDir), true, '真实 reader 应在临时 STORE 初始化数据库');
    assert.equal(existsSync(path.join(storeDir, 'app.sqlite')), true, '临时 STORE 应初始化既有 app.sqlite');
    assert.deepEqual(readdirSync(storeDir).sort(), ['app.sqlite'], '临时 STORE 下应仅有既有 app.sqlite 初始化');
  },
);

test(
  'CLI E2E（本地 mock HTTP）：第2请求忽略对象 toolChoice 直接 final → exit0 安全 TURN_REQUIRED_READ_MISSING、无 content/toolCalls、stderr 空、仅 app.sqlite 初始化',
  { timeout: 20000 },
  async (t) => {
    const tmp = makeProbeTemp();
    t.after(tmp.cleanup);
    const storeDir = path.join(tmp.root, 'store');
    const secretKey = 'sk-e2e-mock-only-secret-8422';
    const secretActor = 'actor-E2E-SECRET-8422';
    const secretText = 'SECRET_E2E_TEXT_只读日程后忽略补读任务';
    const ignoredFinal = 'SECRET_IGNORED_FINAL_不应出现在 report';

    const mock = await startMockProvider((entry, index) => {
      if (index === 0) return mockCompletion({ toolCalls: [mockToolCall('call_cal_1', 'get_calendar_state', { limit: 50 })] });
      if (index === 1) return mockCompletion({ content: ignoredFinal });
      return mockCompletion({ content: 'unexpected extra request' });
    });
    t.after(() => mock.close());

    const input = JSON.stringify({ actor: secretActor, text: secretText, nowMs: NOW });
    const result = await runCli(input, mockCliEnv(storeDir, mock.port, secretKey));

    assert.equal(result.code, 0, '真实二进制强制补读 fail-closed 仍应 exit0 输出安全 report: ' + result.stderr);
    assert.equal(result.signal, null);
    assert.equal(result.stderr, '', 'fail-closed E2E 的 CLI stderr 必须为空');
    assert.ok(result.stdout.endsWith('\n'));
    const lines = result.stdout.trim().split('\n');
    assert.equal(lines.length, 1);
    assert.equal(mock.requests.length, 2, '模型忽略对象 toolChoice 直接 final 后应停止在 2 次请求');

    assert.equal(mock.requests[0].body.tool_choice, 'required');
    assert.deepEqual(
      mock.requests[1].body.tool_choice,
      { type: 'function', function: { name: 'get_task_state' } },
      '第2请求仍必须以对象 toolChoice 强制 get_task_state',
    );
    assert.equal(typeof mock.requests[1].body.tool_choice, 'object');
    assert.deepEqual(mock.requests[1].body.messages.map((message) => message.role), [
      'system',
      'user',
      'assistant',
      'tool',
    ]);
    assertAssistantToolPairs(mock.requests[1].body.messages, [{ id: 'call_cal_1', name: 'get_calendar_state' }]);
    const calendarResult = JSON.parse(mock.requests[1].body.messages[3].content);
    assert.equal(calendarResult.ok, true);
    assert.ok(Array.isArray(calendarResult.events));
    assert.equal('tasks' in calendarResult, false);

    const report = JSON.parse(lines[0]);
    assert.deepEqual(report, {
      probeVersion: 1,
      mode: 'shadow',
      readOnly: true,
      ok: false,
      code: 'TURN_REQUIRED_READ_MISSING',
      message: '模型未先读取当前日程和任务状态，已拒绝直接作答。',
      rounds: 1,
      reads: 1,
      modelCalls: 2,
    });
    assert.equal('content' in report, false);
    assert.equal('toolCalls' in report, false);
    const combined = result.stdout + result.stderr;
    for (const forbidden of [
      secretActor,
      secretText,
      secretKey,
      'Bearer ',
      ignoredFinal,
      'app.sqlite',
      'events',
      'tasks',
      ...DEMO_TASK_TITLES,
    ]) {
      assert.equal(combined.includes(forbidden), false, 'fail-closed CLI 输出不应泄漏 ' + forbidden);
    }

    // 仅 calendar 域成功读取触发既有 eventStore ensure；task 域未读取。临时 STORE 只应有既有 app.sqlite。
    assert.equal(existsSync(storeDir), true);
    assert.equal(existsSync(path.join(storeDir, 'app.sqlite')), true);
    assert.deepEqual(readdirSync(storeDir).sort(), ['app.sqlite'], '临时 STORE 下应仅有既有 app.sqlite 初始化');
  },
);

// ============================ Phase2C-3：完整快照覆盖（局部 query 不算完成 → 强制补读完整快照） ============================

test('runTurnShadowProbe(Phase2C-3): 局部 query 读不算覆盖 —— 首轮日程 {query:"周会",limit:50} → 强制 get_task_state；任务 {limit:50} 覆盖仍缺日程 → 强制 get_calendar_state；日程完整 {limit:50} 后才 auto final', async () => {
  const secretActor = 'actor-probe-c3-owner-991';
  const secretTitle = 'SECRET_SCHEDULE_TITLE_883';
  const reader = makeReader(snapshot([evt('e1', '周会'), evt('e2', secretTitle)]));
  const taskReaderLocal = makeTaskReader(taskSnapshot([taskItem('t1', '写周报'), taskItem('t2', '整理资料')]));
  const model = makeModel(
    { ok: true, content: null, toolCalls: [toolCall('get_calendar_state', { query: '周会', limit: 50 }, 'tc-q')] },
    (req, n) => {
      assert.equal(n, 2);
      assert.deepEqual(req.toolChoice, { type: 'function', function: { name: 'get_task_state' } });
      return { ok: true, content: null, toolCalls: [toolCall('get_task_state', { limit: 50 }, 'tc-task-full')] };
    },
    (req, n) => {
      assert.equal(n, 3);
      assert.deepEqual(req.toolChoice, { type: 'function', function: { name: 'get_calendar_state' } });
      return { ok: true, content: null, toolCalls: [toolCall('get_calendar_state', { limit: 50 }, 'tc-cal-full')] };
    },
    (req, n) => {
      assert.equal(n, 4);
      assert.equal(req.toolChoice, 'auto');
      return { content: '有一场周会，另有两项任务。', toolCalls: [] };
    },
  );

  const report = await runTurnShadowProbe(
    { actor: secretActor, text: '日程和任务？', nowMs: NOW },
    { callModel: model, readScheduleState: reader, readTaskState: taskReaderLocal },
  );

  assert.deepEqual(report, {
    probeVersion: 1,
    mode: 'shadow',
    readOnly: true,
    ok: true,
    content: '有一场周会，另有两项任务。',
    rounds: 3,
    reads: 3,
    modelCalls: 4,
    toolCalls: [
      { name: 'get_calendar_state', args: { query: '周会', limit: 50 }, ok: true },
      { name: 'get_task_state', args: { limit: 50 }, ok: true },
      { name: 'get_calendar_state', args: { limit: 50 }, ok: true },
    ],
  });
  assert.deepEqual(Object.keys(report).sort(), [
    'content',
    'mode',
    'modelCalls',
    'ok',
    'probeVersion',
    'readOnly',
    'reads',
    'rounds',
    'toolCalls',
  ]);
  // 注入契约：日程 reader 被调用 2 次（局部 query 读 + 完整快照读）、任务 reader 1 次；actor/nowMs 来自上下文，固定 limit:50。
  assert.equal(reader.calls.length, 2);
  assert.equal(taskReaderLocal.calls.length, 1);
  for (const c of [...reader.calls, ...taskReaderLocal.calls]) {
    assert.deepEqual(c, { actor: secretActor, opts: { nowMs: NOW, limit: 50 } });
  }
  assert.deepEqual(model.calls.map((c) => c.toolChoice), [
    'required',
    { type: 'function', function: { name: 'get_task_state' } },
    { type: 'function', function: { name: 'get_calendar_state' } },
    'auto',
  ]);

  // 回填逐轮累积：局部 query 仅 1 条周会；任务完整快照 2 条；日程完整快照 2 条（含 SECRET 标题，只在 tool 消息里，不进 report）。
  const call4Tools = model.calls[3].messages.filter((m) => m.role === 'tool');
  assert.deepEqual(call4Tools.map((m) => m.tool_call_id), ['tc-q', 'tc-task-full', 'tc-cal-full']);
  const pQ = JSON.parse(call4Tools[0].content);
  assert.equal(pQ.ok, true);
  assert.deepEqual(pQ.events.map((e) => e.title), ['周会']);
  assert.equal(pQ.returned, 1);
  assert.equal(pQ.hasMore, false);
  const pTask = JSON.parse(call4Tools[1].content);
  assert.equal(pTask.ok, true);
  assert.deepEqual(pTask.tasks.map((t) => t.id), ['t1', 't2']);
  assert.equal(pTask.returned, 2);
  assert.equal(pTask.hasMore, false);
  const pCal = JSON.parse(call4Tools[2].content);
  assert.equal(pCal.ok, true);
  assert.deepEqual(pCal.events.map((e) => e.title), ['周会', secretTitle]);
  assert.equal(pCal.returned, 2);
  assert.equal(pCal.hasMore, false);

  // report 仅含安全字段/工具审计 args；不泄漏 actor、完整日程/任务标题与字段。
  assert.equal('actor' in report, false);
  const serialized = JSON.stringify(report);
  for (const secret of [secretActor, secretTitle, '写周报', '整理资料', 't1', 't2', 'tasks', 'events']) {
    assert.equal(serialized.includes(secret), false, 'report 不应包含 ' + secret);
  }
});
