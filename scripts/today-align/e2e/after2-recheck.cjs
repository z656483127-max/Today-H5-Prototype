#!/usr/bin/env node
'use strict';
/* after2-recheck.cjs — V1 快速复验（after2：brief 路由修复 + 照见质量闸）：
 * 登录 beta05 → Today brief/hero/首卡 → 照见 hot/bundles → 记忆 facts → 任务冲突提示 → 全景字段 → 通知；只读。
 * 用法：node scripts/today-align/e2e/after2-recheck.cjs --base http://127.0.0.1:3832
 */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const ROOT = path.resolve(__dirname, '..', '..', '..');
const WALK = path.join(ROOT, 'docs', 'handover', 'today-align-walk');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : d; };
const BASE = String(arg('base', 'http://127.0.0.1:3832')).replace(/\/+$/, '');
const SHOTS = path.join(WALK, 'shots', 'after2');
const OUT = path.join(WALK, 'evidence', 'user-walk-after2-recheck.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TEST_WORDS = ['GA26', '验收', '开发者', '我替你办成了', '生成了文件', '被检索的记忆', '虚构事实', 'memory-inject', 'people', 'health', 'life', 'PPT 11 页', '11 页'];
(async () => {
  const u = new URL(BASE);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw new Error('loopback only');
  fs.mkdirSync(SHOTS, { recursive: true });
  const E = { at: new Date().toISOString(), base: BASE, note: 'after2 快速复验（只读）：brief 路由 + hero 同源 + 照见质量闸；其余残余 S1 顺带核对', shots: [], api: {}, network: { bad: [], pageErrors: [] } };
  const shot = async (page, name) => { const abs = path.join(SHOTS, name); await page.screenshot({ path: abs, animation: 'disabled', timeout: 15000 }).catch(() => {}); const rel = 'docs/handover/today-align-walk/shots/after2/' + name; E.shots.push(rel); return rel; };
  const T = async (page, sel, n) => { try { const s = (await page.locator(sel).first().innerText({ timeout: 2000 })).trim(); return s.length > (n || 4000) ? s.slice(0, n || 4000) + '…' : s; } catch { return ''; } };
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', colorScheme: 'light' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => E.network.pageErrors.push(String(e).slice(0, 400)));
  page.on('response', (r) => { if (r.status() >= 400) E.network.bad.push({ status: r.status(), method: r.request().method(), url: r.url().replace(BASE, '') }); });
  try {
    await page.goto(BASE + '/user-login.html', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(700);
    await page.fill('#accountInput', 'beta05'); await page.fill('#passwordInput', (process.env.BETA05_PASSWORD || '')); await page.click('#loginPwdBtn');
    await page.waitForURL(/tomorrow\.html/, { timeout: 30000 }); await page.waitForTimeout(1300);
    // 跳过引导（fresh context；先点左侧可见部分，再兜底 JS）
    if (await page.locator('#onboarding').evaluate((el) => !el.hidden).catch(() => false)) {
      try { await page.locator('#obSkipAll').click({ timeout: 1500, position: { x: 10, y: 16 } }); } catch { await page.evaluate(() => { const b = document.querySelector('#obSkipAll'); if (b) b.click(); }); }
      await page.waitForTimeout(900);
      E.onboardingHidden = await page.locator('#onboarding').evaluate((el) => !!el.hidden).catch(() => null);
    }
    // Today
    await page.locator('.tabbar [data-tab="today"]').click({ timeout: 5000 }); await page.waitForTimeout(5000);
    E.today = {
      at: new Date().toISOString(),
      heroDate: await T(page, '#heroDate', 100), heroTitle: await T(page, '#page-today .hero-t', 100), heroLede: await T(page, '#heroLede', 500),
      briefText: await T(page, '#briefText', 1200), briefCard: await T(page, '#briefCard', 1500),
      tckText: await T(page, '#tckToday', 1200), tckVisible: await page.locator('#tckToday').isVisible().catch(() => false),
      batchMeta: await T(page, '#todayBatchesMeta', 200), batchSlots: await page.locator('#todayBatchesList .tb-slot').count().catch(() => 0),
      aboveFold: await page.evaluate(() => { const root = document.querySelector('#page-today'); if (!root) return ''; const vh = innerHeight; const out = []; const seen = new Set(); const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n; while ((n = tw.nextNode())) { const t = (n.textContent || '').replace(/\s+/g, ' ').trim(); if (!t) continue; const el = n.parentElement; if (!el || seen.has(el)) continue; const r = el.getBoundingClientRect(); if (r.width === 0 || r.height === 0 || r.bottom <= 2 || r.top >= vh - 2) continue; seen.add(el); out.push(t); if (out.length > 60) break; } return out.join(' | ').slice(0, 1500); }).catch(() => ''),
      pageTextHead: (await T(page, '#page-today', 3000)).replace(/\n+/g, ' | ').slice(0, 1800),
    };
    E.today.shot = await shot(page, '10-today-390.png');
    // API 同 session
    E.api = await page.evaluate(async () => {
      const out = {};
      for (const p of ['/api/tomorrow/brief', '/api/tomorrow/briefs', '/api/tomorrow/tasks?limit=100', '/api/tomorrow/insights', '/api/tomorrow/insight-board', '/api/tomorrow/memory?scope=global']) {
        try { const r = await fetch(p, { headers: { 'x-requested-with': 'fetch' }, credentials: 'same-origin', cache: 'no-store' }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} out[p] = { status: r.status, json: j, text: j ? undefined : t.slice(0, 300) }; } catch (e) { out[p] = { status: 0, error: String(e) }; }
      }
      return out;
    });
    const brief = E.api['/api/tomorrow/brief']; const briefs = E.api['/api/tomorrow/briefs'];
    E.brief = { status: brief && brief.status, keys: brief && brief.json ? Object.keys(brief.json) : null, body: brief && brief.json ? JSON.stringify(brief.json).slice(0, 1200) : null, briefsStatus: briefs && briefs.status, briefsMorning: briefs && briefs.json && briefs.json.morning };
    const tasksJ = E.api['/api/tomorrow/tasks?limit=100'] && E.api['/api/tomorrow/tasks?limit=100'].json;
    E.tasksSummary = tasksJ ? { items: (tasksJ.items || []).length, hygiene: tasksJ.hygiene && { counts: tasksJ.hygiene.counts, groups: (tasksJ.hygiene.groups || []).map((g) => ({ kind: g.kind, key: g.key, count: g.count, taskIds: g.taskIds })) } } : null;
    // 照见（抽屉 → insight）
    await page.locator('.tabbar [data-tab="chat"]').click({ timeout: 5000 }); await page.waitForTimeout(700);
    try { await page.locator('#drawerBtn').click({ timeout: 2000 }); } catch { await page.evaluate(() => { const b = document.querySelector('#drawerBtn'); if (b) b.click(); }); }
    await page.waitForTimeout(600);
    try { await page.locator('#drawerWrap:not([hidden]) [data-dsub="insight"]').click({ timeout: 2500 }); } catch { await page.evaluate(() => { const b = document.querySelector('[data-dsub="insight"]'); if (b) b.click(); }); }
    await page.waitForTimeout(2800);
    E.insight = { text: (await T(page, '#page-insight', 5000)).replace(/\n+/g, ' / ').slice(0, 3000), shot: await shot(page, '20-insight.png') };
    E.insight.hits = TEST_WORDS.filter((w) => E.insight.text.includes(w));
    E.insight.itemsFromApi = E.api['/api/tomorrow/insights'] && E.api['/api/tomorrow/insights'].json ? (E.api['/api/tomorrow/insights'].json.items || []).length : null;
    E.insight.apiHits = TEST_WORDS.filter((w) => JSON.stringify(E.api['/api/tomorrow/insights'] && E.api['/api/tomorrow/insights'].json || {}).includes(w));
    E.insight.board = E.api['/api/tomorrow/insight-board'] && E.api['/api/tomorrow/insight-board'].json ? { status: E.api['/api/tomorrow/insight-board'].status, keys: Object.keys(E.api['/api/tomorrow/insight-board'].json), testHits: TEST_WORDS.filter((w) => JSON.stringify(E.api['/api/tomorrow/insight-board'].json).includes(w)), len: JSON.stringify(E.api['/api/tomorrow/insight-board'].json).length } : null;
    // 返回 → 记忆
    try { await page.locator('#page-insight [data-sub-back]').click({ timeout: 2000 }); } catch { await page.evaluate(() => { const b = document.querySelector('[data-sub-back]'); if (b) b.click(); }); }
    await page.waitForTimeout(500);
    await page.locator('.tabbar [data-tab="memory"]').click({ timeout: 5000 });
    await page.waitForTimeout(4500);
    E.memory = {
      profile: await T(page, '#summaryBox', 2500), count: await T(page, '#memGridCount', 100),
      full: (await T(page, '#page-memory', 14000)),
      shot: await shot(page, '30-memory.png'),
      factMatches: await page.evaluate(() => [...document.querySelectorAll('#factList .mem-item')].map((c) => (c.innerText || '').replace(/\s+/g, ' ').trim()).filter((x) => /我替你办成了|生成了文件|验收|GA26|开发者/.test(x)).slice(0, 12)),
      allFactCount: await page.locator('#factList .mem-item').count().catch(() => 0),
    };
    E.memory.hits = TEST_WORDS.filter((w) => E.memory.full.includes(w));
    // 任务页（冲突提示是否露出）
    await page.locator('.tabbar [data-tab="tasks"]').click({ timeout: 5000 }); await page.waitForTimeout(2600);
    const tpages = (await T(page, '#page-tasks', 9000));
    E.tasksUi = { len: tpages.length, conflictCue: /重复|冲突|合并|相似|建议保留|同题/.test(tpages), textHead: tpages.replace(/\n+/g, ' / ').slice(0, 450), shot: await shot(page, '40-tasks.png'), counts: { quarter: (tpages.match(/交季度报告/g) || []).length, sleep: (tpages.match(/睡觉/g) || []).length } };
    // 全景（裸字段是否仍在）
    await page.locator('.tabbar [data-tab="chat"]').click({ timeout: 5000 }); await page.waitForTimeout(600);
    try { await page.locator('#drawerBtn').click({ timeout: 2000 }); } catch { await page.evaluate(() => { const b = document.querySelector('#drawerBtn'); if (b) b.click(); }); }
    await page.waitForTimeout(500);
    try { await page.locator('#drawerWrap:not([hidden]) [data-dsub="system"]').click({ timeout: 2500 }); } catch { await page.evaluate(() => { const b = document.querySelector('[data-dsub="system"]'); if (b) b.click(); }); }
    await page.waitForTimeout(2600);
    const sys = (await T(page, '#page-system', 7000));
    E.system = { rawFields: ['pendingCount', 'threshold', 'createdAt', 'disposition', '当前时间：'].filter((w) => sys.includes(w)), hasDynamicLabel: sys.includes('按你的指示筛的资讯'), shot: await shot(page, '50-system.png') };
    try { await page.locator('#page-system [data-sub-back]').click({ timeout: 2000 }); } catch { await page.evaluate(() => { const b = document.querySelector('[data-sub-back]'); if (b) b.click(); }); }
    await page.waitForTimeout(500);
    // 通知中心
    await page.locator('.tabbar [data-tab="mine"]').click({ timeout: 5000 }); await page.waitForTimeout(1800);
    try { await page.locator('#notifyCard button').filter({ hasText: /通知中心|到点提醒/ }).first().click({ timeout: 3000 }); await page.waitForTimeout(1500); E.notifications = { text: (await T(page, '.ntf-sheet', 2000)).replace(/\n+/g, ' / '), shot: await shot(page, '60-notifications.png') }; E.notifications.testHit = /验收/.test(E.notifications.text); try { await page.locator('.ntf-close').first().click({ timeout: 2000 }); } catch {} } catch (e) { E.notifications = { error: String(e.message).slice(0, 160) }; }
  } catch (e) { E.fatal = String((e && e.stack) || e).slice(0, 1000); }
  E.finishedAt = new Date().toISOString();
  fs.writeFileSync(OUT, JSON.stringify(E, null, 2));
  console.log('WROTE', OUT);
  console.log('hero:', E.today && E.today.heroLede, '| brief:', E.today && E.today.briefText);
  console.log('brief API:', E.brief && E.brief.status, (E.brief && E.brief.body || '').slice(0, 240));
  console.log('insight hits:', JSON.stringify(E.insight && E.insight.hits), '| items:', E.insight && E.insight.itemsFromApi, '| apiHits:', JSON.stringify(E.insight && E.insight.apiHits), '| board:', JSON.stringify(E.insight && E.insight.board));
  console.log('memory hits:', JSON.stringify(E.memory && E.memory.hits), '| factMatches:', JSON.stringify(E.memory && E.memory.factMatches), '| all:', E.memory && E.memory.allFactCount);
  console.log('tasksUi:', JSON.stringify(E.tasksUi && { len: E.tasksUi.len, conflictCue: E.tasksUi.conflictCue, counts: E.tasksUi.counts }), '| system:', JSON.stringify(E.system), '| notif testHit:', E.notifications && E.notifications.testHit);
  console.log('bad:', JSON.stringify(E.network.bad.map((x) => x.status + ' ' + x.method + ' ' + x.url).slice(0, 12)));
  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
