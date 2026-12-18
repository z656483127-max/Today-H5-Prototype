// Offline classic login regression. Intercept every request, including navigation.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const html = readFileSync(new URL('../../public/user-login.html', import.meta.url), 'utf8');
const browser = await chromium.launch({ executablePath: process.argv[2] || undefined });
try {
  for (const [width,height] of [[320,568],[390,844]]) {
    const page = await browser.newPage({ viewport:{width,height}, isMobile:true, hasTouch:true, reducedMotion:'reduce' });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.name));
    let count = 0, response;
    await page.route('**/*', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/user-login.html') return route.fulfill({contentType:'text/html',body:html});
      if (path !== '/api/auth/login/password') return route.abort();
      count++;
      return response(route);
    });
    await page.goto('https://login.invalid/user-login.html');
    await page.fill('#accountInput','beta-test');
    await page.fill('#passwordInput',randomUUID());
    const submit = page.locator('#loginPwdBtn');
    async function attempt(handler) {
      response = handler;
      const before = count;
      await submit.tap();
      await page.waitForFunction(() => !document.querySelector('#loginPwdBtn').disabled);
      assert.equal(count, before + 1);
    }
    const reply = (status,code) => route => route.fulfill({status,json:{code}});
    await attempt(route => route.fulfill({status:502,body:'unavailable'}));
    assert.equal(await page.isVisible('#passwordError'),false,'gateway failure attributed to password');
    for (let i=0;i<5;i++) await attempt(reply(503,'AUTH_UNAVAILABLE'));
    assert.ok(await page.isVisible('#formError'));
    await attempt(route => route.abort());
    assert.match(await page.innerText('#formError'),/网络/);
    await attempt(reply(401,'PASSWORD_WRONG'));
    assert.ok(await page.isVisible('#passwordError'));
    await attempt(reply(401,'MFA_REQUIRED'));
    assert.equal(await page.evaluate(() => document.activeElement.id),'factorCode');
    assert.ok(await page.isVisible('#factorError'));
    await page.fill('#factorCode','123456');
    await page.fill('#accountInput','another-test');
    assert.equal(await page.inputValue('#factorCode'),'');
    assert.ok(await page.isHidden('#factorField'));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth<=innerWidth));
    assert.deepEqual(errors,[]);
    if (width===320) {
      // Let the real timeout expire while the response is held.
      const stalled = Promise.withResolvers();
      response = () => stalled.promise;
      const before = count;
      await submit.tap();
      try {
        await page.waitForFunction(()=>document.querySelector('#formError').textContent.includes('超时'),null,{timeout:22000});
        assert.ok(await submit.isEnabled());
        assert.equal(count,before+1);
      } finally { stalled.resolve(); }
    }
    response = reply(429,'TOO_MANY_ATTEMPTS');
    await submit.tap();
    await page.waitForFunction(()=>document.querySelector('#formError').textContent.includes('尝试次数'));
    assert.ok(await submit.isDisabled());
    await page.close();
    console.log('PASS login recovery', width);
  }
} finally { await browser.close(); }
