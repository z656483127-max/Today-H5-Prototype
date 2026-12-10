// 用法：生产方式起本地服务（3530），XV_PASS=测试账号密码 ACC=账号 node 本脚本；文件用例需在 XV_OUT 放 note.txt / a.pdf。输出 PASS/FAIL。
// 12-10 P0 接线前后端交叉验证：UI 动作后直接读后端对账
const { chromium } = require('playwright');
const B = process.env.XV_BASE || 'http://127.0.0.1:3530', O = (process.env.XV_OUT || require('os').tmpdir()) + '/';
const H = { 'x-requested-with': 'fetch', origin: B, 'content-type': 'application/json' };
const res = []; const ok = (n, c, i) => res.push((c ? 'PASS ' : 'FAIL ') + n + (i ? ' · ' + i : ''));
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', acceptDownloads: true });
  await ctx.request.post(B + '/api/auth/login/password', { headers: H, data: { account: process.env.ACC || 'beta1', password: process.env.XV_PASS, remember: true } });
  const api = async (m, path, data) => { const r = await ctx.request.fetch(B + '/api/tomorrow/' + path, { method: m, headers: H, data }); let j = null; try { j = await r.json(); } catch (e) {} return { s: r.status(), j }; };
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  p.on('dialog', (d) => d.accept());
  await p.goto(B + '/tomorrow.html'); await p.waitForTimeout(2500);
  for (let i = 0; i < 6; i++) { const ob = p.locator('#onboarding'); if (!(await ob.isVisible().catch(() => false))) break; await ob.getByText(/先逛逛/).first().click().catch(() => {}); await p.waitForTimeout(600); }

  // ① 记忆页传文件 → 后端有记录 → 读完 → 展开看记下的 → 删除后端没了
  const before = (await api('GET', 'memory/files')).j.items.length;
  await p.click('[data-tab="memory"]'); await p.waitForTimeout(1500);
  ok('记忆页出现「从文件里记」', await p.locator('#v4MemFiles').isVisible());
  const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('[data-mf-add]')]);
  await fc.setFiles(O + 'note.txt'); await p.waitForTimeout(2000);
  let files = (await api('GET', 'memory/files')).j.items;
  ok('UI 上传 → 后端多一份文件', files.length === before + 1, before + '→' + files.length);
  const fid = files[0].fileId;
  let st = files[0].status, t0 = Date.now();
  while (st === 'reading' && Date.now() - t0 < 120000) { await p.waitForTimeout(4000); st = (await api('GET', 'memory/files')).j.items.find((x) => x.fileId === fid).status; }
  await p.waitForTimeout(5000);
  const f = (await api('GET', 'memory/files')).j.items.find((x) => x.fileId === fid);
  const rowTxt = await p.locator('[data-mf="' + fid + '"]').textContent();
  ok('读完后 UI 状态与后端一致', f.status === 'done' ? rowTxt.includes('记下 ' + f.remembered + ' 条') : rowTxt.length > 0, f.status + ' remembered=' + f.remembered + ' pending=' + f.pendingAdded + ' | ' + rowTxt.replace(/\s+/g, ' ').slice(0, 60));
  await p.click('[data-mf-open="' + fid + '"]'); await p.waitForTimeout(1500);
  const det = (await api('GET', 'memory/files/' + fid)).j;
  ok('展开「从这份文件记下的」条数 = 后端 facts', (await p.locator('[data-mf="' + fid + '"] .v4-mf-facts li').count()) === (det.facts || []).length, (det.facts || []).length + '');
  await p.screenshot({ path: O + '1-memfile.png' });
  await p.click('[data-mf-del="' + fid + '"]'); await p.waitForTimeout(2000);
  ok('UI 删除 → 后端没了', !(await api('GET', 'memory/files')).j.items.some((x) => x.fileId === fid));

  // ① 对话附件：PDF 如实说明；文本文件给两个去处
  await p.click('[data-tab="chat"]'); await p.waitForTimeout(800);
  await p.click('#plusBtn'); const [fc2] = await Promise.all([p.waitForEvent('filechooser'), p.click('[data-plus="附件"]')]);
  await fc2.setFiles(O + 'a.pdf'); await p.waitForTimeout(500);
  const toast1 = await p.locator('#toastText').textContent();
  ok('附件选 PDF：如实说明只能读纯文本，不往输入框塞文件名', /只能读纯文本/.test(toast1) && !(await p.inputValue('#composerInput')).includes('a.pdf'), toast1);
  await p.click('#plusBtn'); const [fc3] = await Promise.all([p.waitForEvent('filechooser'), p.click('[data-plus="附件"]')]);
  await fc3.setFiles(O + 'note.txt'); await p.waitForTimeout(600);
  ok('附件选文本：弹出「读进记忆 / 发给我看」', await p.locator('#v4AttachSheet.show [data-att]').count() === 2);
  await p.screenshot({ path: O + '2-attach.png' });
  await p.click('#v4AttachSheet [data-att="ask"]'); await p.waitForTimeout(500);
  ok('「发给我看」把正文带进输入框', (await p.inputValue('#composerInput')).includes('王丽在杭州一中教数学'));
  await p.fill('#composerInput', ''); await p.evaluate(() => document.activeElement && document.activeElement.blur()); await p.waitForTimeout(400);

  // ② 时机反馈：主动卡上点「不合适 → 太晚了」→ 后端学到 n+1；「我的 → 提醒时机」显示一致
  const n0 = (await api('GET', 'timing/feedback')).j.n;
  await p.click('[data-tab="today"]'); await p.waitForTimeout(1500);
  await p.evaluate(() => { if (document.getElementById('proactiveCard')) return; const el = document.createElement('div'); el.id = 'proactiveCard'; el.className = 'proactive-card'; el.dataset.pid = 'xv-pc-' + Date.now(); el.innerHTML = '<p class="pc-text">测试主动卡</p>'; document.getElementById('page-today').appendChild(el); });
  await p.waitForTimeout(500);
  ok('主动卡下出现「这个时候提醒你，合适吗？」', await p.locator('#proactiveCard .v4-tf').isVisible());
  await p.click('#proactiveCard [data-tf="poor"]'); await p.click('#proactiveCard [data-tfr="too_late"]'); await p.waitForTimeout(1200);
  const tl = (await api('GET', 'timing/feedback')).j;
  ok('UI 反馈 → 后端 n+1', tl.n === n0 + 1, n0 + '→' + tl.n);
  await p.screenshot({ path: O + '3-timing.png' });
  await p.click('[data-tab="mine"]'); await p.waitForTimeout(800); await p.click('#v4TimingRow'); await p.waitForTimeout(1200);
  ok('「我的 → 提醒时机」显示的次数 = 后端', (await p.locator('#v4TimingSheet').textContent()).includes('一共收到 ' + tl.n + ' 次反馈'));
  await p.screenshot({ path: O + '4-timing-sheet.png' });
  await p.locator('#v4TimingSheet .v4-x').click();

  // ⑤ 毕业：打开照见页 → 显示后端 phaseLabel
  const g = (await api('GET', 'graduation')).j;
  await p.evaluate(() => { const b = document.querySelector('[data-dsub="insight"],[data-nav="insight"]'); if (b) b.click(); });
  await p.waitForTimeout(2000);
  ok('照见页显示毕业相位 = 后端', (await p.locator('#v4Grad').textContent().catch(() => '')).includes(g.phaseLabel || ''), g.phase + '/' + g.phaseLabel);
  // ④ 照见结局：有服务端条目时点「认」→ 后端 outcome=对
  const ib = (await api('GET', 'insight-board')).j;
  const first = (ib.muse || []).find((x) => x.id && x.state === 'new');
  if (first) {
    await p.waitForTimeout(500);
    const card = p.locator('#insightList .card', { hasText: first.title.slice(0, 8) }).first();
    await card.locator('[data-ins="accept"]').click(); await card.locator('[data-ins="confirm"]').click(); await p.waitForTimeout(1500);
    const after = (await api('GET', 'insight-board')).j.muse.find((x) => x.id === first.id);
    ok('照见「认」→ 后端 state=accepted（不是只改本机）', after && after.state === 'accepted', first.id);
  } else res.push('SKIP 照见结局：这个账号还没有照见记录');
  await p.screenshot({ path: O + '5-insight.png' });

  ok('全程无页面报错', !errs.length, errs.join('|'));
  console.log(res.join('\n'));
  await b.close();
})();
