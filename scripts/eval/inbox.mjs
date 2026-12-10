#!/usr/bin/env node
// 失败样本回流 → 评测候选（cc 2026-12-10）：把内测里真出错的轮次（当场被更正 / 被点「不对」）整理成待审草稿。
// 用法：STORE_DATA_DIR=<数据目录> node scripts/eval/inbox.mjs [--out drafts.json]
// 输出去掉账号编号；rating_down 按消息编号回查他上一句话与那条回复。草稿要人工审（补期望工具/该不该更正、锁定那一轮事实）后再并进评测集，
// 不自动并入（cases.json 是冻结 schema，见 README §7）。
// 2026-12-11 F10：草稿补「系统回复摘录 + turnId/msgId」，让审阅人能定位现场；仍不含账号/owner。
import fs from 'node:fs';
import path from 'node:path';
import { listEvalCandidates } from '../../server/tomorrow/evalInbox.js';

const dir = process.env.STORE_DATA_DIR || path.join(process.cwd(), 'data');
const out = (() => { const i = process.argv.indexOf('--out'); return i > 0 ? process.argv[i + 1] : null; })();
let convs = [];
try { convs = JSON.parse(fs.readFileSync(process.env.TOMORROW_MESSAGES_PATH || path.join(dir, 'messages.json'), 'utf8')).conversations || []; } catch { convs = []; }
function requestBefore(actor, msgId) {
  for (const row of convs) {
    if (row.actor !== actor) continue;
    const i = row.items.findIndex((m) => m.id === msgId);
    if (i > 0) { for (let j = i - 1; j >= 0; j--) if (row.items[j].role === 'user' && row.items[j].private !== true) return String(row.items[j].text).slice(0, 300); }
  }
  return '';
}
function timeOf(value) { return typeof value === 'number' ? value : Date.parse(value); }
// 回复摘录：rating_down 用 msgId 精确定位；claim/其它用候选时间 at 就近匹配同账号的 assistant（±3 分钟，避免张冠李戴）。
// 只输出正文前 500 字，不输出 actor / owner / 会话归属。
function replyFor(actor, x) {
  const rows = convs.filter((row) => row.actor === actor);
  if (x.msgId) {
    for (const row of rows) {
      const hit = row.items.find((m) => m.id === x.msgId);
      if (hit && hit.role === 'assistant') return String(hit.text || '').slice(0, 500);
    }
  }
  const at = timeOf(x.at);
  if (!Number.isFinite(at)) return '';
  let best = null, bestDiff = Infinity;
  for (const row of rows) {
    for (const m of row.items) {
      if (m.role !== 'assistant') continue;
      const diff = Math.abs(timeOf(m.ts) - at);
      if (Number.isFinite(diff) && diff <= 3 * 60e3 && diff < bestDiff) { best = m; bestDiff = diff; }
    }
  }
  return best ? String(best.text || '').slice(0, 500) : '';
}
const drafts = listEvalCandidates().map((x, n) => ({
  draftId: 'inbox-' + (n + 1), kind: x.kind, reasons: x.reasons, at: x.at,
  request: x.request || (x.msgId ? requestBefore(x.actor, x.msgId) : ''),
  reply: replyFor(x.actor, x),
  turnId: x.turnId || null, msgId: x.msgId || null,
  todo: '补 expect（该用哪些工具 / 该不该更正）+ 锁定这一轮事实后并入评测集（升版，见 F10 周流程）',
})).filter((d) => d.request);
const text = JSON.stringify({ object: 'evalInboxDrafts', count: drafts.length, drafts }, null, 2);
if (out) fs.writeFileSync(out, text); else process.stdout.write(text + '\n');
