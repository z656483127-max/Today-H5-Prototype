// E1 / ⑦（2026-12-11）：统一运行事件名表与代码对齐 + 运行账本父子 / 会话分组。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUN_EVENTS, TERMINAL_EVENT_NAMES, isKnownRunEvent } from './runtime/runEvents.js';
import { TERMINAL_EVENTS } from './runBuffer.js';
import { createRunLedger, traceEmit } from './runtime/runLedger.js';

const ROOTS = ['server/tomorrow/chat', 'server/tomorrow/application', 'server/tomorrow/runtime', 'server/tomorrow/quality', 'app/api/chat'];
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.js$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p);
  }
  return out;
}
function emittedNames() {
  const names = new Set();
  const root = fileURLToPath(new URL('../../', import.meta.url)); // Windows：URL.pathname 是 /C:/…，拼路径会错（DSH 机器上挂过）
  for (const r of ROOTS) for (const f of walk(path.join(root, r))) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\b(?:emit|send|q|dispatch)\('([a-z_]+\.[a-z_.]+)'/g)) names.add(m[1]);
  }
  return names;
}

test('代码里发出的运行事件都在名表里；名表里的（除传输层）都真有人发', () => {
  const used = emittedNames();
  const missing = [...used].filter((n) => !isKnownRunEvent(n));
  assert.deepEqual(missing, [], '新事件先登记到 runtime/runEvents.js');
  const unused = Object.keys(RUN_EVENTS).filter((n) => RUN_EVENTS[n].run !== 'transport' && !used.has(n));
  assert.deepEqual(unused, [], '名表里有、代码里没人发的，删掉或补上');
  for (const t of TERMINAL_EVENTS) assert.ok(TERMINAL_EVENT_NAMES.includes(t), '续传认的结束事件要与名表一致：' + t);
});

test('运行账本：带父子与会话分组，只在建运行时写、缺了补；旧调用不带也照常', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runlink-'));
  const ledger = createRunLedger({ env: { TOMORROW_RUN_LEDGER_PATH: path.join(dir, 'ledger.json') } });
  const step = { name: 'web_search', ok: true, ms: 10 };
  traceEmit({ actor: 'u1', runId: 'turn-1', surface: 'chat', ledger, groupId: 'conv-a' })('capability.invoked', step);
  traceEmit({ actor: 'u1', runId: 'task-1', surface: 'agent', ledger, parentId: 'turn-1', groupId: 'conv-a' })('capability.invoked', step);
  ledger.append({ actor: 'u1', runId: 'task-1', surface: 'agent', step, parentId: 'other' });
  ledger.append({ actor: 'u1', runId: 'legacy', surface: 'chat', step });
  const task = ledger.get({ actor: 'u1', runId: 'task-1' });
  assert.equal(task.parentId, 'turn-1', '已有的父不被后来的覆盖');
  assert.equal(task.groupId, 'conv-a');
  assert.equal(ledger.get({ actor: 'u1', runId: 'turn-1' }).groupId, 'conv-a');
  const legacy = ledger.get({ actor: 'u1', runId: 'legacy' });
  assert.equal(legacy.parentId, undefined);
  assert.equal(legacy.steps.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});
