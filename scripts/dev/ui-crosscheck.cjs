// 用法：先按生产方式起本地服务（端口 3530，账号 chenmo / newbie），再 node scripts/dev/ui-crosscheck.cjs；输出 PASS/FAIL 清单。 需 XV_PASS=本地测试账号密码。
// 前后端交叉验证：每一步 UI 动作后直接读后端 API 对账
const { chromium } = require('playwright');
const B = process.env.XV_BASE || 'http://127.0.0.1:3530', O = (process.env.XV_OUT || require('os').tmpdir()) + '/';
const H = { 'x-requested-with': 'fetch', origin: B, 'content-type': 'application/json' };
const res = []; const ok = (name, cond, info) => { res.push((cond ? 'PASS ' : 'FAIL ') + name + (info ? ' · ' + info : '')); };
async function open(b, acc) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  await ctx.request.post(B + '/api/auth/login/password', { headers: H, data: { account: acc, password: process.env.XV_PASS, remember: true } });
  const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(String(e)));
  p.api = async (m, path, data) => { const r = await ctx.request.fetch(B + '/api/tomorrow/' + path, { method: m, headers: H, data }); let j = null; try { j = await r.json(); } catch (e) {} return { s: r.status(), j }; };
  return p;
}
(async () => {
  const b = await chromium.launch();
  // —— 新账号：引导两步、今天页空状态、技能与后端一致 ——
  const n = await open(b, 'fresh' + Date.now().toString(36).slice(-4) === 'x' ? 'x' : 'newbie');
  await n.goto(B + '/tomorrow.html'); await n.evaluate(() => { localStorage.clear(); }); await n.reload(); await n.waitForTimeout(2500);
  const label = await n.locator('#obStepLabel').textContent().catch(() => '');
  ok('引导直接从「认识一下」开始（演示步跳过）', /认识一下/.test(label), label);
  await n.screenshot({ path: O + 'x1-ob.png' });
  for (let i = 0; i < 6; i++) { const ob = n.locator('#onboarding'); if (!(await ob.isVisible().catch(() => false))) break; await ob.getByText(/先逛逛|先跳过/).first().click().catch(() => {}); await n.waitForTimeout(900); }
  await n.click('[data-tab="today"]'); await n.waitForTimeout(5000);
  const nSlots = await n.locator('#todayBatchesList .tb-slot').count();
  ok('今天页空状态：批次为空时出现 3 个起步项', nSlots > 0 || await n.locator('#v4Quick:visible .v4-q').count() === 3, 'slots=' + nSlots);
  await n.screenshot({ path: O + 'x2-empty.png', fullPage: true });
  const sk = await n.api('GET', 'skills');
  await n.locator('#v4Quick [data-v4-skills]').click().catch(() => {}); await n.waitForTimeout(1500);
  ok('技能抽屉条数 = 后端 enabled 技能数', await n.locator('.v4-sk').count() === sk.j.items.filter((x) => x.enabled !== false).length, (await n.locator('.v4-sk').count()) + '/' + sk.j.items.length);
  await n.locator('#v4Skills .v4-x').click(); await n.waitForTimeout(400);
  ok('新账号无页面报错', !n.errs.length, n.errs.join('|'));

  // —— 老账号 ——
  const p = await open(b, 'chenmo');
  await p.goto(B + '/tomorrow.html'); await p.waitForTimeout(2500);
  for (let i = 0; i < 6; i++) { const ob = p.locator('#onboarding'); if (!(await ob.isVisible().catch(() => false))) break; await ob.getByText(/先逛逛|先跳过/).first().click().catch(() => {}); await p.waitForTimeout(900); }
  await p.click('[data-tab="today"]'); await p.waitForTimeout(6000);
  const slots = await p.locator('#todayBatchesList .tb-slot').count(), tcks = await p.locator('#tckToday .tck-card').count();
  ok('有 AI 卡时批次折叠成一行且写明件数', tcks === 0 || slots === 0 || (await p.locator('#v4TbBar:visible').textContent()).includes(String(slots)), 'tck=' + tcks + ' slots=' + slots);
  ok('折叠后批次列表不可见', tcks === 0 || slots === 0 || !(await p.locator('#todayBatchesList').isVisible()));
  if (slots && tcks) { await p.click('#v4TbBar'); await p.waitForTimeout(300); ok('点开后批次可见', await p.locator('#todayBatchesList').isVisible()); }
  const vis = await p.locator('#tckToday .tck-card-actions').first().locator('.tck-mini-btn:visible').allTextContents().catch(() => []);
  ok('AI 卡只露主要按钮 + …', vis.length && vis.length <= 3 && vis.includes('…'), vis.join('/'));
  if (vis.includes('…')) { await p.locator('#tckToday .v4-dots').first().click(); const v2 = await p.locator('#tckToday .tck-card-actions').first().locator('.tck-mini-btn:visible').allTextContents(); ok('点「…」后四个都在', v2.length === 4, v2.join('/')); }
  const rl = await p.locator('#relationLine').evaluate((e) => ({ inHero: !!e.closest('.hero'), t: e.textContent, h: e.hidden }));
  ok('关系句在问候下、口语化', rl.h || (rl.inHero && /可能和.*有关/.test(rl.t)), JSON.stringify(rl));
  // 日记对账
  const di = await p.api('GET', 'diaries?limit=7'); const fresh = (di.j.items || []).filter((d) => d.state === 'fresh' && d.text).length;
  ok('每天的记录条数 = 后端 fresh 日记数(≤3)', await p.locator('.v4-diary-item').count() === Math.min(3, fresh), fresh + '');
  await p.screenshot({ path: O + 'x3-today.png', fullPage: true });

  // 定时任务：建 → 后端有；暂停 → 后端 enabled=false；删 → 后端无
  await p.click('[data-tab="tasks"]'); await p.waitForTimeout(2500);
  const title = '交叉验证' + Date.now().toString().slice(-5);
  if (!(await p.locator('#v4Routines details[open]').count())) await p.locator('#v4Routines summary').click();
  await p.fill('#v4Routines input[name=title]', title); await p.selectOption('#v4Routines select', 'w3'); await p.fill('#v4Routines input[name=at]', '07:45');
  await p.click('#v4Routines .btn-primary'); await p.waitForTimeout(1800);
  let rt = (await p.api('GET', 'routines')).j.items.find((x) => x.title === title)
  ok('UI 新建定时任务 → 后端存在且时间表正确', rt && rt.schedule.type === 'weekly' && rt.schedule.days.join() === '3' && rt.schedule.at === '07:45', rt && rt.scheduleText);
  ok('UI 行显示后端 scheduleText（每周三）', rt && (await p.locator('#v4Routines').textContent()).includes(rt.scheduleText));
  if (!(await p.locator('#v4Routines details[open]').count())) await p.locator('#v4Routines summary').click();
  await p.fill('#v4Routines input[name=title]', title); await p.selectOption('#v4Routines select', 'w3'); await p.fill('#v4Routines input[name=at]', '07:45');
  await p.click('#v4Routines .btn-primary'); await p.waitForTimeout(1200);
  ok('同名同时间重复添加被拦下（后端仍只有 1 条）', (await p.api('GET', 'routines')).j.items.filter((x) => x.title === title).length === 1);
  await p.locator('[data-rt-toggle="' + rt.id + '"]').click(); await p.waitForTimeout(1500);
  rt = (await p.api('GET', 'routines')).j.items.find((x) => x.title === title);
  ok('UI 暂停 → 后端 enabled=false', rt && rt.enabled === false);
  p.once('dialog', (d) => d.accept());
  await p.locator('[data-rt-del="' + rt.id + '"]').click(); await p.waitForTimeout(1500);
  ok('UI 删除 → 后端已无', !(await p.api('GET', 'routines')).j.items.some((x) => x.title === title));

  // 只提醒一次：带日期 → 后端 once + date；行内显示「下次 …」
  const t2 = '一次性' + Date.now().toString().slice(-5);
  if (!(await p.locator('#v4Routines details[open]').count())) await p.locator('#v4Routines summary').click();
  await p.fill('#v4Routines input[name=title]', t2); await p.selectOption('#v4Routines select', 'once');
  ok('选「只提醒一次」后出现日期', await p.locator('#v4Routines input[name=date]').isVisible());
  await p.fill('#v4Routines input[name=date]', '2027-01-08'); await p.fill('#v4Routines input[name=at]', '20:00');
  await p.click('#v4Routines .btn-primary'); await p.waitForTimeout(1800);
  const r2 = (await p.api('GET', 'routines')).j.items.find((x) => x.title === t2);
  ok('UI 一次性提醒 → 后端 once/2027-01-08/20:00', r2 && r2.schedule.type === 'once' && r2.schedule.date === '2027-01-08' && r2.schedule.at === '20:00', r2 && r2.scheduleText);
  ok('行内显示下次时间（按业务时区）', /下次 1月8日 周五 20:00/.test(await p.locator('#v4Routines').textContent()));
  if (r2) await p.api('DELETE', 'routines/' + r2.id);

  // 草案确认 → 后端任务存在；没订阅推送 → 弹一次提醒引导
  await p.evaluate(() => localStorage.removeItem('tm-push-guide'));
  const before = (await p.api('GET', 'tasks')).j; const cnt = (j) => (j.items || j.tasks || []).length;
  await p.click('[data-tab="chat"]'); await p.waitForTimeout(800);
  await p.fill('#composerInput', '提醒我后天上午十点交季度报告'); await p.click('#sendBtn');
  const yes = p.locator('.plan-yes').last(); await yes.waitFor({ timeout: 40000 }).catch(() => {});
  if (await yes.isVisible().catch(() => false)) {
    await yes.click(); await p.waitForTimeout(3500);
    const after = (await p.api('GET', 'tasks')).j;
    ok('草案确认 → 后端任务 +1', cnt(after) === cnt(before) + 1 || JSON.stringify(after).includes('季度报告'), cnt(before) + '→' + cnt(after));
    ok('没开推送时弹出提醒引导（一次）', await p.locator('#v4Push.show').count() === 1);
    await p.screenshot({ path: O + 'x4-push.png' });
    await p.locator('#v4Push .v4-x').click().catch(() => {});
  } else ok('出现草案确认卡', false, '40s 内没出现');

  // 记忆：系统小字去掉、「哪里不对」保留；与后端条数一致
  await p.click('[data-tab="memory"]'); await p.waitForTimeout(2500);
  ok('记忆总结不显示系统小字', !(await p.locator('#summaryBox .src:visible').count()));
  // 我的：认识我全空时折叠
  await p.click('[data-tab="mine"]'); await p.waitForTimeout(1500);
  const dimText = await p.locator('#dimList').textContent().catch(() => ''); const allUnset = (dimText.match(/未设置/g) || []).length >= await p.locator('#dimList > *').count();
  ok('「认识我」全未设置时折叠为「让我更懂你」', !allUnset || await p.locator('#v4DimFold summary:visible').count() === 1);
  await p.screenshot({ path: O + 'x5-mine.png' });
  ok('老账号无页面报错', !p.errs.length, p.errs.join('|'));
  console.log(res.join('\n'));
  await b.close();
})();
