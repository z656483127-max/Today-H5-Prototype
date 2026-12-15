#!/usr/bin/env node
'use strict';
/* r72-onboarding-perms.cjs — R7.2 测试区走查：新号 onboarding「先借我三样」权限矩阵（定位/通知/麦克风 允许·拒绝·失败·不支持）+ 天气/隐私。
 * 只读产品；仅对 3856 (QA 副本) 操作；新号离线只写 D:\r3tmp\r72-global\authn.sqlite。
 * 用法：node scripts/today-align/e2e/r72-onboarding-perms.cjs
 * 输出：D:\r3tmp\r72-qa\qa-evidence\v1-onboarding-perms.json + D:\r3tmp\r72-qa\qa-shots\v1\onboarding\*.png
 */
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const BASE = 'http://127.0.0.1:3856';
const AUTHN_DB = 'D:\\r3tmp\\r72-global\\authn.sqlite';
const OUTDIR = 'D:\\r3tmp\\r72-qa\\qa-shots\\v1\\onboarding';
const EV = 'D:\\r3tmp\\r72-qa\\qa-evidence\\v1-onboarding-perms.json';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
fs.mkdirSync(OUTDIR, { recursive: true }); fs.mkdirSync(path.dirname(EV), { recursive: true });
let _prev = null; try { _prev = JSON.parse(fs.readFileSync(EV, 'utf8')); } catch (e) { /* */ }
const E = _prev ? Object.assign(_prev, { at: nowIso() }) : { at: nowIso(), base: BASE, note: 'R7.2 onboarding perms matrix (只读产品; 新号只写 r72-global/authn.sqlite)', scenarios: {}, network: [] };

async function provision(tag) {
  const idx = ['D:\\todaycap\\wt-muse2\\server\\tomorrow\\authn\\index.js', path.resolve(__dirname, '..', '..', '..', 'server', 'tomorrow', 'authn', 'index.js')].find((p) => fs.existsSync(p));
  const mod = await import(pathToFileURL(idx).href);
  const username = 'r72' + tag + '-' + Date.now().toString(36) + '-' + randomBytes(2).toString('hex');
  const password = 'R72-' + randomBytes(15).toString('base64url');
  const env = Object.assign({}, process.env, { TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_DB: AUTHN_DB });
  let r = null; let err = null;
  for (let i = 0; i < 3; i++) { try { r = await mod.provisionAccount({ username, password }, { env }); break; } catch (e) { err = String(e && e.message || e).slice(0, 300); await sleep(600); } }
  if (!r || (!r.ok && r.code !== 'authn.account_exists')) throw new Error('provision failed: ' + (err || JSON.stringify(r)).slice(0, 300));
  return { username, password, ownerId: r.ownerId || null };
}

async function snap(page) {
  return await page.evaluate(() => {
    const $ = (s) => document.querySelector(s);
    const vis = (el) => { if (!el) return false; const cs = getComputedStyle(el), r = el.getBoundingClientRect(); return !el.hidden && cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
    const ob = $('#onboarding');
    const btn = (id) => { const el = $(id); if (!el) return null; return { text: (el.innerText || '').trim(), disabled: el.disabled === true, cls: el.className || '', visible: vis(el) }; };
    const ls = {};
    try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); const v = localStorage.getItem(k) || ''; ls[k] = { len: v.length, hasLat: /(34\.34|108\.9|lat\b|location)/.test(v), sample: /^tm-|^tomorrow\.|^tck|^review|^r72/.test(k) ? v.slice(0, 120) : v.slice(0, 40) }; } } catch (e) { /* */ }
    return {
      url: location.href, onboardingVisible: vis(ob), stepLabel: (($('#obStepLabel') || {}).innerText || '').trim(),
      obText: ob && vis(ob) ? (ob.innerText || '').replace(/\n+/g, ' | ').slice(0, 2200) : '',
      obBody: ob && vis(ob) ? (($('#obBody') || {}).innerText || '').replace(/\n+/g, ' | ').slice(0, 1500) : '',
      controls: ob ? [...ob.querySelectorAll('#obControls button')].map((b) => ({ id: b.id, text: (b.innerText || '').trim(), visible: vis(b) })) : [],
      geo: btn('#obPermGeo'), notify: btn('#obPermNotify'), mic: btn('#obPermMic'),
      geoHint: (($('#obPermGeoHint') || {}).innerText || '').trim(), notifyHint: (($('#obPermNotifyHint') || {}).innerText || '').trim(), micHint: (($('#obPermMicHint') || {}).innerText || '').trim(),
      feedback: (($('#obPermFeedback') || {}).innerText || '').trim(),
      skipAll: btn('#obSkipPerms'), next: btn('#obPermNext'),
      toast: [...document.querySelectorAll('.toast, #tmnToast, [role="status"]')].map((x) => (x.innerText || '').trim()).filter(Boolean).join(' | ').slice(0, 300),
      ls,
    };
  }).catch((e) => ({ error: String(e).slice(0, 200) }));
}
async function shot(page, name) { const p = path.join(OUTDIR, name + '.png'); await page.screenshot({ path: p, animation: 'disabled', timeout: 15000 }).catch(() => {}); return p; }
async function login(page, acc) {
  await page.goto(BASE + '/user-login.html', { waitUntil: 'domcontentloaded', timeout: 40000 });
  await page.waitForTimeout(700);
  await page.fill('#accountInput', acc.username); await page.fill('#passwordInput', acc.password); await page.click('#loginPwdBtn');
  await page.waitForURL(/tomorrow\.html/, { timeout: 30000 });
  await page.waitForTimeout(1500);
}
async function waitStable(page, ms) { await page.waitForTimeout(ms || 1200); }
const STATE = 'onboarding';

async function runScenario(browser, tag, { grants = [], geolocation = null, initScript = null, weatherFail = false, clickEach = ['geo', 'notify', 'mic'], after = 'next', args = [] } = {}) {
  const S = { tag, at: nowIso(), steps: [], requests: [] };
  let acc = null; let ctx = null; let page = null; let fatal = null;
  try {
    acc = await provision(tag); S.account = { username: acc.username, ownerId: acc.ownerId, password: '<redacted>' };
    ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', colorScheme: 'light', ...(geolocation ? { geolocation } : {}) });
    if (grants.length) await ctx.grantPermissions(grants, { origin: BASE });
    if (initScript) await ctx.addInitScript(initScript);
    page = await ctx.newPage();
    S._reqs = [];
    page.on('request', (r) => { try { S._reqs.push(r.url()); } catch (e) { /* */ } });
    page.on('pageerror', (e) => { S.steps.push({ t: nowIso(), pageerror: String(e).slice(0, 300) }); });
    page.on('response', async (r) => { const u = r.url(); if (/\/api\/tomorrow\/weather|\/api\/tomorrow\/push|\/api\/tomorrow\/session|\/api\/tomorrow\/settings/.test(u)) { let b = ''; try { b = (await r.text()).slice(0, 500); } catch { /* */ } S.requests.push({ url: u.replace(BASE, ''), status: r.status(), body: b }); } });
    if (weatherFail) await page.route('**/api/tomorrow/weather**', (route) => route.abort('failed'));
    await login(page, acc);
    S.steps.push({ state: 'landing', snap: await snap(page), shot: await shot(page, tag + '-01-landing') });
    // click permission buttons in order
    for (const kind of clickEach) {
      const id = kind === 'geo' ? '#obPermGeo' : kind === 'notify' ? '#obPermNotify' : '#obPermMic';
      const el = page.locator(id);
      if (!(await el.count()) || !(await el.isVisible().catch(() => false))) { S.steps.push({ kind, skipped: true }); continue; }
      const before = await snap(page);
      await el.click({ timeout: 4000 }).catch((e) => S.steps.push({ kind, clickError: String(e.message).slice(0, 160) }));
      // wait until button text is no longer in-flight
      let txt = ''; let waited = 0;
      for (let i = 0; i < 30; i++) { await page.waitForTimeout(600); waited += 600; const m = await page.evaluate((sel) => { const b = document.querySelector(sel); const f = document.querySelector('#obPermFeedback'); return { bt: b ? (b.innerText || '').trim() : '', fb: f ? (f.innerText || '').trim() : '' }; }, id); txt = JSON.stringify(m); if (!/定位中|看天气|请求中|试一下|…/.test(m.bt)) break; }
      await page.waitForTimeout(700);
      S.steps.push({ kind, waitedMs: waited, before: { text: before[kind] && before[kind].text, hint: before[kind === 'geo' ? 'geoHint' : kind === 'notify' ? 'notifyHint' : 'micHint'], feedback: before.feedback }, after: await snap(page), shot: await shot(page, tag + '-02-' + kind) });
    }
    // weatherFail retry: route removed, click geo again
    if (weatherFail) {
      await page.unroute('**/api/tomorrow/weather**');
      const el = page.locator('#obPermGeo');
      if (await el.count() && await el.isVisible().catch(() => false)) {
        await el.click({ timeout: 4000 }).catch(() => {});
        await page.waitForTimeout(4000);
        S.steps.push({ kind: 'geo-retry', after: await snap(page), shot: await shot(page, tag + '-03-geo-retry') });
      }
    }
    // proceed
    if (after === 'skipPerms') { await page.locator('#obSkipPerms').click({ timeout: 4000 }).catch(() => {}); await page.waitForTimeout(1200); }
    else {
      // go through remaining onboarding steps (identity -> focus -> enter)
      for (let i = 0; i < 6; i++) { if (!(await page.locator('#onboarding').evaluate((el) => !el.hidden).catch(() => false))) break; const pick = await page.evaluate(() => { for (const s of ['#obPermNext', '#obWhoNext', '#obAllFocus', '#obEnter', '#obSkipPerms']) { const e = document.querySelector(s); if (e) { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); if (!e.hidden && cs.display !== 'none' && r.width > 0 && r.height > 0) return s; } } return null; }); if (!pick) break; await page.locator(pick).click({ timeout: 3000 }).catch(async () => { await page.evaluate((s) => document.querySelector(s) && document.querySelector(s).click(), pick); }); await page.waitForTimeout(900); S.steps.push({ clicked: pick, snap: await snap(page) }); if (pick === '#obEnter') break; }
    }
    await page.waitForTimeout(1200);
    S.afterOnboarding = { snap: await snap(page), shot: await shot(page, tag + '-04-after-onboarding') };
    // go Today and capture
    if (await page.locator('.tabbar [data-tab="today"]').count()) { await page.locator('.tabbar [data-tab="today"]').click({ timeout: 5000 }).catch(() => {}); await page.waitForTimeout(2800); }
    const todayText = await page.locator('#page-today').innerText().catch(() => '');
    S.today = {
      text: todayText.replace(/\n+/g, ' | ').slice(0, 2500),
      weatherHits: (todayText.match(/.{0,20}(°C|天气|晴|多云|阴天|小雨|温度|体感|34\.34|108\.9).{0,30}/g) || []).slice(0, 8),
      hasWeather: /°C|天气|晴|多云|阴天|小雨|温度|体感/.test(todayText),
      shot: await shot(page, tag + '-05-today'),
      locationHits: (todayText.match(/.{0,15}(位置|定位|西安).{0,20}/g) || []).slice(0, 5),
    };
    // mine text (revoke?)
    if (await page.locator('.tabbar [data-tab="mine"]').count()) { await page.locator('.tabbar [data-tab="mine"]').click({ timeout: 5000 }).catch(() => {}); await page.waitForTimeout(1500); }
    const mineText = await page.locator('#page-mine').innerText().catch(() => '');
    S.mine = { hasLoc: /位置|定位|天气|地区/.test(mineText), hits: (mineText.match(/.{0,18}(位置|定位|天气|地区|清除|撤销|隐私).{0,26}/g) || []).slice(0, 10), shot: await shot(page, tag + '-06-mine') };
    // privacy: any request carrying coordinates / weather
    S.lsFinal = (await snap(page)).ls;
    S.allRequests = [...new Set(S._reqs)];
    S.coordRequests = S.allRequests.filter((u) => /lat=|lon=|34\.34|108\.94|location/i.test(u));
    S.storage = await page.evaluate(() => { const owner = localStorage.getItem('tm-owner'); const key = 'tomorrow.v1.' + owner; const raw = localStorage.getItem(key) || ''; let ctx = null, parsed = null; try { parsed = JSON.parse(raw); ctx = parsed.context || null; } catch (e) { /* */ } const hits = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); const v = localStorage.getItem(k) || ''; if (/34\.34|108\.94|"location"|"weather"|"permissions"/.test(v)) hits[k] = v.slice(0, 1600); } return { owner, key, rawLen: raw.length, context: ctx, keysWithPrivacy: Object.keys(hits), samples: hits }; }).catch((e) => ({ error: String(e) }));
    // reload: onboarding should not re-appear
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {}); await page.waitForTimeout(2600);
    S.afterReload = { snap: await snap(page), shot: await shot(page, tag + '-07-reload') };
  } catch (e) { fatal = String((e && e.stack) || e).slice(0, 800); S.fatal = fatal; if (page) S.fatalShot = await shot(page, tag + '-99-fatal'); }
  finally { if (ctx) await ctx.close().catch(() => {}); }
  E.scenarios[tag] = S;
  console.log('\n=== scenario', tag, '===', fatal ? ('FATAL ' + fatal.slice(0, 150)) : '');
  for (const st of S.steps) { if (st.kind) console.log('  perm', st.kind, '->', st.after && ({ geo: st.after.geo, geoHint: st.after.geoHint, notify: st.after.notify && st.after.notify.text, notifyHint: st.after.notifyHint, mic: st.after.mic && st.after.mic.text, micHint: st.after.micHint, feedback: st.after.feedback })); else if (st.clicked) console.log('  clicked', st.clicked); else if (st.state) console.log('  state', st.state, 'onboarding=', st.snap && st.snap.onboardingVisible, 'step=', st.snap && st.snap.stepLabel); }
  if (S.weatherFail) { /* */ }
  console.log('  req:', JSON.stringify(S.requests.map((r) => r.url.split('?')[0] + ' ' + r.status)).slice(0, 300));
  console.log('  today weatherHits:', JSON.stringify(S.today && S.today.weatherHits), '| hasWeather', S.today && S.today.hasWeather);
  console.log('  mine hasLoc:', S.mine && S.mine.hasLoc, JSON.stringify((S.mine && S.mine.hits) || []).slice(0, 250));
  if (S.storage) console.log('  storage context:', JSON.stringify(S.storage.context || S.storage).slice(0, 420), '| coordReqs:', JSON.stringify(S.coordRequests || []).slice(0, 300));
  console.log('  afterReload onboarding visible:', S.afterReload && S.afterReload.snap && S.afterReload.snap.onboardingVisible);
  return S;
}

(async () => {
  const only = (process.argv[2] || 'all').toLowerCase();
  const want = (k) => only === 'all' || only.split(',').includes(k);
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  try {
    if (want('a')) await runScenario(browser, 'a-allow-all', { grants: ['geolocation', 'notifications', 'microphone'], geolocation: { latitude: 34.3416, longitude: 108.9398 }, clickEach: ['geo', 'notify', 'mic'] });
    if (want('c')) await runScenario(browser, 'c-weather-fail', { grants: ['geolocation'], geolocation: { latitude: 34.3416, longitude: 108.9398 }, weatherFail: true, clickEach: ['geo'] });
    if (want('d')) await runScenario(browser, 'd-unsupported', { initScript: () => { try { Object.defineProperty(navigator, 'geolocation', { get: () => undefined, configurable: true }); } catch (e) {} try { Object.defineProperty(navigator, 'mediaDevices', { get: () => undefined, configurable: true }); } catch (e) {} try { delete window.Notification; delete window.PushManager; } catch (e) {} try { Object.defineProperty(navigator, 'serviceWorker', { get: () => undefined, configurable: true }); } catch (e) {} }, clickEach: ['geo', 'notify', 'mic'] });
    if (want('p')) await runScenario(browser, 'p-privacy', { grants: ['geolocation'], geolocation: { latitude: 34.3416, longitude: 108.9398 }, clickEach: ['geo'] });
    if (want('e')) await runScenario(browser, 'e-deny-all', { clickEach: ['geo', 'notify'] });
  } catch (e) { E.fatalMain = String(e && e.stack || e).slice(0, 800); console.log('MAIN ERR', E.fatalMain); }
  await browser.close().catch(() => {});
  if (want('b2')) {
    const b2 = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    try { await runScenario(b2, 'b2-deny-mic', { clickEach: ['mic'] }); } catch (e) { E.fatalB2 = String(e && e.stack || e).slice(0, 800); console.log('B2 ERR', E.fatalB2); }
    await b2.close().catch(() => {});
  }
  E.finishedAt = nowIso();
  fs.writeFileSync(EV, JSON.stringify(E, null, 2));
  console.log('\nWROTE', EV);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
