// F4 存储性能观测 · 结论自检（2026-12-11）
// 读 storage-perf-probe.mjs 产出的 JSON，核对报告里的量级判断是否站得住（阈值留了余量，换台机器也应成立）：
//   ① run-ledger 单文件在 100 人规模已经明显慢（append 中位 > 100ms）；
//   ② 同规模分片后 append 至少快 5 倍（且 < 50ms）；
//   ③ 单文件体积越大整写越慢：5MB 档 > 50ms、30MB 档 > 5MB 档的 3 倍；
//   ④ 追加写/SQLite 的量级优势：SQLite 单写 < 1ms，NDJSON 扫描 < 100ms；
//   ⑤ 文件大小外推与报告一致（run-ledger 100 人 > 20MB；messages 100 人 > 3MB）。
// 用法：node scripts/dev/storage-perf-verify.mjs <probe.json>
import fs from 'node:fs';

const file = process.argv[2];
if (!file) { console.error('用法: node scripts/dev/storage-perf-verify.mjs <probe.json>'); process.exit(2); }
const r = JSON.parse(fs.readFileSync(file, 'utf8'));
const fail = [];
const ok = [];
const check = (name, cond, detail) => (cond ? ok : fail).push(name + (detail ? ' — ' + detail : ''));
const find = (store, users) => r.scenarios.find((s) => s.store === store && s.users === users);

const ledger100 = find('run-ledger.json', 100);
const shard100 = find('run-ledger.json (分片/人)', 100);
check('100 人 run-ledger 单文件 append 中位 > 100ms', ledger100 && ledger100.write.medianMs > 100, ledger100 && ledger100.write.medianMs + 'ms');
check('100 人分片 append 中位 < 50ms', shard100 && shard100.write.medianMs < 50, shard100 && shard100.write.medianMs + 'ms');
check('分片比单文件至少快 5 倍', ledger100 && shard100 && shard100.write.medianMs * 5 <= ledger100.write.medianMs,
  ledger100 && shard100 && (ledger100.write.medianMs / Math.max(shard100.write.medianMs, 0.01)).toFixed(1) + 'x');
check('100 人 run-ledger 单文件 > 20MB', ledger100 && ledger100.fileBytes > 20 * 1048576, ledger100 && (ledger100.fileBytes / 1048576).toFixed(1) + 'MB');
check('100 人 messages > 3MB', (find('messages.json', 100)?.fileBytes || 0) > 3 * 1048576, ((find('messages.json', 100)?.fileBytes || 0) / 1048576).toFixed(2) + 'MB');

const curve = Object.fromEntries((r.sizeCurve || []).map((c) => [c.sizeMb, c]));
check('5MB 档整写中位 > 50ms', curve[5] && curve[5].write.medianMs > 50, curve[5] && curve[5].write.medianMs + 'ms');
check('30MB 档 > 5MB 档 × 3', curve[30] && curve[5] && curve[30].write.medianMs > curve[5].write.medianMs * 3,
  curve[30] && curve[5] && (curve[30].write.medianMs / curve[5].write.medianMs).toFixed(1) + 'x');

check('SQLite 单写 < 1ms', r.prototype.sqlite.writeMs < 1, r.prototype.sqlite.writeMs + 'ms');
check('NDJSON 全量扫描 < 100ms', r.prototype.ndjson.scanMs < 100, r.prototype.ndjson.scanMs + 'ms');
check('NDJSON 追加 < 50ms', r.prototype.ndjson.writeMs < 50, r.prototype.ndjson.writeMs + 'ms');

for (const line of ok) console.log('PASS ' + line);
for (const line of fail) console.log('FAIL ' + line);
console.log('\n' + ok.length + ' passed, ' + fail.length + ' failed');
process.exit(fail.length ? 1 : 0);
