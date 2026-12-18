// Exercise the shipped bundles without a live backend. Hold the lazy chunk until review opens.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve,sep } from 'node:path';

const root = resolve('public');
const browser = await chromium.launch({ executablePath:process.argv[2] || undefined });
try {
  for (const width of [320,390]) {
    const page = await browser.newPage({ viewport:{width,height:width===320?568:844}, isMobile:true, hasTouch:true, reducedMotion:'reduce' });
    const errors = [];
    page.on('pageerror',e=>errors.push(e.name));
    page.setDefaultTimeout(5000);
    const chunk = Promise.withResolvers();
    let reads = 0;
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://classic.invalid') return route.abort();
      const path = url.pathname;
      if (path.startsWith('/api/')) {
        let json = {};
        if (path.endsWith('/timing/feedback')) json={n:2,avoid:['早上'],buckets:[{name:'早上',poor:2,well:0}]};
        if (path.endsWith('/stats/weekly')) {
          reads++;
          if (width===320 && reads===1) return route.fulfill({status:503,json:{code:'demo.storage_error'}});
          json={object:'tomorrow-review-stats',kind:'week',scorecard:{},report:{text:'本周回顾'}};
        }
        return route.fulfill({json});
      }
      if (path.includes('classic-defer-lazy-')) await chunk.promise;
      const file = resolve(root,'.'+path);
      return file.startsWith(root+sep) && existsSync(file) ? route.fulfill({path:file}) : route.abort();
    });
    await page.goto('https://classic.invalid/tomorrow.html',{waitUntil:'domcontentloaded'});
    await page.locator('#obSkipPerms').tap();
    await page.locator('.tab[data-tab=today]').tap();
    await page.locator('[data-sub=review]').tap();
    const notice = page.locator('#reviewNotice');
    assert.match(await notice.innerText(),/正在加载/);
    chunk.resolve();
    await page.waitForFunction(()=>typeof window.__reviewCardReload==='function');
    if (width===320) {
      await page.locator('#reviewRetry').waitFor({state:'visible'});
      assert.equal(reads,1);
      await page.locator('#reviewRetry').tap();
    }
    await page.locator('#page-review #reviewCard').waitFor({state:'visible'});
    assert.equal(reads,width===320?2:1);
    assert.ok(await notice.isHidden());
    await page.locator('#page-review .back-btn').tap();
    await page.locator('#page-today .page-menu-btn').tap();
    await page.locator('[data-dnav=mine]').press('Enter');
    assert.ok(await page.evaluate(()=>document.activeElement.matches('#page-mine .page-menu-btn')));
    await page.locator('[data-sub=usage]').tap();
    await page.locator('#page-usage summary').tap();
    await page.waitForFunction(()=>document.querySelector('#usageTiming').textContent.includes('条反馈'));
    const timing = await page.innerText('#usageTiming');
    assert.match(timing,/要避开的时段：早上/);
    assert.doesNotMatch(timing,/undefined/);
    if (process.argv[3]) await page.screenshot({path:resolve(process.argv[3],'timing-'+width+'.png')});
    assert.deepEqual(errors,[]);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    console.log('PASS review, menu focus, timing',width);
    await page.close();
  }
} finally { await browser.close(); }
