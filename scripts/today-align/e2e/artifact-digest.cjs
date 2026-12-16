#!/usr/bin/env node
'use strict';
/* artifact-digest.cjs — 走查辅助（只读）：以 beta05 登录一个副本实例，取 /api/tomorrow/artifacts 列表 +
 * 本轮探针里出现但未在列表的链接，下载产物到 docs/handover/today-align-walk/evidence/artifacts-<phase>/，
 * 写 manifest artifact-digest-<phase>.json；docx/html 文本由 extract-artifacts.py 抽出后人工盲评。
 * 只读：不改产品数据；只写自己 evidence 目录。
 * 用法：node scripts/today-align/e2e/artifact-digest.cjs --phase after --base http://127.0.0.1:3832
 */
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..', '..', '..');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : d; };
const env = (k, d) => (process.env[k] !== undefined ? process.env[k] : d);
const PHASE = arg('phase', env('WALK_PHASE', 'after'));
const TAGA = PHASE === 'r71final' ? 'r71-final' : PHASE;
const BASE = String(arg('base', env('WALK_BASE', PHASE === 'after' ? 'http://127.0.0.1:3832' : PHASE === 'r71final' ? 'http://127.0.0.1:3844' : 'http://127.0.0.1:3831'))).replace(/\/+$/, '');
const USER = arg('user', env('WALK_U1_USER', 'beta05'));
const PASS = arg('pass', env('WALK_U1_PASS', (process.env.BETA05_PASSWORD || '')));
const WALK = path.join(ROOT, 'docs', 'handover', 'today-align-walk');
const OUTDIR = path.join(WALK, 'evidence', 'artifacts-' + TAGA);
const EVFILE = path.join(WALK, 'evidence', 'user-walk-' + TAGA + '.json');
const MAN = path.join(WALK, 'evidence', 'artifact-digest-' + TAGA + '.json');
(async () => {
  const u = new URL(BASE);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) || ['3803', '3804', '3805'].includes(u.port)) throw new Error('只允许回环副本：' + BASE);
  fs.mkdirSync(OUTDIR, { recursive: true });
  const lr = await fetch(BASE + '/api/auth/login/password', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, referer: BASE + '/user-login.html', 'x-requested-with': 'fetch' }, body: JSON.stringify({ account: USER, password: PASS, remember: false }) });
  const lj = await lr.json();
  if (!lr.ok || !lj.ok) throw new Error('login failed: ' + lr.status + ' ' + JSON.stringify(lj).slice(0, 200));
  const cookies = (lr.headers.getSetCookie ? lr.headers.getSetCookie() : [lr.headers.get('set-cookie') || '']).map((x) => String(x).split(';')[0]).filter(Boolean).join('; ');
  const H = { cookie: cookies, accept: '*/*', 'x-requested-with': 'fetch', referer: BASE + '/tomorrow.html' };
  const listRes = await fetch(BASE + '/api/tomorrow/artifacts?limit=100', { headers: H });
  const listJson = await listRes.json();
  const items = Array.isArray(listJson.items) ? listJson.items : [];
  let probeLinks = [];
  try { const E = JSON.parse(fs.readFileSync(EVFILE, 'utf8')); probeLinks = (E.probes || []).flatMap((p) => (p.links || []).map((l) => ({ probe: p.id, href: l.href, text: l.text }))); } catch { /* */ }
  const manifest = { phase: PHASE, base: BASE, at: new Date().toISOString(), artifactsApi: { status: listRes.status, count: items.length, keys: Object.keys(listJson).slice(0, 10) }, items: [], probeLinks: probeLinks.map((x) => ({ ...x })), unlistedProbeLinks: [] };
  const saved = new Map();
  async function save(hash, meta, href) {
    if (saved.has(hash)) return saved.get(hash);
    let r;
    try { r = await fetch(BASE + href, { headers: H, redirect: 'follow' }); } catch (e) { return { hash, error: String(e).slice(0, 200) }; }
    const buf = Buffer.from(await r.arrayBuffer());
    const ct = r.headers.get('content-type') || '';
    const cd = r.headers.get('content-disposition') || '';
    let ext = '.bin';
    if (/html/i.test(ct)) ext = '.html'; else if (/wordprocessingml|officedocument\.word/i.test(ct)) ext = '.docx'; else if (/pdf/i.test(ct)) ext = '.pdf'; else if (/json/i.test(ct)) ext = '.json'; else if (/text\/plain/i.test(ct)) ext = '.txt';
    const m = /filename\*?=(?:UTF-8'')?["']?([^;"']+)/i.exec(cd);
    let baseName = m ? decodeURIComponent(m[1]) : (meta.filename || meta.title || hash.slice(0, 12));
    baseName = String(baseName).replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 80);
    if (!/\.[a-z0-9]{2,5}$/i.test(baseName)) baseName += ext;
    const file = path.join(OUTDIR, hash.slice(0, 10) + '--' + baseName);
    fs.writeFileSync(file, buf);
    const rec = { hash, status: r.status, contentType: ct, bytes: buf.length, saved: path.relative(ROOT, file).replace(/\\/g, '/'), savedName: path.basename(file) };
    saved.set(hash, rec); return rec;
  }
  for (const it of items) {
    const hash = it.hash || '';
    const href = it.downloadUrl || it.previewUrl || ('/api/generate/v1/artifacts/' + encodeURIComponent(hash) + '?dl=1');
    const rec = await save(hash, it, href);
    manifest.items.push({ hash, title: it.title, filename: it.filename, kind: it.kind, template: it.template, createdAt: it.createdAt, sourcesCount: it.sourcesCount, gaps: (it.gaps || []).map((g) => g.need || g.sectionId || g), docVersion: it.docVersion, taskId: it.taskId, conversationId: it.conversationId, ...rec });
  }
  for (const pl of probeLinks) {
    const hash = (pl.href || '').split('?')[0].split('/').pop();
    if (!hash) continue;
    const known = items.some((it) => it.hash === hash);
    if (known) { pl.inList = true; continue; }
    const rec = await save(hash, { filename: 'probe-' + pl.probe + '-' + hash.slice(0, 8) }, pl.href);
    manifest.unlistedProbeLinks.push({ ...pl, hash, ...rec });
  }
  fs.writeFileSync(MAN, JSON.stringify(manifest, null, 2));
  console.log('artifact digest →', MAN);
  console.log('artifacts:', items.length, '| unlisted probe links:', manifest.unlistedProbeLinks.length);
  for (const it of manifest.items) console.log('  ', it.createdAt, '|', it.filename, '| src=' + it.sourcesCount, '| gaps=' + (it.gaps || []).length, '|', it.bytes + 'B', '| status=' + it.status);
  for (const it of manifest.unlistedProbeLinks) console.log('  UNLISTED', it.probe, '|', it.savedName, '|', it.bytes + 'B', '| status=' + it.status, it.error || '');
})().catch((e) => { console.error(e); process.exit(1); });
