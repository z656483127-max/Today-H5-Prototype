// 用法：生产方式起本地服务（3530），XV_PASS=测试账号密码 ACC=账号 node 本脚本；文件用例需在 XV_OUT 放 note.txt / a.pdf。输出 PASS/FAIL。
// ③ 文档下载卡 + ⑥ 后台任务停下：真对话链路
const { chromium } = require('playwright');
const B = process.env.XV_BASE || 'http://127.0.0.1:3530', O = (process.env.XV_OUT || require('os').tmpdir()) + '/';
const H = { 'x-requested-with': 'fetch', origin: B, 'content-type': 'application/json' };
const res = []; const ok = (n, c, i) => res.push((c ? 'PASS ' : 'FAIL ') + n + (i ? ' · ' + i : ''));
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', acceptDownloads: true });
  await ctx.request.post(B + '/api/auth/login/password', { headers: H, data: { account: 'beta1', password: process.env.XV_PASS, remember: true } });
  const api = async (m, path, data) => { const r = await ctx.request.fetch(B + '/api/tomorrow/' + path, { method: m, headers: H, data }); let j = null; try { j = await r.json(); } catch (e) {} return { s: r.status(), j }; };
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e))); p.on('dialog', (d) => d.accept());
  await p.goto(B + '/tomorrow.html'); await p.waitForTimeout(2500);
  for (let i = 0; i < 6; i++) { const ob = p.locator('#onboarding'); if (!(await ob.isVisible().catch(() => false))) break; await ob.getByText(/先逛逛/).first().click().catch(() => {}); await p.waitForTimeout(600); }
  // ③
  await p.fill('#composerInput', '帮我生成一份 Word 文档：标题「周末采购」，三样：牛奶、鸡蛋、青菜'); await p.click('#sendBtn');
  const card = p.locator('.v4-file', { hasText: process.env.DOCNAME || '年会节目单' }).last();
  await card.waitFor({ timeout: 90000 }).catch(() => {});
  const has = await card.isVisible().catch(() => false);
  ok('生成文档后出现下载卡', has, has ? (await card.textContent()).replace(/\s+/g, ' ') : (await p.locator('#chatBody .msg.bot').last().textContent()).slice(0, 160));
  if (has) {
    const href = await card.locator('a').getAttribute('href');
    const r = await ctx.request.get(B + href, { headers: { 'x-requested-with': 'fetch' } });
    ok('下载链接真能下（后端 200 + 非空）', r.status() === 200 && (await r.body()).length > 100, r.status() + ' ' + r.headers()['content-type']);
    ok('消息里不再露「【文件】…｜链接」原文', !(await p.locator('#chatBody .msg.bot').last().textContent()).includes('｜/api/generate'));
    await card.scrollIntoViewIfNeeded(); await p.screenshot({ path: O + '6-download.png' });
    await p.reload(); await p.waitForTimeout(3500);
    ok('刷新后下载卡还在（标记随消息落库）', await p.locator('.v4-file').count() > 0);
  }
  // ⑥
  await p.fill('#composerInput', '帮我查一下杭州下周有哪些适合带孩子看的儿童剧'); await p.click('#sendBtn');
  const stop = p.locator('#v4AgentPill [data-ag-stop]');
  await stop.waitFor({ timeout: 40000 }).catch(() => {});
  if (await stop.isVisible().catch(() => false)) {
    const id = await stop.getAttribute('data-ag-stop');
    await p.screenshot({ path: O + '7-stop.png' });
    await stop.click(); await p.waitForTimeout(2500);
    const t = (await api('GET', 'agent-tasks')).j.items.find((x) => x.taskId === id);
    ok('点「停下」→ 后端任务已停', t && /cancel|stop/.test(t.status), t && t.status);
    ok('进度条收起', !(await p.locator('#v4AgentPill:visible').count()));
  } else ok('派活后进度条出现「停下」', false);
  ok('全程无页面报错', !errs.length, errs.join('|'));
  console.log(res.join('\n')); await b.close();
})();
