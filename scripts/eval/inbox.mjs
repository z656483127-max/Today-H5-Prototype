#!/usr/bin/env node
// 失败样本回流 → 评测候选（cc 2026-12-10）：把内测里真出错的轮次（当场被更正 / 被点「不对」）整理成待审草稿。
// 用法：STORE_DATA_DIR=<数据目录> node scripts/eval/inbox.mjs [--out drafts.json]
// 输出去掉账号编号；rating_down 按消息编号回查他上一句话。草稿要人工审（补期望工具/该不该更正、锁定那一轮事实）后再并进 cases.json，
// 不自动并入（cases.json 是冻结 schema，见 README §7）。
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
const drafts = listEvalCandidates().map((x, n) => ({
  draftId: 'inbox-' + (n + 1), kind: x.kind, reasons: x.reasons, at: x.at,
  request: x.request || (x.msgId ? requestBefore(x.actor, x.msgId) : ''),
  todo: '补 expect（该用哪些工具 / 该不该更正）+ 锁定这一轮事实后并入 cases.json',
})).filter((d) => d.request);
const text = JSON.stringify({ object: 'evalInboxDrafts', count: drafts.length, drafts }, null, 2);
if (out) fs.writeFileSync(out, text); else process.stdout.write(text + '\n');
