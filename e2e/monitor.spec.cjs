const { test, expect } = require('@playwright/test');
const { buildSync } = require('esbuild');
const path = require('node:path');

test('本地监控按需读回路，异常不记录原文', async ({ page }) => {
  const { account, password } = require('./local.json');
  let reads = 0;
  await page.route('**/api/tomorrow/dynamics', route => {
    reads++;
    return route.fulfill({ json: {
      loops: [{ id: 'test', name: '信任回路', active: 2, enabled: true }],
      summary: { trustSignals: 2, learningSignals: 4, brakeSignals: 1 },
      events: { sensitiveGlobalCount: 9123 },
    } });
  });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await page.getByRole('navigation').getByText('我的').click();
  const summary = page.getByText('运行监控', { exact: true });
  await expect(summary).toBeVisible();
  expect(reads).toBe(0);
  await summary.click();
  await expect(page.getByText(/学习信号 4/)).toBeVisible();
  expect(reads).toBe(1);
  await page.evaluate(() => window.dispatchEvent(new ErrorEvent('error', { message: '私密测试内容' })));
  await expect(page.getByText(/异常次数 · [1-9]/)).toBeVisible();
  await expect(page.getByText(/私密测试内容|sensitiveGlobalCount/)).toHaveCount(0);
});

test('指标默认关闭、同源白名单、合批、阈值去重、停止清队与上传失败隔离', async ({ page }) => {
  const code = buildSync({
    entryPoints: [path.resolve(__dirname, '../app/tomorrow/workspace/metrics.ts')],
    bundle: true, write: false, globalName: 'Metrics', define: { 'process.env.NEXT_PUBLIC_METRIC_ENDPOINT': 'undefined' },
  });
  await page.goto('/user-login.html');
  await page.addScriptTag({ content: code.outputFiles[0].text });
  const sent = await page.evaluate(() => {
    const requests = [];
    window.fetch = (path, init) => {
      requests.push({ path, data: JSON.parse(init.body).metrics, referrer: init.referrerPolicy });
      return Promise.reject(Error('offline'));
    };
    for (const path of [undefined, '//example.org', 'https://example.org', '/bad?token=foo', '/metrics']) {
      const r = Metrics.createReporter(path);
      const stop = r.start();
      r.record('lcp', 3000);
      r.record('lcp', 3100);
      r.record('input', 120);
      r.record('failure', 1);
      r.record('load', NaN);
      dispatchEvent(new Event('pagehide'));
      r.record('load', 80);
      r.toggle(false);
      sessionStorage.removeItem("tm.metrics.disabled");
      stop();
    }
    return requests;
  });
  expect(sent).toHaveLength(1);
  expect(sent[0].path).toBe('/metrics');
  expect(sent[0].referrer).toBe('no-referrer');
  expect(sent[0].data.map(x => x.type)).toEqual(['lcp','slow_lcp','lcp','input','slow_input','failure']);
  for (const sample of sent[0].data) {
    expect(Object.keys(sample).sort()).toEqual(['route','ts','type','value']);
    expect(sample.route).toBe('/tomorrow/workspace');
  }
});
