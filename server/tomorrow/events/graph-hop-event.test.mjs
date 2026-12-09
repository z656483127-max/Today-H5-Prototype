// KG-04 1 跳埋点（事件侧）：recordGraphHopEvents 写 system 事件「图谱一跳命中：<factId>」。
// 纪律：只存 factId、不存问句原文/别名（隐私）；空 trace 不写事件；前缀与 G4 消费的「检索命中：」互不混淆。
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-hop-event-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite', STORE_DATA_DIR: dir,
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '1', TOMORROW_AUTHN_ENABLED: '0',
});

const { recordGraphHopEvents, HOP_EVENT_PREFIX } = await import('./ingest.js');
const { listEventsFor } = await import('../discovery/eventReader.js');

after(() => {
  globalThis.__todaySqlite?.close();
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('KG-04：前缀固定为「图谱一跳命中：」（统计脚本按它计数）', () => {
  assert.equal(HOP_EVENT_PREFIX, '图谱一跳命中：');
});

test('KG-04：空 trace / 空 factIds 不写事件（低频纪律：只在命中时写）', () => {
  assert.equal(recordGraphHopEvents({ actor: 'hop-empty', trace: [] }).skipped, true);
  assert.equal(recordGraphHopEvents({ actor: 'hop-empty', trace: [{ path: 'R1b', factIds: [] }] }).skipped, true);
  assert.equal(recordGraphHopEvents({ actor: 'hop-empty', trace: null }).skipped, true);
  assert.equal(listEventsFor('hop-empty', { limit: 10 }).length, 0, '不写事件表');
});

test('KG-04：R1b 命中 → 一条 system 事件，只含 factId（不存问句/别名），非 R1b 路径忽略', () => {
  const result = recordGraphHopEvents({
    actor: 'hop-owner',
    trace: [
      { path: 'R1b', hop: 1, entity: '王丽', aliasHit: '老婆', factIds: ['f1', 'f2'] },
      { path: 'R1a', factIds: ['should-not-appear'] },
    ],
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  const events = listEventsFor('hop-owner', { limit: 10 });
  const hop = events.find((event) => String(event.text || '').startsWith(HOP_EVENT_PREFIX));
  assert.ok(hop, '事件已落库');
  assert.equal(hop.channel, 'system');
  assert.equal(hop.text, HOP_EVENT_PREFIX + 'f1,f2');
  assert.ok(!hop.text.includes('老婆'), '不存别名/问句原文');
  assert.ok(!hop.text.includes('should-not-appear'), '只记 R1b 路径');
});

test('KG-04：命中率统计脚本可读的形状——事件文本按前缀 + 逗号分号即可计数', () => {
  recordGraphHopEvents({ actor: 'hop-stats', trace: [{ path: 'R1b', factIds: ['a1', 'a2'] }, { path: 'R1b', factIds: ['b1'] }] });
  const hop = listEventsFor('hop-stats', { limit: 10 }).find((event) => String(event.text || '').startsWith(HOP_EVENT_PREFIX));
  assert.ok(hop);
  assert.equal(hop.text, HOP_EVENT_PREFIX + 'a1,a2;b1');
});
