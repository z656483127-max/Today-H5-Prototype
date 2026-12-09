#!/usr/bin/env node
// KG-04 1 跳命中率统计（只读、不改任何数据；只存/读事实 id，不读问句原文）。
// 用法：node scripts/ops/kg-hop-stats.mjs --actor=<ownerId> [--days=7]
//
// 统计口径（research §4-问题6 解法2/3 / kg-plan §3.6）：
//   轮次 N            = channel=chat|voice 的事件数（他实际说过的每一轮）
//   有检索的轮次 M    = channel=system 且正文以「检索命中：」开头（本轮走了按需检索）
//   1 跳命中轮次 H    = channel=system 且正文以「图谱一跳命中：」开头（R1b 命中了事实）
//   命中率（检索口径）= H / M；命中率（全部轮次口径）= H / N
// 「疑似被用上」的粗口径：1 跳命中过的 factId 之后又出现在「检索命中：」里 → 认定这条事实在后续轮次里还被需要。
//
// 免责：语义采纳率（模型是否真的用了这条事实）需要判官，本脚本不测。
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const HOP_PREFIX = '图谱一跳命中：';
const RETRIEVAL_PREFIX = '检索命中：';
const argOf = (key, fallback) => {
  const hit = process.argv.find((a) => a.startsWith('--' + key + '='));
  return hit ? hit.slice(('--' + key + '=').length) : fallback;
};

const actor = argOf('actor', '');
const days = Number(argOf('days', '7'));
if (!actor) {
  console.error('用法：node scripts/ops/kg-hop-stats.mjs --actor=<ownerId> [--days=7]');
  process.exit(2);
}
if (!Number.isFinite(days) || days <= 0) {
  console.error('--days 必须是正数');
  process.exit(2);
}

const since = Date.now() - days * 864e5;
const atOf = (text) => {
  const ms = Date.parse(String(text || ''));
  return Number.isFinite(ms) ? ms : null;
};
const idsOf = (text, prefix) => String(text || '').slice(prefix.length).split(/[;,]/).map((s) => s.trim()).filter(Boolean);

let listEventsFor;
try {
  ({ listEventsFor } = await import(pathToFileURL(path.join(root, 'server/tomorrow/discovery/eventReader.js')).href));
} catch (error) {
  console.error('读取事件层失败：' + (error && error.message));
  process.exit(1);
}

const all = listEventsFor(actor, { limit: 20000 });
const events = all.filter((event) => {
  const at = atOf(event && event.recorded_at);
  return at === null || at >= since;
});

const turns = events.filter((e) => e && (e.channel === 'chat' || e.channel === 'voice'));
const retrievals = events.filter((e) => e && e.channel === 'system' && String(e.text || '').startsWith(RETRIEVAL_PREFIX));
const hops = events.filter((e) => e && e.channel === 'system' && String(e.text || '').startsWith(HOP_PREFIX));

const hopFactIds = new Set();
for (const hop of hops) for (const id of idsOf(hop.text, HOP_PREFIX)) hopFactIds.add(id);
const laterIds = new Set();
for (const retrieval of retrievals) for (const id of idsOf(retrieval.text, RETRIEVAL_PREFIX)) laterIds.add(id);
let reused = 0;
for (const id of hopFactIds) if (laterIds.has(id)) reused++;

const pct = (part, total) => (total > 0 ? (part / total * 100).toFixed(1) + '%' : 'n/a');
const N = turns.length;
const M = retrievals.length;
const H = hops.length;

console.log('actor=' + actor + '  最近 ' + days + ' 天');
console.log('轮次（channel=chat/voice 事件）= ' + N + ' ｜ 有检索的轮次（检索命中：）= ' + M + ' ｜ 图谱 1 跳命中轮次 = ' + H);
console.log('命中率（检索轮次口径）= ' + H + '/' + M + ' = ' + pct(H, M) + ' ｜（全部轮次口径）= ' + H + '/' + N + ' = ' + pct(H, N));
console.log('1 跳命中 fact 数 = ' + hopFactIds.size + ' ｜ 之后再次被检索的 factId 数 = ' + reused + '（"疑似被用上"的粗口径）');
if (!all.length) console.log('（事件层里没有这个 actor 的事件；确认 --actor 是 ownerId，且事件库路径/环境与线上一致）');
console.log('免责：语义采纳率需要判官，本脚本不测；只测"命中"，不测"被用上"。');
