// a9-event-behavior.test.mjs —— A9 事件读回与反馈撤回反例（DSH 阶段一交付）
// 基线：8e9d0b9。用途：先记录当前行为（哪些已过/哪些失败=待接线），Codex 接线后同一命令复跑。
// 口径（对齐清单）：events 的 tags_json 增加独立 tags.behavior（value/label/confidence/basis/source:'rule'），
//   不塞 T5、不造 T10；只给有业务原文且命中规则的事件写；旧记录与未命中的正常读回。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a9evt-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'state.json');
process.env.P5_SESSION_SECRET = 'a9-test-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

// 先触发 store 打开与迁移（tomorrow_events 表由 031 迁移创建）
const storeMod = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'index.js')).href);
try { storeMod.store.tasks.list({ limit: 1 }); } catch (_) {}
const { recordPlanConfirmed } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'events', 'ingest.js')).href);
const { recordFeedbackEvent, retireFeedbackProjection } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'events', 'record.js')).href);
const { listEventsFor } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'discovery', 'eventReader.js')).href);

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} });

function planEvent(actor, text, runId) {
  return recordPlanConfirmed({
    actor,
    run: { id: runId || ('run-' + Math.random().toString(36).slice(2, 10)), status: 'succeeded' },
    task: { id: 'plan-' + Math.random().toString(36).slice(2, 10), name: text, result: { title: text } },
  });
}

test('A9 接线：plan 事件携带 tags.behavior（value/label/basis/source=rule）', () => {
  const actor = 'a9-actor-1';
  const r = planEvent(actor, '帮我明天整理旧照片', 'run-a9-1');
  assert.ok(r && r.ok, '造事件应成功：' + JSON.stringify(r));
  const evts = listEventsFor(actor, { feedbackIds: '[]' });
  const ev = evts.find((e) => e && e.channel === 'plan' && (e.text || '').includes('帮我明天整理旧照片'));
  assert.ok(ev, '事件应能读回（实际事件数=' + evts.length + '）');
  const tags = (ev.tags && typeof ev.tags === 'object') ? ev.tags : {};
  const b = tags.behavior;
  // 基线失败（待接线）：tags.behavior 不存在
  assert.ok(b, '❌ 待接线：事件 tags 没有 behavior（A9 事件层未接）。基线行为=无此键');
  assert.ok(b.value && ['inform', 'warn', 'feedback', 'answer', 'wait'].includes(b.value), 'behavior.value 应为五类之一');
  assert.ok(b.basis, 'behavior.basis 应有依据');
  assert.equal(b.source, 'rule');
});

test('旧记录/未命中事件正常读回（不受 A9 影响）', () => {
  const actor = 'a9-actor-2';
  planEvent(actor, '随便说点什么没特征的话', 'run-a9-2');
  const evts = listEventsFor(actor, { feedbackIds: '[]' });
  const ev = evts.find((e) => e && e.channel === 'plan' && (e.text || '').includes('随便说点什么没特征的话'));
  assert.ok(ev, '未命中规则的事件也应正常读回');
  // 未命中不硬猜：要么无 behavior，要么显式空值
  const b = (ev.tags && ev.tags.behavior) || null;
  if (b) assert.ok(!b.value, '未命中规则不得硬猜 value');
});

// 注：反馈撤回投影已有 routes-core.test.mjs 覆盖（Codex 修复后全量绿），此处不重复测，
// 撤回断言由全量回归保障；本文件聚焦 A9 事件标签接线。
