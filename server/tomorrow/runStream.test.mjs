// TM2 流式协议测试：序列 / 无丢片 / 按序拼接 / 取消停止产出 / 确定性重放（隔离 sqlite）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm2s-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../store/index.js');
const { generateChecklist } = await import('./rules.js');
const { planTaskId } = await import('./planService.js');
const {
  streamRun,
  chunkPlanOf,
  fullTextOf,
  accumulatedOf,
  markCancelled,
  isCancelled,
  sseEncode,
} = await import('./runStream.js');
const { acceptRun, confirmRun, cancelRun, runIdOf } = await import('./runService.js');

test('流式序列：started → N×chunk → done，索引连续、无丢片、按序拼接=全文', async () => {
  const text = '明天上午整理项目方案，下午联系供应商确认报价';
  const gen = generateChecklist(text);
  const run = { id: runIdOf('op-s1'), text, status: 'previewing' };
  const events = [];
  for await (const ev of streamRun(run, { draft: gen.draft })) events.push(ev);
  assert.equal(events[0].type, 'run.started', '首事件 started');
  assert.equal(events[events.length - 1].type, 'run.done', '末事件 done');
  const chunks = events.filter((e) => e.type === 'run.chunk');
  assert.ok(chunks.length >= 1, '至少一个 chunk');
  chunks.forEach((c, i) => assert.equal(c.index, i + 1, 'chunk 索引按序连续'));
  assert.equal(chunks.map((c) => c.text).join('\n'), fullTextOf(run, gen.draft), '分片按序拼接=完整全文');
  const acc = accumulatedOf(run.id);
  assert.equal(acc.done, true, '累积标记 done');
  assert.equal(acc.text, fullTextOf(run, gen.draft), '累积全文与拼接一致（无丢片）');
  assert.equal(events[events.length - 1].chunks, chunks.length, 'done 携带分片数');
});

test('分片逐项/逐段：标题/事项/依据/待确认均产出', () => {
  const text = '明天上午整理项目方案，下午联系供应商确认报价';
  const gen = generateChecklist(text);
  const run = { id: 'run-s2', text };
  const parts = chunkPlanOf(run, gen.draft);
  assert.ok(parts[0].startsWith('清单：'), '标题分片');
  assert.ok(parts.some((p) => p.startsWith('第1项：')), '事项分片');
  assert.ok(parts.some((p) => p.startsWith('依据：')), '依据分片');
  assert.ok(parts.some((p) => p.startsWith('待确认：')), '待确认分片');
});

test('取消停止产出：中途 markCancelled → 不发 run.done，剩余分片不产出', async () => {
  const text = '明天上午整理项目方案，下午联系供应商确认报价，晚上复盘本周进度';
  const gen = generateChecklist(text);
  const run = { id: 'run-s3', text, status: 'previewing' };
  const it = streamRun(run, { draft: gen.draft });
  const first = await it.next();
  assert.equal(first.value.type, 'run.started');
  await it.next(); // chunk 1
  markCancelled(run.id);
  const rest = [];
  for await (const ev of it) rest.push(ev);
  assert.ok(rest.every((e) => e.type !== 'run.done'), '取消后无 done');
  assert.ok(rest.filter((e) => e.type === 'run.chunk').length < chunkPlanOf(run, gen.draft).length - 1, '停止产出：未发完全部分片');
});

test('已取消 run 不再产出：streamRun 0 事件', async () => {
  const gen = generateChecklist('明天上午开会');
  const run = { id: 'run-s4', text: '明天上午开会', status: 'cancelled' };
  markCancelled(run.id);
  const events = [];
  for await (const ev of streamRun(run, { draft: gen.draft })) events.push(ev);
  assert.equal(events.length, 0, '取消后 0 事件');
});

test('确定性重放：同 run 两次流式分片序列完全一致（断连续接不从头）', async () => {
  const text = '明天上午整理项目方案，下午联系供应商确认报价';
  const gen = generateChecklist(text);
  const run = { id: 'run-s5', text, status: 'previewing' };
  const collect = async () => {
    const out = [];
    for await (const ev of streamRun(run, { draft: gen.draft })) out.push(ev);
    return out;
  };
  const a = await collect();
  const b = await collect();
  assert.deepEqual(a.map((e) => e.type), b.map((e) => e.type), '事件序列一致');
  assert.deepEqual(
    a.filter((e) => e.type === 'run.chunk').map((e) => e.text),
    b.filter((e) => e.type === 'run.chunk').map((e) => e.text),
    '分片内容一致（确定性）'
  );
});

test('SSE 编码：event/data 双行 + 空行分隔', () => {
  const s = sseEncode({ type: 'run.chunk', runId: 'r1', text: '你好' });
  assert.ok(s.startsWith('event: run.chunk\ndata: '));
  assert.ok(s.endsWith('\n\n'));
  assert.ok(s.includes('"text":"你好"'));
});

test('集成：executing 中取消 → cancelled，取消后 confirmRun 409 且不建任务', async () => {
  const a = acceptRun(store, { text: '明天上午开会，下午汇报进度', operationId: 'op-s6', actor: 'alice' });
  const p = confirmRun(store, { draftVersion:1, runId: a.run.id, actor: 'alice' }); // 不 await：停在 executing 协作点
  const c = cancelRun(store, { runId: a.run.id, actor: 'alice' }); // executing 中取消
  assert.equal(c.ok, true);
  assert.equal(c.run.status, 'cancelled', 'executing 中取消 → cancelled');
  assert.equal(isCancelled(a.run.id), true, '取消登记生效');
  const r = await p;
  assert.equal(r.status, 409, '取消后确认拒绝（不继续执行）');
  assert.equal(store.runs.get(a.run.id).status, 'cancelled');
  assert.equal(store.tasks.get(planTaskId('op-s6')), null, '未产生任务（停止产出）');
});
