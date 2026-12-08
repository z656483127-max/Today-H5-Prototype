// server/tomorrow/h5-source-probe-errors.test.mjs —— 卡 D6 · 采集探测吞错修复验收
// 基线：master 7daa1a0（含 cc 第三轮 businessDay）。缺陷（E13）：h5Sources 的 safeCount 吞掉
// task/calendar 读面异常后仍报 status:'active' + itemCountToday:0，把"读取失败"伪装成"无记录"。
// 修复：读面抛错 → 该源 status:'unavailable' + note:<错误信息>；"无记录"（读面正常且为空）仍 active+0。
// 验收：
//   ① task 读面抛错 → unavailable + note（json 后端 + 构造 app.db.json = {seeded:true, tasks:123}：
//      list 返回非数组 → 探测循环 for-of 抛 TypeError，稳定复现读面失败）；
//   ② calendar 读面抛错 → unavailable + note（真实 calendarStore 损坏时返回 []，吞错在更深一层、
//      超出 D6 范围；本测试用 loader 桩让 cal.list 抛错，验证 h5Sources 侧契约）；
//   ③ 五个 readers 源既有分支不受影响（仍 active）；既有 h5-source-counts 用例零改动。
// 运行（仓库根）：node --test server/tomorrow/h5-source-probe-errors.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

// 先设环境再 import：store 后端在 import 时选定（json 用于稳定构造 task 读面抛错）。
process.env.STORE_BACKEND = 'json';
process.env.TOMORROW_AUTHN_ENABLED = '0';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h5-probe-errors-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_CALENDAR_PATH = path.join(dir, 'calendar.json');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const nowMs = Date.parse('2026-12-04T12:00:00Z');
const env = { COLLECT_TYPES: '1' };
const quietReaders = Object.fromEntries(['chat', 'memory', 'file', 'voice', 'mcp'].map((s) => [s, () => []]));

test('task 读面抛错 → unavailable + note，不再伪装 active+0', async () => {
  fs.writeFileSync(path.join(dir, 'app.db.json'), JSON.stringify({ seeded: true, tasks: 123 }), 'utf8');
  const { probeH5Sources } = await import('./collect/h5Sources.js?task=1');
  const r = probeH5Sources('u1', { env, nowMs, readers: quietReaders });
  assert.equal(r.sources.task.status, 'unavailable', '读取失败必须显式 unavailable');
  assert.equal(r.sources.task.itemCountToday, 0);
  assert.equal(r.sources.task.lastCollectedAt, null, '失败时不得残留部分统计');
  assert.ok(r.sources.task.note, '必须带错误信息');
  assert.match(r.sources.task.note, /not iterable/);
});

test('calendar 读面抛错（list 测试桩抛错）→ unavailable + note；五个 readers 源分支不受影响', async () => {
  /* 真实 calendarStore 损坏时 list 返回 []（吞错在 store 层，改它会让 feed 主路径无防护地炸，
     超出 D6 范围）；本测试用 loader 桩让 cal.list 抛错，验证 h5Sources 侧"读面抛错→unavailable+note"。 */
  const stubPath = path.join(dir, 'calendar-store.stub.mjs');
  fs.writeFileSync(stubPath, "export function createCalendarStore(){return {list(){throw new Error('日历读面抛错（测试桩）')}}}", 'utf8');
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '../calendarStore.js') return { url: pathToFileURL(stubPath).href, shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  const { probeH5Sources } = await import('./collect/h5Sources.js?cal=1');
  const r = probeH5Sources('u1', { env, nowMs, readers: quietReaders });
  assert.equal(r.sources.calendar.status, 'unavailable');
  assert.equal(r.sources.calendar.itemCountToday, 0);
  assert.ok(r.sources.calendar.note, '必须带错误信息');
  assert.match(r.sources.calendar.note, /测试桩/);
  /* 五个 readers 源既有分支保持 active（不受 task/calendar 修复影响） */
  for (const s of ['chat', 'memory', 'file', 'voice', 'mcp']) assert.equal(r.sources[s].status, 'active', s);
});
