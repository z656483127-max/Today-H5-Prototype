// 用法：生产方式起本地服务（3530），XV_PASS=测试账号密码 ACC=账号 node 本脚本；输出 PASS/FAIL。
// 12-10 P1 前后端交叉验证
const { chromium } = require('playwright');
const B = process.env.XV_BASE || 'http://127.0.0.1:3530', O = (process.env.XV_OUT || require('os').tmpdir()) + '/';
const H = { 'x-requested-with': 'fetch', origin: B, 'content-type': 'application/json' };
const PASS = process.env.XV_PASS, ACC = process.env.ACC || 'beta1';
const res = []; const ok = (n, c, i) => res.push((c ? 'PASS ' : 'FAIL ') + n + (i ? ' · ' + i : ''));
async function session(b) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  await ctx.request.post(B + '/api/auth/login/password', { headers: H, data: { account: ACC, password: PASS, remember: true } });
  const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(String(e))); p.on('dialog', (d) => d.accept());
  p.api = async (m, path, data) => { const r = await ctx.request.fetch(B + '/api/tomorrow/' + path, { method: m, headers: H, data }); let j = null; try { j = await r.json(); } catch (e) {} return { s: r.status(), j }; };
  await p.goto(B + '/tomorrow.html'); await p.waitForTimeout(2500);
  for (let i = 0; i < 6; i++) { const ob = p.locator('#onboarding'); if (!(await ob.isVisible().catch(() => false))) break; await ob.getByText(/先逛逛/).first().click().catch(() => {}); await p.waitForTimeout(600); }
  return p;
}
(async () => {
  const b = await chromium.launch();
  const p = await session(b);
  const tag = Date.now().toString(36).slice(-4);
  // ① 我的资料 → 服务端
  await p.click('[data-tab="mine"]'); await p.waitForTimeout(800);
  await p.click('#profileOpen'); await p.waitForTimeout(300);
  await p.fill('#profileName', '小满' + tag); await p.fill('#profileIdentity', '产品经理'); await p.fill('#profileFocus', '工作和家里');
  await p.locator('#profileForm [type=submit], #profileForm button').last().click(); await p.waitForTimeout(1500);
  let pf = (await p.api('GET', 'profile')).j;
  ok('保存我的资料 → 服务端有（称呼/身份/先盯什么）', pf.userName === '小满' + tag && pf.identity === '产品经理' && pf.focus === '工作和家里', pf.userName + '/' + pf.identity + '/' + pf.focus);
  // 认识我：改一项
  const fold = p.locator('#v4DimFold summary'); if (await fold.isVisible().catch(() => false)) await fold.click();
  const row = p.locator('#dimList .dim-row').first(); await row.locator('.dim-edit').click(); await p.waitForTimeout(200);
  const opt = (await row.locator('.chip-btn').nth(1).textContent()).trim(); await row.locator('.chip-btn').nth(1).click(); await p.waitForTimeout(1500);
  pf = (await p.api('GET', 'profile')).j;
  ok('改「认识我·作息节律」→ 服务端 rhythm 一致', pf.rhythm === opt, opt);
  const vals = pf.layers.flatMap((l) => l.values);
  ok('「我的画像」显示同一份（你填的）', vals.find((v) => v.key === 'rhythm').value === opt && vals.find((v) => v.key === 'name').value === '小满' + tag);
  await p.screenshot({ path: O + 'p1-1-mine.png' });
  // 换一台手机（全新浏览器、本机无数据）：资料从服务端回来
  const p2 = await session(b);
  await p2.click('[data-tab="mine"]'); await p2.waitForTimeout(800); await p2.click('#profileOpen'); await p2.waitForTimeout(300);
  ok('换台手机打开：我的资料从服务端回来', (await p2.inputValue('#profileName')) === '小满' + tag, await p2.inputValue('#profileName'));
  const f2 = p2.locator('#v4DimFold summary'); if (await f2.isVisible().catch(() => false)) await f2.click();
  ok('换台手机：认识我也一样', (await p2.locator('#dimList .dim-row').first().textContent()).includes(opt));
  // ② 记忆回执撤销
  await p.click('[data-tab="chat"]'); await p.waitForTimeout(600);
  const fact = '我最喜欢的咖啡是冰美式' + tag;
  await p.fill('#composerInput', '记住：' + fact); await p.click('#sendBtn');
  const undo = p.locator('.mu-undo').last(); await undo.waitFor({ timeout: 40000 }).catch(() => {});
  const has = await undo.isVisible().catch(() => false);
  ok('「记忆已更新」后面有「撤销」', has);
  if (has) {
    const before = JSON.stringify((await p.api('GET', 'memory?scope=global')).j || {});
    await undo.click(); await p.waitForTimeout(2000);
    const after = JSON.stringify((await p.api('GET', 'memory?scope=global')).j || {});
    ok('点撤销 → 后端这条没了', before.includes(tag) && !after.includes(tag), 'before=' + before.includes(tag) + ' after=' + after.includes(tag));
    ok('回执改成「已撤销，没记」', (await p.locator('.mu-line.undone').last().textContent()).startsWith('已撤销，没记'));
    await p.locator('.mu-line.undone').last().scrollIntoViewIfNeeded(); await p.screenshot({ path: O + 'p1-2-undo.png' });
  }
  // ②b 平常说一句（自动记）也能撤销
  const tag2 = 'z' + Date.now().toString(36).slice(-4);
  await p.fill('#composerInput', '我女儿下个月要考钢琴八级，她的老师叫林' + tag2); await p.click('#sendBtn');
  const u2 = p.locator('.mu-line', { hasText: tag2 }).first(); await u2.waitFor({ timeout: 60000 }).catch(() => {});
  if (await u2.isVisible().catch(() => false)) {
    const b2 = p.locator('.mu-undo').last();
    ok('自动记下的也有「撤销」', await b2.isVisible());
    await b2.click(); await p.waitForTimeout(2000);
    ok('自动记下的撤销 → 后端没了', !JSON.stringify((await p.api('GET', 'memory?scope=global')).j || {}).includes(tag2));
  } else res.push('SKIP 自动记：这句话这次没自动记（看模型判断）');
  // ③ 日记删一天
  const di = (await p.api('GET', 'diaries?limit=7')).j.items.filter((d) => d.state === 'fresh');
  await p.evaluate(() => document.activeElement && document.activeElement.blur());
  await p.click('[data-tab="today"]'); await p.waitForTimeout(2500);
  if (di.length) {
    const day = di[0].day;
    const item = p.locator('.v4-diary-item[data-day="' + day + '"]').first();
    await item.locator('summary').click(); await p.waitForTimeout(300);
    ok('展开日记有「删掉这一天」', await item.locator('[data-diary-del]').isVisible());
    await p.screenshot({ path: O + 'p1-3-diary.png' });
    await item.locator('[data-diary-del]').scrollIntoViewIfNeeded(); await p.waitForTimeout(300); await item.locator('[data-diary-del]').click({ timeout: 8000 }).catch(async (e) => { console.log('diag', await p.evaluate(() => { const b = document.querySelector('[data-diary-del]'); const r = b.getBoundingClientRect(); const el = document.elementFromPoint(r.x + 5, r.y + 5); return JSON.stringify(r) + ' top=' + (el && (el.className || el.tagName)); })); }); await p.waitForTimeout(1500);
    const d2 = (await p.api('GET', 'diaries?limit=7')).j.items.find((d) => d.day === day);
    ok('删掉 → 后端这天不再是正文', !d2 || d2.state !== 'fresh', d2 && d2.state);
  } else res.push('SKIP 日记：这个账号还没有成篇的日记');
  // ④ 手动早报 = 服务端
  const br = (await p.api('GET', 'briefs')).j;
  await p.click('[data-tab="mine"]'); await p.waitForTimeout(500);
  const more = p.locator('#mineMore'); if (await more.isVisible()) await more.click(); await p.waitForTimeout(300);
  await p.click('#briefGen'); await p.waitForTimeout(2500);
  const todayTxt = await p.locator('#page-today').textContent();
  ok('生成早报 = 服务端那份', br.morning ? todayTxt.replace(/\s/g, '').includes(br.morning.replace(/\s/g, '').slice(0, 20)) : todayTxt.includes('今天还没有可汇总的事'), (br.morning || '(空)').slice(0, 30));
  ok('全程无页面报错', !p.errs.length && !p2.errs.length, p.errs.concat(p2.errs).join('|'));
  console.log(res.join('\n')); await b.close();
})();
