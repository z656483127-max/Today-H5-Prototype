// ds-batch1-counts.test.mjs —— D4a 三计数热度反例（DSH 反例批次 1，主题：三计数热度）
// 基线：c2de26e（全量 1324 全绿）。用途：TDD 红灯——现在应失败（缺功能）；Codex 按本文件契约接线后同一命令应转绿。
//
// 口径（对齐清单）——同一事件的三种计数必须可区分、且读口与库一致：
//   observationCount    观察次数：同一 eventId 每次 recordEvent 幂等命中 +1（现有 observation_count，已具备）
//   evidenceEntryCount  证据条目数：每次带证据的观察追加一行证据（同 url 重复观察也各记一行，不去重）
//   uniqueEvidenceCount 去重后证据数：证据按 url/来源指纹去重后的独立来源数
//
// 契约（本文件冻结；Codex 接线后须满足）：
//   写入：record.js 的 recordEvent 接受一次观察附带的证据来源。为兼容合理落点，写入探针接受
//         evidence: [{url}] / evidence: {url} / evidence: url / evidenceEntries: [{url}] / evidenceUrl / url / sourceUrl；
//         同一主题同一天多次 recordEvent → 同一 eventId（现有 identity 规则不变），观察 +1、证据逐行追加。
//   读出：counts.js eventCountsOf(db, eventId) → { observationCount, evidenceEntryCount, uniqueEvidenceCount }
//         （后两个为新增字段名；旧 evidenceCount/uniqueCount 若保留可为别名，但新口径字段必须存在）。
//         hot route hotOf(events) → items[].{ observationCount, evidenceEntryCount, uniqueEvidenceCount }，
//         旧字段 count 保留 = observationCount（前端「最近 7 天出现 N 次」不回归）。
//   库一致：eventCountsOf 三数与 tomorrow_events 的 observation_count / evidence_count / unique_count 列一致。
// 现状基线：observation 有；evidence/unique 两列（035 迁移）从未被写入、读口也从未暴露，
//   热度的 items 只有单一 count → 本文件在基线上应为红（缺证据写入面 + 三计数读口）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd4a-counts-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.SCHEDULER_ENABLED = '0';
process.env.P5_SESSION_SECRET = 'd4a-counts-test-secret';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
// store/sqlite.js 的迁移/夹具目录按 process.cwd() 解析：本文件要求从仓库根执行 node --test
if (process.cwd() !== ROOT) process.chdir(ROOT);

const { ensureSqlite } = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'sqlite.js')).href);
ensureSqlite(); // 触发迁移（031 建 tomorrow_events、035 建三计数列）
const { recordEvent } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'events', 'record.js')).href);
const { eventCountsOf } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'events', 'counts.js')).href);
const { listEventsFor } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'discovery', 'eventReader.js')).href);
const { hotOf } = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'insight', 'hot', 'route.js')).href);

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch (_) { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

const db = () => ensureSqlite();
const AT = new Date(Date.now() - 60_000).toISOString(); // 同一记录日、且在 7 天热度窗口内
const PROBE_ACTOR = 'd4a-probe';

// ---------------- 写入面探测：兼容合理的证据来源参数落点 ----------------
// 每个探针候选用两条「不同 url」的观察确认证据确实入账（不同 url 在任何去重口径下都应 >=2 条/2 个来源）。
const EVIDENCE_INPUTS = [
  (url) => ({ evidence: [{ url }] }),        // 一次观察可附多条证据（最贴合「证据条目」语义）
  (url) => ({ evidence: { url } }),          // 单条证据对象（evidenceChain.buildEvidence 形状）
  (url) => ({ evidence: url }),              // 单条证据只给 url
  (url) => ({ evidence: [url] }),            // 证据只给 url 数组
  (url) => ({ evidenceEntries: [{ url }] }), // 复数参数名
  (url) => ({ evidenceEntry: { url } }),     // 单数参数名
  (url) => ({ evidences: [{ url }] }),       // 复数参数名
  (url) => ({ evidenceUrl: url }),           // 直接参数
  (url) => ({ url }),                        // 直接参数（最简落点）
  (url) => ({ sourceUrl: url }),             // 来源地址参数
  (url) => ({ source: { url } }),            // 来源对象
  (url) => ({ sources: [{ url }] }),         // 来源列表
];

// 计数读取（探测期容忍旧位列名，正式断言要求新口径字段名）
const entryOf = (c) => (c && (c.evidenceEntryCount !== undefined ? c.evidenceEntryCount : c.evidenceCount));
const uniqueOf = (c) => (c && (c.uniqueEvidenceCount !== undefined ? c.uniqueEvidenceCount : c.uniqueCount));

function recordRaw(actor, topic, extra) {
  const input = {
    actor,
    channel: 'insight',
    occurredAt: AT,
    recordedAt: AT,
    text: topic,
    tags: { T1: { value: topic }, T2: { value: [] } },
    ...(extra || {}),
  };
  try {
    return recordEvent(input);
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

function detectEvidenceInput() {
  for (let i = 0; i < EVIDENCE_INPUTS.length; i += 1) {
    const makeInput = EVIDENCE_INPUTS[i];
    const topic = '证据写入探测-' + i;
    const u1 = 'https://probe.example.com/d4a/' + i + '/1';
    const u2 = 'https://probe.example.com/d4a/' + i + '/2';
    const first = recordRaw(PROBE_ACTOR, topic, makeInput(u1));
    if (!first || !first.ok || !first.eventId) continue;
    const second = recordRaw(PROBE_ACTOR, topic, makeInput(u2));
    if (!second || !second.ok) continue;
    const counts = eventCountsOf(db(), first.eventId);
    if (!counts) continue;
    const entries = entryOf(counts);
    const uniques = uniqueOf(counts);
    if (Number.isFinite(entries) && Number.isFinite(uniques) && entries >= 2 && uniques >= 2) {
      return { makeInput, index: i };
    }
  }
  return null;
}

const EVIDENCE_WRITE = detectEvidenceInput();

// 写入替身：同日同主题 → 同一 eventId；url 存在时随观察附一条证据
function recordObservation(actor, topic, url) {
  assert.ok(
    EVIDENCE_WRITE,
    '❌ 待接线：未检测到「带证据来源的观察写入 + eventCountsOf 证据计数」组合。' +
      'recordEvent 需接受证据来源（本文件尝试过 evidence:[{url}]/evidence:{url}/evidence:url/evidenceEntries/evidenceUrl/url/sourceUrl 等落点），' +
      '并把证据条目落到该事件（同 url 重复观察也各记一行）。'
  );
  const extra = url ? EVIDENCE_WRITE.makeInput(url) : {};
  const result = recordRaw(actor, topic, extra);
  assert.ok(result && result.ok, '造事件应成功（夹具错误，非功能缺失）：' + JSON.stringify(result));
  return result;
}

function uniqueEventIds(records) {
  return [...new Set(records.map((r) => r && r.eventId).filter(Boolean))];
}

function sumCounts(records) {
  const totals = { observationCount: 0, evidenceEntryCount: 0, uniqueEvidenceCount: 0 };
  for (const eventId of uniqueEventIds(records)) {
    const c = eventCountsOf(db(), eventId);
    assert.ok(c, '❌ 待接线：eventCountsOf 读不到事件三计数（实际=' + JSON.stringify(c) + '）');
    totals.observationCount += c.observationCount;
    totals.evidenceEntryCount += c.evidenceEntryCount;
    totals.uniqueEvidenceCount += c.uniqueEvidenceCount;
  }
  return totals;
}

// a) 同 actor 同事件记录 3 次（同 url）→ observation=3、uniqueEvidence=1（证据条目逐行=3）
test('D4a-a 同一事件同 url 观察 3 次 → observation=3、evidenceEntry=3、uniqueEvidence=1', () => {
  const actor = 'd4a-a';
  const topic = '同一来源反复看到';
  const url = 'https://news.example.com/d4a/a1';
  const r1 = recordObservation(actor, topic, url);
  const r2 = recordObservation(actor, topic, url);
  const r3 = recordObservation(actor, topic, url);

  // 前提（现有行为）：同一天同主题走幂等 → 同一事件，观察计数已具备
  assert.equal(r2.eventId, r1.eventId, '前提：同日同主题应命中同一事件（幂等）');
  assert.equal(r3.eventId, r1.eventId, '前提：同日同主题应命中同一事件（幂等）');

  const counts = eventCountsOf(db(), r1.eventId);
  assert.ok(counts, '❌ 待接线：eventCountsOf 读不到事件计数（实际=' + JSON.stringify(counts) + '）');
  assert.equal(counts.observationCount, 3, 'observationCount 应为 3（现有幂等观察计数，防回归）');
  assert.equal(
    counts.uniqueEvidenceCount, 1,
    '❌ 待接线：同 url 观察 3 次应按 url/来源指纹去重为 1 条独立证据，实际 uniqueEvidenceCount=' + counts.uniqueEvidenceCount
  );
  assert.equal(
    counts.evidenceEntryCount, 3,
    '❌ 待接线：3 次带证据的观察应记 3 条证据（每条证据一行、不去重），实际 evidenceEntryCount=' + counts.evidenceEntryCount
  );
  assert.notEqual(
    counts.uniqueEvidenceCount, counts.observationCount,
    '❌ 三计数未区分：unique（去重后来源）与 observation（观察次数）被合并成同一个数'
  );
});

// b) 同主题 3 条不同 url → uniqueEvidence=3
test('D4a-b 同主题 3 条不同 url → observation=3、evidenceEntry=3、uniqueEvidence=3', () => {
  const actor = 'd4a-b';
  const topic = '同一主题三个来源';
  const urls = [
    'https://s1.example.com/d4a/b1',
    'https://s2.example.com/d4a/b2',
    'https://s3.example.com/d4a/b3',
  ];
  const records = urls.map((url) => recordObservation(actor, topic, url));

  // 三条不同 url 都是同一主题下的独立来源：按事件行求和（兼容「1 事件 3 证据」与「3 事件各 1 证据」两种身份口径）
  const totals = sumCounts(records);
  assert.equal(totals.observationCount, 3, 'observationCount 合计应为 3（3 次观察，防回归），实际=' + totals.observationCount);
  assert.equal(
    totals.uniqueEvidenceCount, 3,
    '❌ 待接线：同主题 3 条不同 url 应为 3 个独立证据（去重后不得合并），实际 uniqueEvidenceCount=' + totals.uniqueEvidenceCount
  );
  assert.equal(
    totals.evidenceEntryCount, 3,
    '❌ 待接线：3 条不同 url 应记 3 条证据，实际 evidenceEntryCount=' + totals.evidenceEntryCount
  );
  assert.equal(totals.uniqueEvidenceCount, totals.evidenceEntryCount, '3 条不同 url 且无重复：unique = entry（本用例不触发去重）');
});

// c) 读口（计数函数 + hot route）返回三数且与库一致
test('D4a-c 读口三数与库一致：eventCountsOf + hotOf 都暴露三计数', () => {
  const actor = 'd4a-c';
  const topic = '读口三计数一致';
  const u1 = 'https://c1.example.com/d4a/c1';
  const u2 = 'https://c2.example.com/d4a/c2';
  const records = [
    recordObservation(actor, topic, u1), // 观察 1：证据 u1
    recordObservation(actor, topic, u1), // 观察 2：证据 u1（与上条同源）
    recordObservation(actor, topic, u2), // 观察 3：证据 u2
    recordObservation(actor, topic),     // 观察 4：无证据（只加观察，不加证据）
  ];
  // 期望合计：observation=4、evidenceEntry=3、uniqueEvidence=2（u1/u2 两个来源）——三数两两可区分
  const EXPECTED = { observationCount: 4, evidenceEntryCount: 3, uniqueEvidenceCount: 2 };

  const totals = sumCounts(records);
  assert.equal(totals.observationCount, EXPECTED.observationCount,
    'observationCount 合计应为 4（含 1 次无证据观察，防回归），实际=' + totals.observationCount);
  assert.equal(totals.evidenceEntryCount, EXPECTED.evidenceEntryCount,
    '❌ 待接线：3 次带证据观察应记 3 条证据，实际=' + totals.evidenceEntryCount);
  assert.equal(totals.uniqueEvidenceCount, EXPECTED.uniqueEvidenceCount,
    '❌ 待接线：u1×2 + u2 应去重为 2 个独立来源，实际=' + totals.uniqueEvidenceCount);
  assert.equal(new Set([
    totals.observationCount, totals.evidenceEntryCount, totals.uniqueEvidenceCount,
  ]).size, 3, '❌ 三计数未区分：本用例（4/3/2）三数应两两不同，实际=' + JSON.stringify(totals));

  // 读口 1（计数函数）：与库逐行一致（observation_count / evidence_count / unique_count 列）
  for (const eventId of uniqueEventIds(records)) {
    const row = db().prepare(
      'SELECT observation_count, evidence_count, unique_count FROM tomorrow_events WHERE event_id = ?'
    ).get(String(eventId));
    assert.ok(row, '库中应有该事件行：' + eventId);
    const counts = eventCountsOf(db(), eventId);
    assert.ok(counts, '❌ 待接线：eventCountsOf 读不到事件计数');
    assert.equal(counts.observationCount, Number(row.observation_count),
      '❌ 读口与库不一致：eventCountsOf.observationCount 应等于 tomorrow_events.observation_count');
    assert.equal(counts.evidenceEntryCount, Number(row.evidence_count),
      '❌ 读口与库不一致：eventCountsOf.evidenceEntryCount 应等于 tomorrow_events.evidence_count（读口=' +
      counts.evidenceEntryCount + ' 库=' + row.evidence_count + '）');
    assert.equal(counts.uniqueEvidenceCount, Number(row.unique_count),
      '❌ 读口与库不一致：eventCountsOf.uniqueEvidenceCount 应等于 tomorrow_events.unique_count（读口=' +
      counts.uniqueEvidenceCount + ' 库=' + row.unique_count + '）');
  }

  // 读口 2（热度端点纯函数）：items 暴露三计数，且与计数函数口径一致
  const events = listEventsFor(actor, { feedbackIds: '[]' });
  assert.ok(events.length >= 1, '热度读口应能读到 actor 事件（实际事件数=' + events.length + '）');
  const hot = hotOf(events, { now: Date.now() + 1000 });
  assert.equal(hot.object, 'insight-hot', '热度读口 object 不应改名');
  const item = hot.items.find((it) => it && it.key === topic);
  assert.ok(item, '热度读口应返回该主题组（实际 items=' + JSON.stringify(hot.items) + '）');
  assert.equal(item.count, EXPECTED.observationCount, '现有 count 口径应保留 = observationCount（前端「最近 7 天出现 N 次」不回归）');
  assert.equal(item.observationCount, EXPECTED.observationCount,
    '❌ 待接线：hot items 未返回 observationCount（实际=' + item.observationCount + '）');
  assert.equal(item.evidenceEntryCount, EXPECTED.evidenceEntryCount,
    '❌ 待接线：hot items 未返回 evidenceEntryCount（实际=' + item.evidenceEntryCount + '）');
  assert.equal(item.uniqueEvidenceCount, EXPECTED.uniqueEvidenceCount,
    '❌ 待接线：hot items 未返回 uniqueEvidenceCount（实际=' + item.uniqueEvidenceCount + '）');
});
