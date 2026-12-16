#!/usr/bin/env node
// V2 辅助：把某个账号（默认 beta05）的全部产物原文抓到本地目录，供 D5 盲评（客户提案/周报/照护安排/今日安排页/可视化）。
// 用法：V2_BASE=http://127.0.0.1:3833 V2_OUT_DIR=docs/handover/today-align-walk/v2/before/all-artifacts node scripts/today-align/verify-v2-capture-artifacts.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BASE = String(process.env.V2_BASE || 'http://127.0.0.1:3833').replace(/\/+$/, '');
const OUT_DIR = path.resolve(ROOT, process.env.V2_OUT_DIR || 'docs/handover/today-align-walk/v2/before/all-artifacts');
const USER = process.env.V2_USER || 'beta05';
const PASS = process.env.V2_PASS || (process.env.BETA05_PASSWORD || '');
const PORT = new URL(BASE).port || '80';
if (!['127.0.0.1', 'localhost'].includes(new URL(BASE).hostname) || ['3803', '3804', '3805'].includes(PORT)) throw new Error('只允许回环非生产端口');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const lr = await fetch(BASE + '/api/tomorrow/authn/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, referer: BASE + '/user-login.html', 'x-requested-with': 'fetch' }, body: JSON.stringify({ username: USER, password: PASS }) });
  const lj = await lr.json(); if (lr.status !== 200) throw new Error('login failed ' + lr.status + ' ' + JSON.stringify(lj));
  const ck = lr.headers.getSetCookie(); const m = /tomorrow_session=([^;]+)/.exec(ck.join('; ')); if (!m) throw new Error('no cookie');
  const hs = { cookie: 'tomorrow_session=' + m[1], 'x-tomorrow-owner': lj.ownerId, origin: BASE, 'x-requested-with': 'fetch' };
  const ar = await fetch(BASE + '/api/tomorrow/artifacts?limit=100', { headers: hs }); const aj = await ar.json();
  const items = aj.items || [];
  const index = [];
  for (const it of items) {
    let saved = null;
    if (it.downloadUrl) {
      try {
        const r = await fetch(BASE + it.downloadUrl, { headers: hs, signal: AbortSignal.timeout(30000) });
        const ct = r.headers.get('content-type') || '';
        const ext = /html/.test(ct) ? 'html' : /word|officedocument/.test(ct) ? 'docx' : /pdf/.test(ct) ? 'pdf' : 'bin';
        const fname = (it.kind || 'art') + '-' + String(it.template || 'untitled').replace(/[^a-z0-9_-]/gi, '') + '-' + String(it.hash || '').slice(0, 10) + '.' + ext;
        const buf = Buffer.from(await r.arrayBuffer());
        fs.writeFileSync(path.join(OUT_DIR, fname), buf);
        saved = { file: fname, bytes: buf.length, status: r.status };
      } catch (e) { saved = { error: String(e && e.message || e) }; }
    }
    index.push({ hash: it.hash, kind: it.kind, template: it.template, title: it.title, filename: it.filename, conversationId: it.conversationId, taskId: it.taskId, sourcesCount: it.sourcesCount, gaps: it.gaps, createdAt: it.createdAt, saved });
  }
  fs.writeFileSync(path.join(OUT_DIR, 'artifacts-index.json'), JSON.stringify({ at: new Date().toISOString(), base: BASE, owner: lj.ownerId, count: items.length, items: index }, null, 1));
  console.log('captured ' + items.length + ' artifacts → ' + OUT_DIR);
  for (const x of index) console.log(' ', x.kind, x.template, '|', x.title, '|', x.saved && x.saved.file, '| sources=' + x.sourcesCount, 'gaps=' + (x.gaps && x.gaps.length));
}
main().catch((e) => { console.error('FATAL', e && e.stack || e); process.exitCode = 1; });
