#!/usr/bin/env node
'use strict';
/* r72-recheck2.cjs — R7.2 fixRelativeWeekdays 复验：beta05 在 3856 发「今天还有什么安排？」+「整理今天的安排」 */
const fs = require('node:fs'); const path = require('node:path'); const { chromium } = require('playwright');
const BASE = 'http://127.0.0.1:3856'; const OUT = 'D:\\r3tmp\\r72-qa\\qa-shots\\v1-recheck2'; const EV = 'D:\\r3tmp\\r72-qa\\qa-evidence\\v1-r72-recheck2.json'; const DL = 'D:\\r3tmp\\r72-qa\\qa-evidence\\recheck';
fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(DL, { recursive: true });
const E = { at: new Date().toISOString(), base: BASE };
async function shot(page, name, full) { const p = path.join(OUT, name + '.png'); await page.screenshot({ path: p, animation: 'disabled', fullPage: !!full, timeout: 20000 }).catch(() => {}); return p; }
async function sendChat(page, text) { const before = await page.evaluate(() => ({ bots: document.querySelectorAll('#chatBody .msg:not(.user)').length })); await page.locator('#composerInput').fill(text); await page.waitForTimeout(250); await page.locator('#sendBtn').click({ timeout: 5000 }).catch(() => {}); const t0 = Date.now(); let last = ''; let stable = 0; for (let i = 0; i < 75; i++) { await page.waitForTimeout(600); const st = await page.evaluate(() => { const msgs = [...document.querySelectorAll('#chatBody .msg:not(.user)')]; const m = msgs[msgs.length - 1]; const b = document.querySelector('#sendBtn'); const stopping = !!(b && (b.classList.contains('stop') || /停止/.test(b.getAttribute('aria-label') || '') || /停止/.test(b.innerText || ''))); return { n: msgs.length, t: m ? (m.innerText || '') : '', stopping }; }); if (st.n > before.bots && st.t === last && !st.stopping && last) { stable++; if (stable >= 2) break; } else { stable = 0; } last = st.t; if (i > 55 && !last) break; } await page.waitForTimeout(800); const links = await page.evaluate(() => [...document.querySelectorAll('#chatBody a')].map((a) => ({ text: (a.innerText || '').trim().slice(0, 40), href: a.href })).filter((x) => /generate|artifacts|download/i.test(x.href)).slice(-8)); return { ms: Date.now() - t0, reply: last, links }; }
(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' }); const page = await ctx.newPage();
    await page.goto(BASE + '/user-login.html', { waitUntil: 'domcontentloaded', timeout: 40000 }); await page.waitForTimeout(600);
    await page.fill('#accountInput', 'beta05'); await page.fill('#passwordInput', 'Tomorrow2026'); await page.click('#loginPwdBtn'); await page.waitForURL(/tomorrow\.html/, { timeout: 30000 }); await page.waitForTimeout(1600);
    E.onboardingVisible = await page.evaluate(() => { const o = document.querySelector('#onboarding'); return !!o && !o.hidden; });
    await page.evaluate(() => { const o = document.querySelector('#onboarding'); if (o && !o.hidden) { const s = document.querySelector('#obSkipAll'); if (s) s.click(); } }); await page.waitForTimeout(800);
    if (await page.evaluate(() => { const o = document.querySelector('#onboarding'); return !!o && !o.hidden; })) { for (const s of ['#obPermNext', '#obWhoNext', '#obAllFocus', '#obEnter']) { if (await page.locator(s).count()) { await page.locator(s).click({ timeout: 2500 }).catch(() => {}); await page.waitForTimeout(700); } } }
    await page.waitForTimeout(2200);
    E.today = await page.evaluate(() => { const tx = (document.querySelector('#page-today') || document.body).innerText || ''; return { head: tx.replace(/\s+/g, ' ').slice(0, 300), dotComma: (tx.match(/。\s*，/g) || []).length }; }); E.todayShot = await shot(page, 'A-today-390');
    await page.locator('.tabbar [data-tab="chat"]').click({ timeout: 6000 }).catch(() => {}); await page.waitForTimeout(1200);
    const p1 = await sendChat(page, '今天还有什么安排？'); E.todayPlan = { ms: p1.ms, reply: p1.reply, weekdayHits: p1.reply.match(/.{0,16}周[一二三四五六日天].{0,22}/g) || [], hasMingTianTue: /明天周[二]/.test(p1.reply), hasMingTianWed: /明天周[三]/.test(p1.reply), hasQianSanJian: /前三件/.test(p1.reply), badHits: p1.reply.match(/.{0,20}(GA26|验收|测试会).{0,20}/g) || [] }; E.todayPlanShot = await shot(page, 'B-today-plan-reply');
    const p2 = await sendChat(page, '整理今天的安排'); E.organize = { ms: p2.ms, reply: p2.reply, links: p2.links, weekdayHits: p2.reply.match(/.{0,16}周[一二三四五六日天].{0,22}/g) || [] }; E.organizeShot = await shot(page, 'C-organize-reply');
    if (p2.links && p2.links.length) { try { const r = await ctx.request.get(p2.links[p2.links.length - 1].href, { timeout: 30000 }); const b = await r.body(); const fp = path.join(DL, 'recheck2-arrange.docx'); fs.writeFileSync(fp, b); E.organizeDoc = { href: p2.links[p2.links.length - 1].href, status: r.status(), bytes: b.length, file: fp }; } catch (e) { E.organizeDocError = String(e.message).slice(0, 200); } }
    // regression spot: memory m ids + tasks 768
    await page.locator('.tabbar [data-tab="memory"]').click({ timeout: 6000 }).catch(() => {}); await page.waitForTimeout(2200);
    E.memory = await page.evaluate(() => { const tx = (document.querySelector('#page-memory') || document.body).innerText || ''; return { len: tx.length, mHits: (tx.match(/[（(]m\d+[）)]/g) || []).length }; });
    await page.setViewportSize({ width: 768, height: 900 }); await page.waitForTimeout(500);
    await page.locator('.tabbar [data-tab="tasks"]').click({ timeout: 6000 }).catch(() => {}); await page.waitForTimeout(2000);
    E.tasks768 = await page.evaluate(() => ({ innerW: innerWidth, scrollW: document.documentElement.scrollWidth, overflowX: document.documentElement.scrollWidth > innerWidth + 1 }));
    await ctx.close();
  } catch (e) { E.fatal = String(e && e.stack || e).slice(0, 600); }
  await browser.close().catch(() => {}); E.finishedAt = new Date().toISOString(); fs.writeFileSync(EV, JSON.stringify(E, null, 2)); console.log('WROTE', EV); process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
