#!/usr/bin/env node
'use strict';
/* e1-today-recheck.cjs — R7.1 E1 快速复验（只读）：生产同款 env 实例（默认 3835）下 Today 批次/首卡/计数/标点。
 * 验证：/api/tomorrow/feed/batches 200；今日 batch count=1 = 带豆包去洗澡；Today 批次流与首卡渲染；
 *       hero/brief/待处置/任务列表计数口径；`。，` 叠标点是否仍在；网络 4xx。
 * 用法：node scripts/today-align/e2e/e1-today-recheck.cjs --base http://127.0.0.1:3835 --tag r71-e1
 */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const ROOT = path.resolve(__dirname, '..', '..', '..');
const WALK = path.join(ROOT, 'docs', 'handover', 'today-align-walk');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : d; };
const BASE = String(arg('base', process.env.WALK_BASE || 'http://127.0.0.1:3835')).replace(/\/+$/, '');
const TAG = arg('tag', 'r71-e1');
const SHOTS = path.join(WALK, 'shots', TAG);
const OUT = path.join(WALK, 'evidence', TAG + '-today.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const u = new URL(BASE);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw new Error('loopback only: ' + BASE);
  fs.mkdirSync(SHOTS, { recursive: true });
  const E = { at: new Date().toISOString(), base: BASE, tag: TAG, note: 'R7.1 E1 快速复验（只读，生产同款 env）', shots: [], network: { bad: [], pageErrors: [] }, api: {} };
  const shot = async (page, name, opt) => { const abs = path.join(SHOTS, name); await page.screenshot(Object.assign({ path: abs, animations: 'disabled', timeout: 20000 }, opt || {})).catch(() => {}); const rel = 'docs/handover/today-align-walk/shots/' + TAG + '/' + name; E.shots.push(rel); return rel; };
  const T = async (page, sel, n) => { try { const s = (await page.locator(sel).first().innerText({ timeout: 2000 })).trim(); return s.length > (n || 4000) ? s.slice(0, n || 4000) + '…' : s; } catch { return ''; } };
  // health wait (up to 60s)
  let health = null;
  for (let i = 0; i < 60 && !health; i++) { try { const r = await fetch(BASE + '/api/health', { signal: AbortSignal.timeout(4000) }); if (r.ok) health = { status: r.status, json: await r.json() }; } catch { /* retry */ } if (!health) await sleep(1000); }
  if (!health) { E.fatal = 'health not ready within 60s'; fs.writeFileSync(OUT, JSON.stringify(E, null, 2)); console.error('health not ready: ' + BASE); process.exit(2); }
  E.health = { status: health.status, keys: Object.keys(health.json || {}), readOnly: health.json && health.json.readOnly, uptimeSec: health.json && health.json.uptimeSec, flags: (health.json && (health.json.flags || (health.json.release && health.json.release.flags) || (health.json.release && health.json.release.env) || null)) || null, release: health.json && health.json.release ? Object.keys(health.json.release) : null, raw: JSON.stringify(health.json).slice(0, 3000) };
  console.log('health ok:', JSON.stringify({ status: health.status, uptime: health.json && health.json.uptimeSec, hasFlags: !!E.health.flags, keys: E.health.keys }).slice(0, 500));

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', colorScheme: 'light' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => E.network.pageErrors.push(String(e).slice(0, 500)));
  page.on('response', (r) => { if (r.status() >= 400) E.network.bad.push({ status: r.status(), method: r.request().method(), url: r.url().replace(BASE, '') }); });
  try {
    await page.goto(BASE + '/user-login.html', { waitUntil: 'domcontentloaded', timeout: 40000 });
    await page.waitForTimeout(800);
    await page.fill('#accountInput', 'beta05'); await page.fill('#passwordInput', (process.env.BETA05_PASSWORD || '')); await page.click('#loginPwdBtn');
    await page.waitForURL(/tomorrow\.html/, { timeout: 30000 });
    await page.waitForTimeout(1400);
    E.login = { url: page.url(), at: new Date().toISOString() };
    // onboarding（fresh context；先点左侧可见部分，再兜底 JS；记录中心是否被铃铛挡）
    const ob = await page.evaluate(() => { const o = document.querySelector('#onboarding'); if (!o || o.hidden) return { visible: false }; const b = document.querySelector('#obSkipAll'); let center = null; if (b) { const r = b.getBoundingClientRect(); const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); center = el ? (el.id || el.className || el.tagName) : null; } return { visible: true, skipCenterElement: center }; }).catch(() => ({ visible: false }));
    E.onboarding = ob;
    if (ob.visible) {
      try { await page.locator('#obSkipAll').click({ timeout: 1500, position: { x: 10, y: 16 } }); } catch { await page.evaluate(() => { const b = document.querySelector('#obSkipAll'); if (b) b.click(); }); }
      await page.waitForTimeout(1000);
      E.onboarding.hiddenAfter = await page.locator('#onboarding').evaluate((el) => !!el.hidden).catch(() => null);
    }
    // Today
    await page.locator('.tabbar [data-tab="today"]').click({ timeout: 5000 });
    await page.waitForTimeout(1200);
    // 等批次骨架消失 / tb-slot 出现（最多 15s），再稳 2.5s
    let waited = 0;
    for (let i = 0; i < 30; i++) {
      const n = await page.locator('#todayBatchesList .tb-slot').count().catch(() => 0);
      const loading = await page.evaluate(() => { const sk = document.querySelector('#todayBatchesSkeleton'); return !!(sk && !sk.hidden && sk.offsetParent !== null); }).catch(() => false);
      if (n > 0 || (!loading && i > 5)) break;
      await page.waitForTimeout(500); waited += 500;
    }
    await page.waitForTimeout(2500);
    E.today = {
      batchWaitMs: waited,
      heroDate: await T(page, '#heroDate', 100), heroTitle: await T(page, '#page-today .hero-t', 100), heroLede: await T(page, '#heroLede', 600),
      briefText: await T(page, '#briefText', 1500),
      batchMeta: await T(page, '#todayBatchesMeta', 300),
      batchLabels: await page.locator('#todayBatchesList .tb-label, #todayBatchesList .tb-count, #todayBatchesList .tb-date').allInnerTexts().catch(() => []),
      batchSlots: await page.locator('#todayBatchesList .tb-slot').count().catch(() => 0),
      batchSlotsText: await page.evaluate(() => [...document.querySelectorAll('#todayBatchesList .tb-slot')].map((s) => (s.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 500))),
      batchText: (await T(page, '#todayBatchesList', 4000)).replace(/\n+/g, ' / ').slice(0, 3000),
      batchVisible: await page.locator('#todayBatches').isVisible().catch(() => false),
      batchEmptyVisible: await page.locator('#todayBatchesEmpty').isVisible().catch(() => false),
      batchErrorVisible: await page.locator('#todayBatchesError').isVisible().catch(() => false),
      tckVisible: await page.locator('#tckToday').isVisible().catch(() => false), tckText: (await T(page, '#tckToday', 1500)).replace(/\n+/g, ' / ').slice(0, 1200),
      todaySched: (await T(page, '#todaySchedBody', 500)).replace(/\n+/g, ' / '),
      quick: await page.locator('#todayQuick button').allInnerTexts().catch(() => []),
      aboveFold: await page.evaluate(() => { const root = document.querySelector('#page-today'); if (!root) return ''; const vh = innerHeight; const out = []; const seen = new Set(); const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n; while ((n = tw.nextNode())) { const t = (n.textContent || '').replace(/\s+/g, ' ').trim(); if (!t) continue; const el = n.parentElement; if (!el || seen.has(el)) continue; const r = el.getBoundingClientRect(); if (r.width === 0 || r.height === 0 || r.bottom <= 2 || r.top >= vh - 2) continue; seen.add(el); out.push(t); if (out.length > 80) break; } return out.join(' | ').slice(0, 2000); }).catch(() => ''),
      pageText: (await T(page, '#page-today', 16000)),
      state: await page.evaluate(() => ({ htmlTab: document.documentElement.getAttribute('data-tab'), scrollW: document.documentElement.scrollWidth, innerW: innerWidth, scrollH: document.documentElement.scrollHeight })).catch(() => ({})),
    };
    E.today.shot = await shot(page, '10-today-390.png');
    E.today.shotFull = await shot(page, '11-today-390-full.png', { fullPage: true });
    // 关键文本检查
    E.checks = {
      heroHas1Card: /1\s*张卡片/.test(E.today.heroLede), heroMentionsDaodoubao: /带豆包去洗澡/.test(E.today.heroLede),
      briefHas1Card: /1\s*张卡片/.test(E.today.briefText), briefMentionsDaodoubao: /带豆包去洗澡/.test(E.today.briefText),
      briefNoError: !/没读到|暂时没读到/.test(E.today.briefText),
      batchSlot1: E.today.batchSlots === 1, firstBatchIsDaodoubao: (E.today.batchSlotsText[0] || '').includes('带豆包去洗澡'),
      dotComma: ((E.today.pageText || '').match(/。\s*，/g) || []).length,
      dotCommaSamples: ((E.today.pageText || '').match(/.{0,22}。\s*，.{0,22}/g) || []).slice(0, 5),
      loadingMeta: /正在加载批次/.test(E.today.batchMeta),
    };
    // API 同 session
    E.api = await page.evaluate(async () => {
      const out = {};
      for (const p of ['/api/tomorrow/feed/batches?limit=5', '/api/tomorrow/brief', '/api/tomorrow/briefs', '/api/tomorrow/tasks?limit=100', '/api/tomorrow/insights', '/api/tomorrow/insight-board', '/api/health?detail=1']) {
        try { const r = await fetch(p, { headers: { 'x-requested-with': 'fetch' }, credentials: 'same-origin', cache: 'no-store' }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* */ } out[p] = { status: r.status, json: j, text: j ? undefined : t.slice(0, 300) }; } catch (e) { out[p] = { status: 0, error: String(e) }; }
      }
      return out;
    });
    const B = E.api['/api/tomorrow/feed/batches?limit=5'];
    if (B && B.json) {
      const batches = Array.isArray(B.json.batches) ? B.json.batches : (Array.isArray(B.json.items) ? B.json.items : (Array.isArray(B.json) ? B.json : []));
      E.batches = {
        status: B.status, keys: Object.keys(B.json), topCount: B.json.count, topKeys: Object.keys(B.json).slice(0, 12),
        list: batches.slice(0, 5).map((b) => ({ dayKey: b.dayKey, label: b.label, count: b.count, itemCount: Array.isArray(b.items) ? b.items.length : null, items: (b.items || []).slice(0, 5).map((it) => ({ id: it.id, taskId: it.taskId, title: it.title || it.name || it.card && it.card.title, keys: Object.keys(it).slice(0, 12) })) })),
      };
      E.batches.today = (E.batches.list || []).find((b) => b.dayKey === '2026-12-15') || (E.batches.list || [])[0] || null;
    } else E.batches = { status: B && B.status, error: B && B.error, text: B && B.text };
    const br = E.api['/api/tomorrow/brief'];
    E.briefApi = br && br.json ? { status: br.status, counts: br.json.counts, liveText: br.json.liveText, morning: br.json.morning, evening: br.json.evening, timeZone: br.json.timeZone, businessDate: br.json.businessDate } : { status: br && br.status };
    const tj = E.api['/api/tomorrow/tasks?limit=100'] && E.api['/api/tomorrow/tasks?limit=100'].json;
    if (tj) E.tasksApi = { items: (tj.items || []).length, hygiene: tj.hygiene ? { counts: tj.hygiene.counts, groups: (tj.hygiene.groups || []).map((g) => ({ kind: g.kind, key: g.key, count: g.count })) } : null, byTitle: (tj.items || []).reduce((m, x) => { const k = x.title || x.name || ''; m[k] = (m[k] || 0) + 1; return m; }, {}) };
    const ins = E.api['/api/tomorrow/insights'] ? E.api['/api/tomorrow/insights'].json : null;
    E.insightsApi = ins ? { status: E.api['/api/tomorrow/insights'].status, items: (ins.items || []).length, text: JSON.stringify(ins.items || []).slice(0, 800) } : null;
    if (E.api['/api/health?detail=1'] && E.api['/api/health?detail=1'].json) E.healthFromPage = { keys: Object.keys(E.api['/api/health?detail=1'].json), flags: E.api['/api/health?detail=1'].json.flags || (E.api['/api/health?detail=1'].json.release && E.api['/api/health?detail=1'].json.release.flags) || null, raw: JSON.stringify(E.api['/api/health?detail=1'].json).slice(0, 2500) };
    // 任务页（计数/冲突提示/列表 vs brief）
    await page.locator('.tabbar [data-tab="tasks"]').click({ timeout: 5000 });
    await page.waitForTimeout(2600);
    const tpages = await T(page, '#page-tasks', 12000);
    E.tasksUi = {
      cards: await page.locator('#taskList .task-card').count().catch(() => 0),
      groups: await page.evaluate(() => [...document.querySelectorAll('#taskList .task-group')].map((g) => ({ title: ((g.querySelector('.task-group-title') || {}).innerText || '').trim(), n: g.querySelectorAll('.task-card').length }))).catch(() => []),
      conflictCue: /重复|冲突|合并|相似|建议保留|同题/.test(tpages), len: tpages.length,
      textHead: tpages.replace(/\n+/g, ' / ').slice(0, 1200),
      counts: { quarter: (tpages.match(/交季度报告/g) || []).length, sleep: (tpages.match(/睡觉/g) || []).length },
      shot: await shot(page, '40-tasks-390.png'),
    };
    E.countsCompare = { heroLede: E.today.heroLede, briefText: E.today.briefText, briefPendingTasks: E.briefApi && E.briefApi.counts && E.briefApi.counts.pendingTasks, tasksUiCards: E.tasksUi.cards, tasksUiGroups: E.tasksUi.groups, tasksApiItems: E.tasksApi && E.tasksApi.items, tasksHygienePending: E.tasksApi && E.tasksApi.hygiene && E.tasksApi.hygiene.counts && E.tasksApi.hygiene.counts.pending, tasksHygieneOpen: E.tasksApi && E.tasksApi.hygiene && E.tasksApi.hygiene.counts && E.tasksApi.hygiene.counts.open };
  } catch (e) { E.fatal = String((e && e.stack) || e).slice(0, 1500); try { E.fatalShot = await shot(page, '99-fatal.png'); } catch { /* */ } }
  E.finishedAt = new Date().toISOString();
  fs.writeFileSync(OUT, JSON.stringify(E, null, 2));
  console.log('WROTE', OUT);
  console.log('HEALTH flags:', JSON.stringify(E.health && E.health.flags).slice(0, 700));
  console.log('batches API:', E.batches && E.batches.status, '| today:', JSON.stringify(E.batches && E.batches.today).slice(0, 500));
  console.log('checks:', JSON.stringify(E.checks));
  console.log('counts:', JSON.stringify(E.countsCompare));
  console.log('tasksUi:', JSON.stringify(E.tasksUi && { cards: E.tasksUi.cards, conflictCue: E.tasksUi.conflictCue, counts: E.tasksUi.counts, groups: E.tasksUi.groups }));
  console.log('bad:', JSON.stringify((E.network.bad || []).map((x) => x.status + ' ' + x.method + ' ' + x.url).slice(0, 15)));
  console.log('pageErrors:', E.network.pageErrors.length, E.fatal || '');
  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
