// Production build, synthetic actor, ephemeral port and storage. Never accepts a deployment URL.
import { chromium, devices } from '@playwright/test';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createECDH, randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';

for (const file of ['.env','.env.local','.env.production','.env.production.local']) {
  assert.ok(!existsSync(file),'Run only from a clean checkout without environment files');
}
const host = '127.0.0.1';
const probe = createServer().listen(0, host);
await once(probe, 'listening');
const port = probe.address().port;
probe.close();
await once(probe, 'close');
const base = 'http://' + host + ':' + port;
const data = await mkdtemp(join(tmpdir(), 'tm-mobile-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  /^(PATH|HOME|SYSTEMROOT|TEMP|TMP|USERPROFILE|WINDIR|COMSPEC)$/i.test(k)));
const vapid = createECDH('prime256v1');
vapid.generateKeys();
// P-256 标量可能省略前导零，VAPID 需要固定 32 字节。
const scalar = vapid.getPrivateKey();
const privateBytes = Buffer.concat([Buffer.alloc(32 - scalar.length), scalar]);
const child = spawn(process.execPath, ['server-3803.js'], {
  stdio: 'ignore', env: { ...env, NODE_ENV: 'production', BIND_HOST: host,
    PORT: String(port), STORE_DATA_DIR: data, SCHEDULER_ENABLED: '0',
    TOMORROW_AUTHN_ENABLED: '0', TOMORROW_DEMO_SESSION: '1', REAL_MODEL_ENABLED: '0',
    PUSH_VAPID_PUBLIC: vapid.getPublicKey().toString('base64url'),
    PUSH_VAPID_PRIVATE: privateBytes.toString('base64url'),
    P5_SESSION_SECRET: randomBytes(32).toString('hex') },
});
let browser;
try {
  for (let n = 0; n < 60; n++) {
    assert.equal(child.exitCode, null, 'isolated instance stopped');
    if (await fetch(base + '/api/health', {signal: AbortSignal.timeout(1500)}).then(r => r.ok, () => false)) break;
    await wait(500);
  }
  browser = await chromium.launch(process.argv.includes('--system-chromium') ?
    {executablePath:'/usr/bin/chromium'} : {});
  const page = await browser.newPage({...devices['iPhone 13'], timezoneId:'America/Los_Angeles'});
  await page.addInitScript(() => {
    localStorage.setItem('tm-owner','mobile-gate');
    localStorage.setItem('tm-onboarded.mobile-gate','1');
    localStorage.setItem('tm-perm-seen.mobile-gate','1');
    if (!PerformanceObserver.supportedEntryTypes.includes('layout-shift')) return;
    window.gateCls = 0; window.shifts=[];
    new PerformanceObserver(list => {
      for (const e of list.getEntries()) if (!e.hadRecentInput) {
        window.gateCls += e.value;
        window.shifts.push([e.value,e.sources.map(s=>[s.node?.id,s.node?.className,s.previousRect.y,s.currentRect.y])]);
      }
    }).observe({type:'layout-shift',buffered:true});
  });
  const errors = [], requests = new Map();
  page.on('pageerror', e => errors.push(e.name));
  page.on('response', r => {
    const {pathname} = new URL(r.url());
    if (pathname === '/api/tomorrow/__mobile_gate') return;
    if (r.status() >= 500 || [401,403].includes(r.status())) errors.push([pathname,r.status()]);
  });
  page.on('request', r => {
    const u = new URL(r.url());
    if (!u.pathname.startsWith('/api/')) return;
    if (r.method() !== 'GET' && !u.pathname.endsWith('/session')) return;
    u.searchParams.sort();
    requests.set(u.href, (requests.get(u.href) || 0) + 1);
  });
  await page.goto(base+'/tomorrow.html');
  await page.locator('#page-today').waitFor({state:'attached'});
  await wait(4500);
  const metrics = await page.evaluate(() => {
    // 双预算：初始静态脚本（early/main/chat/defer/tm-core/qa）与全部已加载脚本（含 defer-lazy 等）分开统计。
    // 延迟模块的 URL 来自仍在 DOM 中的占位节点，避免把 DOMContentLoaded 后立即加载的 lazy 误算成初始脚本。
    const lazyPaths = new Set([...document.querySelectorAll('script[data-tm-lazy][data-src]')]
      .map(n => new URL(n.getAttribute('data-src'), location.href).pathname));
    const scripts = performance.getEntriesByType('resource').filter(e => e.initiatorType==='script');
    const js = scripts.reduce((total,e)=>total+e.decodedBodySize,0);
    const lazyJs = scripts.filter(e => lazyPaths.has(new URL(e.name, location.href).pathname))
      .reduce((total,e)=>total+e.decodedBodySize,0);
    return {
      boxes:[...document.querySelectorAll("#page-chat > *,#tmInspPanel")].filter(e=>e.offsetHeight).map(e=>[e.id,e.className,e.offsetHeight]),shifts:window.shifts, cls: window.gateCls, overflow: document.documentElement.scrollWidth - innerWidth,
      js, initialJs: js - lazyJs, lazyJs, lazyPaths: [...lazyPaths]
    };
  });
  const duplicates = [...requests].filter(([,n])=>n>1).map(([url,n])=>[new URL(url).pathname,n]);
  console.log(JSON.stringify({metrics,errors,duplicates}));
  assert.deepEqual(errors, []);
  assert.deepEqual(duplicates, []);
  assert.equal(requests.get(base+'/api/tomorrow/session'),1);
  assert.equal(requests.get(base+'/api/tomorrow/ui-manifest'),1);
  assert.ok(metrics.initialJs > 0 && metrics.initialJs <= 800*1024, 'classic 初始静态脚本超过 800 KiB 预算');
  assert.ok(metrics.js > 0 && metrics.js <= 900*1024, 'classic 全部脚本超过 900 KiB 预算');
  assert.ok(metrics.lazyJs > 0, 'defer-lazy 应在 DOMContentLoaded 后加载并计入总 JS 而非初始脚本');
  assert.ok(metrics.cls <= 0.022);
  assert.ok(metrics.overflow <= 0);
  assert.equal(await page.locator('#tmnQuizOpen').count(),0);
  assert.ok(await page.locator('#tmInspPanel').isHidden());
  await page.locator('#chatBody [data-v4-skills]').first().waitFor({timeout:5000});
  assert.equal(await page.locator('#chatBody .chips button:text-is("我还能做什么")').count(),0);
  for (const tab of ['tasks','memory','today']) {
    await page.locator('.tab[data-tab="'+tab+'"]').click();
    await page.locator('#page-'+tab).waitFor({state:'visible'});
    if (tab === 'tasks') {
      const routine = page.locator('#v4Routines summary');
      await routine.waitFor({timeout:5000});
      const form = page.locator('#v4Routines form');
      assert.ok(await form.isHidden());
      await routine.press('Enter');
      assert.ok(await form.isVisible());
      await routine.press('Enter');
    }
    if(tab==='memory') await page.locator('#tmnQuizOpen').waitFor({state:'visible',timeout:5000});
  }
  await page.locator('#briefCard').waitFor({timeout:5000});
  await page.waitForFunction(() => document.querySelector('#briefEntry')?.hidden, null, {timeout:5000});
  const diagnostics = await page.evaluate(() => {
    const t = window.TM.telemetry;
    const before = t.daily();
    t.recordError(new Error('private-test-content'),{url:'/not-for-storage'});
    const after = t.daily();
    t.clearDaily();
    return after.requests>0 && after.errors===before.errors+1 &&
      JSON.stringify(Object.keys(after).sort())==='["day","errors","requests","slow"]' && t.daily().errors===0;
  });
  assert.ok(diagnostics);
  const parity = await page.evaluate(async () => {
    const api = window.TomorrowAPI;
    const facts = '/api/tomorrow/memory?scope=global';
    const view = '/api/tomorrow/views/memory';
    const text = '我喜欢手机界面使用蓝色';
    const before = await api.get(view);
    const receipt = await api.post('/api/tomorrow/memory', {text,scope:'global'});
    const [raw, summary, tasks, board] = await Promise.all([facts,view,
      '/api/tomorrow/tasks?limit=50','/api/tomorrow/views/tasks'].map(path => api.get(path)));
    const taskRows = board.sections.flatMap(section => section.items);
    return {
      taskParity: tasks.items.length > 0 && tasks.items.every(t =>
        (t.disp?.key || t.disp || t.disposition) === 'muted' ||
        taskRows.some(row => row.id === t.id && row.title === t.title && row.dueAt === t.dueAt)),
      memoryParity: !!receipt && !before.facts.some(f => f.text === text) &&
        raw.items.some(f => f.text === text && summary.facts.some(g =>
          g.text === f.text && (g.id || g.factId) && (g.id || g.factId) === (f.id || f.factId)))
    };
  });
  assert.deepEqual(parity,{taskParity:true,memoryParity:true});
  assert.deepEqual(errors,[]);
  const contract = '/api/tomorrow/__mobile_gate';
  let calls = 0;
  await page.route('**'+contract, route => {
    const status = [403,401,503,200][calls++];
    return route.fulfill({status, headers:{'retry-after':'3'},json:{code:'gate.fixture',nested:{v:1}}});
  });
  const results = await page.evaluate(async path => {
    const api = window.TomorrowAPI;
    const statuses = [];
    for (let n=0;n<3;n++) statuses.push((await api.getResult(path)).status);
    const [a,b] = await Promise.all([api.getResult(path),api.get(path)]);
    a.data.nested.v = 9;
    return [statuses,a.headers['retry-after'],b.nested.v,(await api.get(path)).nested.v];
  },contract);
  assert.deepEqual(results,[[403,401,503],'3',1,1]);
  assert.equal(calls,4);
  await page.setViewportSize({width:320,height:568});
  const backFrom = async id => {
    const panel = page.locator('#page-'+id);
    assert.ok(await panel.isVisible());
    assert.ok(await panel.locator('.sp-body').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    await panel.locator('[data-sub-back]').click({timeout:5000});
    assert.ok(await panel.isHidden());
  };
  await page.locator('#todaySched [data-sub=calendar]').click();
  await page.locator('#schedAdd').waitFor({timeout:5000});
  await backFrom('calendar');
  await page.locator('#todaySched [data-sub=review]').click();
  await page.locator('#page-review #reviewCard [data-review-kind=month]').waitFor({timeout:5000});
  await backFrom('review');
  assert.ok(await page.locator('#page-today').isVisible());
  await page.locator('.tab[data-tab=tasks]').click();
  await page.locator('[data-task-view=board]').click();
  await page.locator('#taskSchedEntry').click();
  await backFrom('calendar');
  assert.equal(await page.locator('[data-task-view=board]').getAttribute('aria-selected'),'true');
  await page.locator('.tab[data-tab=mine]').click();
  assert.ok(await page.locator('#page-mine #reviewCard').isHidden());
  await page.evaluate(() => window.__tmOpenSchedDay('2026-12-11T05:00:00Z'));
  await backFrom('calendar');
  const menuButton = page.locator('#page-mine .page-menu-btn');
  await menuButton.click({timeout:5000});
  assert.equal(await page.locator(".ntf-entry:visible").count(),0);
  assert.ok(await page.locator('#drawerClose').evaluate(e=>e===document.activeElement));
  await page.keyboard.press('Shift+Tab');
  assert.ok(await page.locator('#drawerNew').evaluate(e=>e===document.activeElement));
  await page.locator('#drawerSearch').fill('点子库');
  await page.locator('#drawer [data-dsub=ideas]').click({timeout:5000});
  await page.locator('#page-ideas .back-btn').waitFor({timeout:5000});
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#page-ideas').isHidden());
  assert.ok(await menuButton.evaluate(e=>e===document.activeElement));
  await page.locator('#drawerWrap').waitFor({state:'hidden',timeout:3000});
  await page.locator('#personalSettings > summary').press('Enter');
  await page.locator('#personalSettings [data-sub=profile] b').click({timeout:5000});
  await page.locator('#page-profile .back-btn').click({timeout:5000});
  assert.ok(await page.locator('#page-profile').isHidden());
  await page.locator('#personalSettings > summary').press('Enter');
  await page.locator('.tab[data-tab=memory]').click();
  await page.locator('#reviewMemory').click({timeout:5000});
  await page.locator('#memoryReview').waitFor({state:'visible',timeout:5000});
  await page.keyboard.press('Escape');
  await page.locator('.tab[data-tab=chat]').click();
  await page.locator('#composer').waitFor({state:'visible'});
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth<=innerWidth &&
    document.querySelector('#chatBody').clientHeight>0 && document.querySelector('#composer').getBoundingClientRect().bottom<=innerHeight));
  // 窄屏输入过程中，同一 GET 的并发读者共享断网结果，恢复后应可重新请求。
  const draft = '未发送的草稿'.repeat(10);
  const input = page.locator('#composerInput');
  await input.fill(draft);
  const recovery = contract + '?recovery=1';
  let attempts = 0;
  await page.route(url => url.href === base + recovery, route => {
    if (++attempts === 1) return route.abort('internetdisconnected');
    return route.fulfill({json:{restored:true}});
  });
  const outcome = await page.evaluate(async path => {
    const api = window.TomorrowAPI;
    const [first, shared] = await Promise.all([api.getResult(path), api.get(path)]);
    return [first.ok, first.status, first.data.code, shared, await api.get(path)];
  }, recovery);
  assert.deepEqual(outcome, [false, 0, 'network', null, {restored:true}]);
  assert.equal(attempts, 2);
  await page.setViewportSize({width:568,height:320});
  await page.setViewportSize({width:320,height:568});
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  assert.equal(await input.inputValue(), draft);
  assert.ok(await input.isEditable());
  assert.ok(await input.evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight &&
      box.left >= 0 && box.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
  }), '恢复后草稿框完整可见');
  // 两个独立资源分别模拟持续失败和第二次成功。重复扫描不能重置重试预算。
  const attemptsById = {broken:0, recovered:0};
  await page.route('**/fixture-lazy-*.js', route => {
    const id = route.request().url().split('-').pop().slice(0,-3);
    if (++attemptsById[id] === 1 || id === 'broken') return route.abort();
    return route.fulfill({contentType:'text/javascript',body:'void 0'});
  });
  await page.evaluate(() => {
    window.lazyEvents = [];
    for (const type of ['tm:lazy-loaded','tm:lazy-load-failed']) {
      document.addEventListener(type, e => {
        if (['broken','recovered'].includes(e.detail.id)) window.lazyEvents.push(type + '/' + e.detail.id);
      });
    }
    for (const id of ['broken','recovered']) {
      const node = document.createElement('script');
      node.dataset.tmLazy = id;
      node.dataset.src = '/fixture-lazy-' + id + '.js';
      document.head.appendChild(node);
    }
    window.__tmLoadLazy();
    window.__tmLoadLazy();
  });
  await page.waitForFunction(() => window.lazyEvents.length >= 2, null, {timeout:6000});
  await page.evaluate(() => window.__tmLoadLazy());
  await wait(1000);
  assert.deepEqual(attemptsById, {broken:2, recovered:2});
  assert.deepEqual(await page.evaluate(() => window.lazyEvents.sort()),
    ['tm:lazy-load-failed/broken','tm:lazy-loaded/recovered']);
  // 同一份草稿跨页保留，点子只追加、不发送。
  await input.blur();
  await page.locator('.tab[data-tab=mine]').click();
  assert.equal(await page.locator('#page-mine #exportMyData').count(), 1);
  assert.equal(await page.locator('#notifySettings #v4TimingRow').count(), 1);
  await page.locator('#personalSettings > summary').press('Enter');
  await page.locator('#profileOpen').click();
  await page.locator('#profileName').waitFor({state:'visible',timeout:5000});
  assert.equal(await page.locator('#personalSettings #dimList > *').count(), 6);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.locator('.tab[data-tab=chat]').click();
  const library = page.locator('#tmInspPanel [data-sub=ideas]');
  if (!await library.isVisible()) await page.locator('#tmInspToggle').click();
  await library.click({timeout:5000});
  const suggestion = page.locator('#ideaQuickList button').first();
  const ideaText = await suggestion.innerText({timeout:5000});
  await suggestion.click();
  assert.equal(await input.inputValue(), draft + '\n' + ideaText);
  assert.ok(await input.isVisible());
  // ---------- P1 回归（task-112）：v4 sheet 关闭后 Esc 仍能返回；空焦点 Esc 生效；画像页可滚到底 ----------
  // 打开一次 v4 sheet（#v4Skills）并点 × 关闭：wrap 创建后常驻 DOM，只摘 .show、没有 hidden 属性。
  const v4SheetSel = page.locator('#v4Skills');
  await page.locator('#chatBody [data-v4-skills]').first().click({timeout:5000});
  await page.waitForFunction(() => document.querySelector('#v4Skills')?.classList.contains('show'));
  assert.ok(await v4SheetSel.evaluate(e=>e.classList.contains('show') && !e.hidden));
  await v4SheetSel.locator('.v4-x').click({timeout:5000});
  await page.waitForFunction(() => !document.querySelector('#v4Skills.show'));
  assert.ok(await v4SheetSel.evaluate(e=>!e.classList.contains('show') && !e.hidden),
    '关闭后的 v4 sheet 仍常驻 DOM（无 hidden 属性），Esc 守卫不能用 :not([hidden])');
  // a) 关闭过 v4 sheet 后，从今日入口打开日历，Esc 仍能关掉（旧实现被 :not([hidden]) 永久短路）。
  await page.locator('.tab[data-tab=today]').click({timeout:5000});
  await page.locator('#todaySched [data-sub=calendar]').click({timeout:5000});
  await page.locator('#schedAdd').waitFor({state:'visible',timeout:5000});
  await page.keyboard.press('Escape');
  await page.locator('#page-calendar').waitFor({state:'hidden',timeout:3000});
  // v4 sheet 打开时 Esc 只关 sheet、不误关底层二级页；再按一次才关日历。
  await page.locator('#todaySched [data-sub=calendar]').click({timeout:5000});
  await page.locator('#schedAdd').waitFor({state:'visible',timeout:5000});
  await page.evaluate(() => window.__v4PushGuide());
  await page.waitForFunction(() => document.querySelector('#v4Push')?.classList.contains('show'));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.v4-sheet-wrap.show'));
  assert.ok(await page.locator('#page-calendar').isVisible(), 'Esc 先关打开的 v4 sheet，不应误关底层二级页');
  await page.keyboard.press('Escape');
  await page.locator('#page-calendar').waitFor({state:'hidden',timeout:3000});
  // c) P2-1：点空白/失焦后 activeElement=BODY 时，Esc 仍能关二级页与外观页。
  await page.locator('#todaySched [data-sub=calendar]').click({timeout:5000});
  await page.locator('#schedAdd').waitFor({state:'visible',timeout:5000});
  await page.evaluate(() => { const b = document.querySelector('#page-calendar .back-btn'); b.focus(); b.blur(); });
  assert.ok(await page.evaluate(() => document.activeElement === document.body), '二级页焦点已落到 BODY');
  await page.keyboard.press('Escape');
  await page.locator('#page-calendar').waitFor({state:'hidden',timeout:3000});
  await page.locator('.tab[data-tab=mine]').click({timeout:5000});
  await page.locator('#appearanceOpen').click({timeout:5000});
  await page.locator('#appearancePage').waitFor({state:'visible',timeout:5000});
  await page.evaluate(() => { const b = document.querySelector('#apBack'); b.focus(); b.blur(); });
  assert.ok(await page.evaluate(() => document.activeElement === document.body), '外观页焦点已落到 BODY');
  await page.keyboard.press('Escape');
  await page.locator('#appearancePage').waitFor({state:'hidden',timeout:3000});
  // b) P1-2：画像页 .sp-body 可滚，滚到底后最后一个编辑控件在视口内且可点（390×844 与 320×568）。
  const profileScrollCheck = async (width, height) => {
    await page.setViewportSize({width, height});
    await page.locator('.tab[data-tab=mine]').click({timeout:5000});
    if (!await page.locator('#personalSettings').evaluate(d => d.open)) {
      await page.locator('#personalSettings > summary').click({timeout:5000});
    }
    await page.locator('#personalSettings [data-sub=profile] b').click({timeout:5000});
    const profile = page.locator('#page-profile');
    await profile.waitFor({state:'visible',timeout:5000});
    const spBody = profile.locator('.sp-body');
    await spBody.waitFor({state:'visible',timeout:5000});
    await page.waitForFunction(() => document.querySelectorAll('#page-profile .dim-edit').length > 0, null, {timeout:5000});
    const dims = await spBody.evaluate(e => ({scrollHeight:e.scrollHeight, clientHeight:e.clientHeight, scrollTop:e.scrollTop}));
    assert.ok(dims.scrollHeight > dims.clientHeight, width+'x'+height+' 画像页 .sp-body 应可滚动');
    assert.equal(dims.scrollTop, 0, '打开画像页时 .sp-body 应回到顶部');
    await spBody.evaluate(e => { e.scrollTop = e.scrollHeight; });
    await page.waitForFunction(() => { const b = document.querySelector('#page-profile .sp-body'); return !!b && b.scrollTop > 0; }, null, {timeout:3000});
    const lastEdit = profile.locator('.dim-edit').last();
    const rect = await lastEdit.evaluate(el => {
      const b = el.getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width/2, b.top + b.height/2);
      return {top:b.top, bottom:b.bottom, left:b.left, right:b.right, hit:!!hit && (hit === el || el.contains(hit))};
    });
    assert.ok(rect.top >= 0 && rect.bottom <= height && rect.left >= 0 && rect.right <= width,
      width+'x'+height+' 滚到底后最后一个编辑按钮应在视口内');
    assert.ok(rect.hit, '最后一个编辑按钮中心不应被遮挡');
    await lastEdit.evaluate(el => { window.__p1ProfileClick = 0; el.addEventListener('click', () => { window.__p1ProfileClick++; }, {capture:true, once:true}); });
    await lastEdit.click({timeout:5000});
    assert.equal(await page.evaluate(() => window.__p1ProfileClick), 1, '最后一个编辑按钮可点');
    // 点「改」可能直接跳到记忆/关系页（画像已随 closeSubs 收起）；把残留二级页也收掉，复位到我的页。
    await page.evaluate(() => {
      const openSub = document.querySelector('.subpage:not([hidden])');
      if (openSub) { const back = openSub.querySelector('.back-btn'); if (back) back.click(); }
    });
    await page.waitForFunction(() => !document.querySelector('.subpage:not([hidden])'), null, {timeout:3000});
  };
  await profileScrollCheck(390, 844);
  await profileScrollCheck(320, 568);
  await page.setViewportSize({width:320, height:568});
  await page.locator('.tab[data-tab=chat]').click({timeout:5000});
  await page.locator('#composer').waitFor({state:'visible',timeout:5000});
  await page.goto(base+'/health-mock.html');
  await page.locator('#metrics > *').first().waitFor({timeout:10000});
  assert.deepEqual(errors, []);
  console.log('PASS mobile browser gate');
} finally {
  await browser?.close();
  if (child.exitCode === null && !child.signalCode) {
    const exited = once(child,'exit');
    child.kill('SIGKILL');
    await exited;
  }
  await rm(data, {recursive:true,force:true,maxRetries:3});
}
