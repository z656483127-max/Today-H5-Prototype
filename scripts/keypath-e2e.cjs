// 前端关键路径真机回归（第 9 项，cc 2026-12-06；DSH 2026-12-07 扩到 10 条）。
// 手动跑，不进 CI——需要真模型。
// 和 everyday-e2e（逐句看分流）互补：这里只走"用户每天一定会走"的十条路，每条看真实页面结果，不看日志。
//   1) 起服务（真模型）：TOMORROW_DEMO_SESSION=1 REAL_MODEL_ENABLED=1 TCK_CARD=1 QA_CARD_V2=1 \
//      TOMORROW_EXTRACT_MODEL=1 npx next dev -p 3530
//      （鉴权说明：演示会话模式要求 TOMORROW_AUTHN_ENABLED=0；登录态部署下脚本同样可跑，P10 会自动判断是否要补会话头）
//   2) NODE_PATH=<已安装 playwright 的 node_modules> node scripts/keypath-e2e.cjs [http://localhost:3530] [--shots=<截图目录>]
// 十条路（每条都有断言 / 截图 / 超时）：
//   P1  开页：CSP 头在、无页面报错、跳过引导后输入框可用
//   P2  聊天：发一句家常话 → 出现助手气泡且非空、不是"已停止生成"
//   P3  记忆：对话里说"帮我记住…" → 回执"记住"，记忆页能看到原文（显式记忆写入链路）
//   P4  跨会话：抽屉里「开始新对话」（旁聊，空历史）问"我车牌多少" → 回答里带出刚记的内容（记忆注入链路）
//   P5  任务：输入多项待办 → 出任务草案（不是聊天回复），不点确认不建任务
//   P6  QA 卡全流程：说"用问答卡问我选择题" → 问答卡出现 → 逐题选/填 → 提交 → 结构化回传 200 + 卡片"已回答"只读
//   P7  任务页三操作：确认 P5 草案建成任务 → 任务页「改时间 / 取消 / 删除」三步都真落库（接口 200 + 状态可见）
//   P8  记忆候选确认：顺口说一句自述 → 记忆页出现待确认候选 → 点「确认，进记忆」→ 候选移出、事实落库可见
//   P9  推送配置：我的 → 更多设置 → 允许推送 + 判断结果推送开关 → 服务端同意记录 200 → 刷新后仍保持
//   P10 健康表：我的 → 健康 → 健康仪表盘页打开、4 张指标卡渲染、模拟数据横幅与日期可见
// 任一条失败退出码 1，输出每条的证据片段；截图与 result.json 落在 data/e2e-shots/<run>/（data/ 不入库）。
// 全局超时默认 15 分钟（KEYPATH_TIMEOUT_MS 可覆盖），单步等待另见各常量。
let chromium, devices;
try {
  ({ chromium, devices } = require('playwright'));
} catch (e) {
  console.error('[keypath] 缺少 playwright：先 npm i -D playwright（或设 NODE_PATH 指向已安装位置）');
  process.exit(2);
}
const fs = require('node:fs');
const path = require('node:path');

const BASE = process.argv.find((a) => /^https?:/.test(a)) || 'http://localhost:3530';
const argOf = (k) => { const hit = process.argv.find((a) => a.startsWith('--' + k + '=')); return hit ? hit.slice(k.length + 3) : ''; };
const STAMP = new Date().toISOString().replace(/[:.]/g, '-');
const SHOTS = argOf('shots') || path.join(__dirname, '..', 'data', 'e2e-shots', STAMP);
const PLATE = '沪K' + String(Date.now()).slice(-5);
const MILK = '买牛奶'+Date.now().toString().slice(-5);
const {readActions}=require('./lib/nightly-actions.cjs');
const MEMO = '我最近在练晚饭只吃七分饱，晚上不碰主食';
const MEMO_MARK = '七分饱';
const REPLY_MS = 60000;      // 一轮真模型回复
const CARD_MS = 90000;       // QA 卡/记忆候选这类后台异步产物
const ACT_MS = 30000;        // 页面写操作回执
const GLOBAL_MS = Number(process.env.KEYPATH_TIMEOUT_MS) || 15 * 60e3;

fs.mkdirSync(SHOTS, { recursive: true });
const results = [];
const startedAll = Date.now();
const globalGuard = setTimeout(() => {
  console.error('[keypath] 全局超时（' + Math.round(GLOBAL_MS / 1000) + 's）：' + results.length + ' 条已完成，强制退出');
  try { finalize(3); } catch (_) { process.exit(3); }
}, GLOBAL_MS);
const finalize = (code) => {
  clearTimeout(globalGuard);
  fs.writeFileSync(path.join(SHOTS, 'result.json'), JSON.stringify({
    base: BASE, shots: SHOTS, startedAt: new Date(startedAll).toISOString(), finishedAt: new Date().toISOString(),
    ok: code === 0 && results.every((r) => r.ok), results,
  }, null, 2));
  for (const r of results) console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + '  ' + r.evidence);
  const bad = results.filter((r) => !r.ok).length;
  console.log('合计：' + (results.length - bad) + '/' + results.length + ' 通过 · 截图与 result.json：' + SHOTS);
  process.exit(code === 0 ? (bad ? 1 : 0) : code);
};
const check = (name, ok, evidence, ms) => {
  results.push({ name, ok: !!ok, evidence: String(evidence == null ? '' : evidence).replace(/\s+/g, ' ').slice(0, 300), ms: ms || 0 });
  console.log((ok ? '· PASS ' : '· FAIL ') + name + '  ' + String(evidence == null ? '' : evidence).replace(/\s+/g, ' ').slice(0, 160));
};

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'] });
  const p = await ctx.newPage();
  const errs = [];
  const netPush = [];   // 推送同意写回执
  const netTasks = [];  // 任务页写操作回执（改时间/取消/删除）
  const netExtract = []; // 记忆候选确认写回执
  p.on('pageerror', (e) => errs.push(e.message));
  p.on('response', async (r) => {
    const url = r.url();
    try {
      if (/\/api\/tomorrow\/push(\?|$)/.test(url) && r.request().method() === 'POST') {
        netPush.push({ status: r.status(), body: (await r.text()).slice(0, 300) });
      } else if (/\/api\/tomorrow\/tasks\/[^/?#]+$/.test(url) && r.request().method() !== 'GET') {
        netTasks.push({ method: r.request().method(), status: r.status(), body: (await r.text()).slice(0, 300) });
      } else if (/\/api\/tomorrow\/(memory|extract)(\?|$)/.test(url) && r.request().method() !== 'GET') {
        netExtract.push({ method: r.request().method(), status: r.status(), body: (await r.text()).slice(0, 300) });
      }
    } catch (_) {}
  });
  const shot = async (name, page) => { try { await (page || p).screenshot({ path: path.join(SHOTS, name + '.png') }); } catch (_) {} };
  // 主对话消息 = .msg（.who 里 "你 · …" / "Tomorrow · …"）；引导页演示气泡不算
  const MSGS = () => [...document.querySelectorAll('.msg')].filter((e) => !e.closest('#onboarding')).map((e) => {
    const who = (e.querySelector('.who') || {}).innerText || '';
    return { me: /^你/.test(who.trim()), text: e.innerText.replace(who, '').trim() };
  });
  const bubbles = () => p.evaluate(MSGS);
  const lastBot = () => p.evaluate(() => {
    const m = [...document.querySelectorAll('.msg')].filter((e) => !e.closest('#onboarding') && !/^你/.test(((e.querySelector('.who') || {}).innerText || '').trim()));
    return m.length ? m.at(-1).innerText.replace(/^Tomorrow[^\n]*\n?/, '').trim() : '';
  });
  const busy = () => p.evaluate(() => !!document.querySelector('.msg [aria-busy="true"], .msg .typing, .msg.streaming, .msg.is-streaming, [data-chat-pending="1"]'));
  const waitReply = async (before, ms = REPLY_MS) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const bs = await bubbles();
      const last = bs[bs.length - 1];
      if (bs.length > before && last && !last.me && last.text && !(await busy())) {
        await p.waitForTimeout(800);
        const after = await bubbles();
        const tail = after.slice(-1)[0];
        if (tail && !tail.me && tail.text) return tail;
      }
      await p.waitForTimeout(500);
    }
    return null;
  };
  const send = async (text, ms = REPLY_MS) => {
    const before = (await bubbles()).length;
    await p.fill('#composerInput', text);
    await p.press('#composerInput', 'Enter');
    return waitReply(before + 1, ms);
  };
  const skipOnboarding = async (page) => {
    await page.waitForTimeout(1500);
    if (await page.isVisible('#obSkipAll').catch(() => false)) { await page.click('#obSkipAll'); await page.waitForTimeout(1200); }
    for (let i = 0; i < 3 && await page.isVisible('#onboarding').catch(() => false); i++) {
      const btn = await page.$('#onboarding button:visible');
      if (btn) await btn.click().catch(() => {});
      await page.waitForTimeout(800);
    }
  };

  // ================= P1 开页 =================
  let t0 = Date.now();
  const res = await p.goto(BASE + '/tomorrow.html');
  const csp = res.headers()['content-security-policy'] || '';
  await skipOnboarding(p);
  const editable = await p.isEditable('#composerInput').catch(() => false);
  await shot('P1-开页');
  check('P1 开页', /script-src/.test(csp) && !/unsafe-eval/.test(csp) && editable && !errs.length,
    'csp=' + csp + ' 输入框可用=' + editable + ' 页面报错=' + (errs.join('|') || '无'), Date.now() - t0);

  // ================= P2 聊天 =================
  t0 = Date.now();
  const r2 = await send('今天有点累，随便聊两句');
  await shot('P2-聊天');
  check('P2 聊天', r2 && r2.text.length > 2 && !/已停止生成|出错|失败/.test(r2.text), r2 ? r2.text.slice(0, 160) : '无回复', Date.now() - t0);

  // ================= P3 显式记忆写入 =================
  t0 = Date.now();
  const r3 = await send('帮我记住我的车牌是' + PLATE);
  await p.click('.tab[data-tab=memory]'); await p.waitForTimeout(2500);
  const memText = await p.evaluate(() => document.body.innerText);
  await shot('P3-记忆写入');
  check('P3 记忆写入', r3 && /记住|记下/.test(r3.text) && memText.includes(PLATE),
    (r3 ? r3.text.slice(0, 100) : '无回复') + ' | 记忆页含原文=' + memText.includes(PLATE), Date.now() - t0);
  await p.click('.tab[data-tab=chat]'); await p.waitForTimeout(800);

  // ================= P4 跨会话记忆（新开一个空历史的旁聊再问） =================
  t0 = Date.now();
  const p2 = await ctx.newPage();
  p2.on('pageerror', (e) => errs.push(e.message));
  await p2.goto(BASE + '/tomorrow.html'); await skipOnboarding(p2);
  // 读本机对话状态（LS_KEY 无账号时固定 "tomorrow.v1"）：确认新开的是空历史旁聊，而不是拿同一会话历史冒充跨会话
  const convState = () => p2.evaluate(() => {
    try {
      const s = JSON.parse(localStorage.getItem('tomorrow.v1') || '{}');
      const active = s.activeConv || 'main';
      const c = (Array.isArray(s.convs) ? s.convs : []).find((x) => x && x.id === active) || null;
      return { active, kind: c ? (c.kind || '') : null, convs: (s.convs || []).length };
    } catch (e) { return null; }
  });
  for (let i = 0; i < 12; i++) { const st = await convState(); if (st && st.convs >= 0) break; await p2.waitForTimeout(500); }
  // 等首屏会话历史渲染完再开新对话，避免"历史回包晚到"盖掉刚开的旁聊（真机复跑实测的竞态）
  for (let i = 0; i < 12; i++) {
    const n = await p2.evaluate(() => [...document.querySelectorAll('.msg')].filter((e) => !e.closest('#onboarding')).length);
    if (n > 0) break;
    await p2.waitForTimeout(500);
  }
  await p2.waitForTimeout(1200);
  let side = { opened: false, id: '', msgs: -1, note: '' };
  const menuBtn = (await p2.$('.chat-menu-btn:visible')) || (await p2.$('#drawerBtn')) || (await p2.$('[aria-controls="drawerWrap"]:visible'));
  if (menuBtn) {
    await menuBtn.click({ timeout: 8000 }).catch(() => {});
    const drawerOpen = await p2.waitForSelector('#drawerWrap.open', { timeout: 8000 }).then(() => true, () => false);
    const newConv = drawerOpen ? await p2.$('#drawerNew') : null;
    if (newConv) {
      await newConv.click({ timeout: 8000 }).catch(() => {});
      for (let i = 0; i < 20; i++) {
        await p2.waitForTimeout(500);
        const st = await convState();
        const dom = await p2.evaluate(() => ({
          note: (document.querySelector('.conv-note-msg') || {}).innerText || '',
          msgs: [...document.querySelectorAll('.msg')].filter((e) => !e.closest('#onboarding')).length,
        }));
        side.note = dom.note || side.note;
        // 判据：本机 activeConv 已切到 kind=side 的旁聊，且消息区为空（只有"分开记"说明），不是拿主对话历史冒充
        if (st && st.active !== 'main' && st.kind === 'side' && dom.msgs <= 1 && dom.note) {
          side = { opened: true, id: st.active, msgs: 0, note: dom.note };
          break;
        }
        if (dom.note && dom.msgs <= 1) { side = { opened: true, id: st ? st.active : '', msgs: dom.msgs, note: dom.note }; break; }
      }
    }
  }
  // 保底：没有抽屉入口时退化为原脚本做法（新开页面问同一会话）
  const newBtn = side.opened ? null : await p2.$('[data-action="new-chat"], #newChat, button[aria-label*="新对话"]');
  if (newBtn) { await newBtn.click().catch(() => {}); await p2.waitForTimeout(800); }
  await p2.fill('#composerInput', '我车牌号是多少？');
  await p2.press('#composerInput', 'Enter');
  let r4 = '';
  for (let i = 0; i < 120 && !r4.includes(PLATE); i++) {
    await p2.waitForTimeout(500);
    const text = await p2.evaluate(() => {
      const ms = [...document.querySelectorAll('.msg')].filter((e) => !e.closest('#onboarding') && !/^你/.test(((e.querySelector('.who') || {}).innerText || '').trim()));
      return ms.length ? ms.at(-1).innerText : '';
    });
    r4 = text;
  }
  await shot('P4-跨会话记忆', p2);
  check('P4 跨会话记忆', r4.includes(PLATE) && side.opened,
    '新对话=' + (side.opened ? '旁聊 ' + String(side.id).slice(0, 12) + '(开局历史消息数=0)' : '未开成，退化同会话') +
    ' 旁聊说明=' + (side.note.slice(0, 30) || '无') + ' 回复=' + r4.replace(/\s+/g, ' ').slice(0, 120), Date.now() - t0);
  await p2.close();

  // ================= P5 任务草案（只出草案，不确认） =================
  t0 = Date.now();
  const before5 = (await bubbles()).length;
  const preDraft = await readActions(p);
  await p.fill('#composerInput', '明天' + MILK + '，后天买苹果');
  await p.press('#composerInput', 'Enter');
  let draftReady = false;
  let draftText = '';
  for (let i = 0; i < 120 && !draftReady; i++) {
    await p.waitForTimeout(500);
    const d = await p.evaluate(() => {
      const card = [...document.querySelectorAll('.draft-card')].at(-1);
      const yes = card?.querySelector('.plan-yes:not([disabled])');
      return { hasYes: !!yes, text: card ? card.innerText.slice(0, 500) : '' };
    });
    draftReady = d.hasYes;
    draftText = d.text;
  }
  await shot('P5-任务草案');
  const postDraft=await readActions(p);
  const unchanged=['events','tasks'].every(k=>postDraft[k].every(r=>preDraft[k].some(o=>o.id===r.id)));
  check('P5 任务草案', unchanged && draftText.includes(MILK) && draftReady && /第\s*1\s*项|买牛奶/.test(draftText) && (await bubbles()).length > before5,
    (draftText || '无草案').replace(/\s+/g, ' ').slice(-180), Date.now() - t0);

  // ================= P6 QA 卡全流程 =================
  t0 = Date.now();
  if (!(await p.isVisible('.tab[data-tab=chat]')) || !(await p.evaluate(() => document.documentElement.dataset.tab === 'chat'))) {
    await p.click('.tab[data-tab=chat]'); await p.waitForTimeout(600);
  }
  const preAsk = await p.evaluate(() => { const c = document.querySelector('.qa-card'); return c ? c.dataset.askId || '' : ''; });
  await p.fill('#composerInput', '别用文字，直接用问答卡问我三个选择题（每个都给选项），问完我再决定周末安排');
  await p.press('#composerInput', 'Enter');
  let qa = null;
  for (let i = 0; i < CARD_MS / 500 && !qa; i++) {
    await p.waitForTimeout(500);
    qa = await p.evaluate((pre) => {
      const c = document.querySelector('.qa-card');
      if (!c) return null;
      const id = c.dataset.askId || '';
      if (!id || id === pre) return null;
      const q = c.querySelector('.qc-q');
      const progress = c.querySelector('.qc-progress');
      return { askId: id, question: q ? q.innerText.trim().slice(0, 120) : '', progress: progress ? progress.innerText : '', finished: c.classList.contains('readonly') };
    }, preAsk);
  }
  let qaAnsweredOk = false; let qaAnswerStatus = 0; let qaStatusText = '';
  let qaPages = 0;
  if (qa) {
    const ansP = p.waitForResponse((r) => /\/api\/tomorrow\/asks\/[^/]+\/answer/.test(r.url()) && r.request().method() === 'POST', { timeout: CARD_MS }).catch(() => null);
    for (let page = 0; page < 4; page++) {
      qaPages = page + 1;
      const info = await p.evaluate(() => {
        const c = document.querySelector('.qa-card');
        if (!c) return null;
        const opt = c.querySelector('.qc-opt');
        const ta = c.querySelector('textarea.qc-other');
        const inp = c.querySelector('input.qc-other');
        const btn = c.querySelector('.qc-btn.primary');
        return {
          hasOpt: !!opt, hasTa: !!ta, inputType: inp ? inp.type : null, btn: btn ? btn.textContent.trim() : '',
          status: (c.querySelector('.qc-status') || {}).textContent || '',
        };
      });
      if (!info || !info.btn) break;
      if (info.hasOpt) { await p.click('.qa-card .qc-opt'); }
      else if (info.hasTa) { await p.fill('.qa-card textarea.qc-other', '都行，你定'); }
      else if (info.inputType) { await p.fill('.qa-card input.qc-other', '2026-12-08T08:00'); }
      await p.waitForTimeout(250);
      await p.click('.qa-card .qc-btn.primary');
      await p.waitForTimeout(1200);
      if (/提交/.test(info.btn)) break;
    }
    const ans = await ansP;
    qaAnswerStatus = ans ? ans.status() : 0;
    for (let i = 0; i < 40; i++) {
      await p.waitForTimeout(500);
      qaStatusText = await p.evaluate(() => {
        const c = document.querySelector('.qa-card');
        return c ? ((c.querySelector('.qc-status') || {}).textContent || '') + '|' + (c.classList.contains('readonly') ? '只读' : '可编辑') : '';
      });
      if (/已回答|已跳过|失败/.test(qaStatusText)) break;
    }
    qaAnsweredOk = qaAnswerStatus === 200 && /已回答/.test(qaStatusText) && /只读/.test(qaStatusText);
  }
  // 截图前把问答卡滚到可视区中央（回复可能仍在流式输出，卡片状态已可断言）
  try { await p.evaluate(() => { const c = document.querySelector('.qa-card'); if (c) c.scrollIntoView({ block: 'center' }); }); await p.waitForTimeout(400); await shot('P6-QA卡'); } catch (_) {}
  check('P6 QA 卡全流程', !!(qa && qaAnsweredOk), qa
    ? 'askId=' + qa.askId + ' 进度=' + qa.progress + ' 题面=' + qa.question + ' 提交页数=' + qaPages + ' answer状态=' + qaAnswerStatus + ' 卡片=' + qaStatusText
    : '未出现问答卡（最近回复：' + ((await lastBot()) || '无').replace(/\s+/g, ' ').slice(0, 120) + '）', Date.now() - t0);

  // ================= P7 任务页三操作（确认草案 → 改时间 / 取消 / 删除） =================
  t0 = Date.now();
  let cardId = '';
  let opResched = null, opCancel = null, opDelete = null;
  let p7ok = false; let p7ev = '';
  try {
    const confirmP = p.waitForResponse((r) => r.url().includes('/api/tomorrow/plan/confirm'), { timeout: ACT_MS }).catch(() => null);
    const yesBtns = await p.$$('.draft-card .plan-yes:not([disabled])');
    if (yesBtns.length) await yesBtns.at(-1).click();
    const confirmed = await confirmP;
    await p.waitForTimeout(2000);
    // The mobile push opt-in sheet owns focus after the first confirmed plan.
    if(await p.isVisible('#v4Push .v4-x')) await p.click('#v4Push .v4-x');
    await p.click('.tab[data-tab=tasks]'); await p.waitForTimeout(2500);
    const findCard = () => p.evaluate((title) => {
      const cards = [...document.querySelectorAll('.task-card')];
      const hit = cards.find((c) => c.innerText.includes(title));
      return hit ? { id: hit.getAttribute('data-task-id'), acts: [...hit.querySelectorAll('[data-task-act]')].map((b) => b.getAttribute('data-task-act')), fold: !!hit.closest('.task-fold') } : null;
    }, MILK);
    let card = await findCard();
    for (let i = 0; i < 8 && !card; i++) { await p.waitForTimeout(800); card = await findCard(); }
    cardId = card ? card.id : '';
    // ① 改时间：打开详情 → 新时间 → 保存
    if (card) {
      const due = new Date(Date.now() + 2 * 864e5); due.setHours(10, 0, 0, 0);
      const pad = (n) => String(n).padStart(2, '0');
      const dueLocal = due.getFullYear() + '-' + pad(due.getMonth() + 1) + '-' + pad(due.getDate()) + 'T10:00';
      const rp = p.waitForResponse((r) => /\/api\/tomorrow\/tasks\/[^/?#]+$/.test(r.url()) && r.request().method() === 'POST', { timeout: ACT_MS }).catch(() => null);
      await p.click(`.task-card[data-task-id="${card.id}"] [data-task-act="reschedule"]`);
      await p.waitForSelector('#reschedBox:not([hidden])', { timeout: 15000 });
      await p.fill('#reschedInput', dueLocal);
      await p.click('#reschedSave');
      const rr = await rp;
      opResched = rr ? { status: rr.status(), body: await rr.text().catch(() => '') } : null;
      await p.waitForTimeout(1500);
      if (await p.isVisible('#taskDetailView')) { await p.click('.tab[data-tab=tasks]'); await p.waitForTimeout(1000); }
      const afterResched = await p.evaluate(() => document.querySelector('#page-tasks').innerText);
      const dueAt = Date.parse(dueLocal + '+08:00');
      const saved = (await readActions(p)).tasks.find(t => t.id === card.id);
      opResched.ok = !!(saved?.dueAt === dueAt && opResched && opResched.status === 200 && /"\s*status"\s*:\s*"succeeded"|"task"/.test(opResched.body) && afterResched.includes('10:00'));
    }
    // ② 取消（待处置 → 已取消）
    card = await findCard();
    if (card && (card.acts || []).includes('cancel')) {
      const cp = p.waitForResponse((r) => /\/api\/tomorrow\/tasks\/[^/?#]+$/.test(r.url()) && r.request().method() === 'POST', { timeout: ACT_MS }).catch(() => null);
      await p.click(`.task-card[data-task-id="${card.id}"] [data-task-act="cancel"]`);
      const cr = await cp;
      opCancel = cr ? { status: cr.status(), body: await cr.text().catch(() => '') } : null;
      await p.waitForTimeout(2000);
      opCancel.ok = !!(opCancel && opCancel.status === 200 && /"status"\s*:\s*"canceled"/.test(opCancel.body));
    }
    // ③ 删除（已取消 → 删除；已取消卡片在折叠组。先确保“包含目标任务的折叠组”展开，
    // 并容忍数据刷新重置展开态，避免盲点折叠标题把它点成收起后点击超时。）
    for (let i = 0; i < 6; i++) {
      await p.evaluate((title) => {
        const hit = [...document.querySelectorAll('.task-card')].find((c) => c.innerText.includes(title));
        if (!hit) return;
        const fold = hit.closest('.task-fold');
        const btn = fold && fold.querySelector('.task-group-title');
        if (btn && btn.getAttribute('aria-expanded') !== 'true') btn.click();
      }, MILK);
      await p.waitForTimeout(400);
      card = await findCard();
      if (card && (card.acts || []).includes('remove')) {
        const visible = await p.locator(`.task-card[data-task-id="${card.id}"] [data-task-act="remove"]`).isVisible().catch(() => false);
        if (visible) break;
      }
    }
    card = await findCard();
    if (card && (card.acts || []).includes('remove')) {
      const dp = p.waitForResponse((r) => /\/api\/tomorrow\/tasks\/[^/?#]+$/.test(r.url()) && r.request().method() === 'DELETE', { timeout: ACT_MS }).catch(() => null);
      await p.locator(`.task-card[data-task-id="${card.id}"] [data-task-act="remove"]`).waitFor({ state: 'visible', timeout: 8000 });
      await p.click(`.task-card[data-task-id="${card.id}"] [data-task-act="remove"]`);
      const dr = await dp;
      opDelete = dr ? { status: dr.status(), body: await dr.text().catch(() => '') } : null;
      await p.waitForTimeout(2000);
      opDelete.ok = !!(opDelete && opDelete.status === 200 && /"removed"\s*:\s*true/.test(opDelete.body));
    }
    const pageText = await p.evaluate(() => document.querySelector('#page-tasks').innerText);
    const gone = !(await findCard());
    p7ok = !!(confirmed?.ok() && cardId && opResched && opResched.ok && opCancel && opCancel.ok && opDelete && opDelete.ok && gone);
    p7ev = '确认草案=' + (confirmed ? confirmed.status() : 'x') + ' 任务=' + cardId +
      ' 改时间=' + (opResched ? opResched.status : 'x') + ' 取消=' + (opCancel ? opCancel.status : 'x') +
      ' 删除=' + (opDelete ? opDelete.status : 'x') + ' 列表已移除=' + gone + ' 任务页尾部=' + pageText.replace(/\s+/g, ' ').slice(-80);
  } catch (e) {
    p7ev = '异常：' + String(e && e.message || e).slice(0, 160);
  }
  await shot('P7-任务页三操作');
  check('P7 任务页三操作', p7ok, p7ev, Date.now() - t0);

  // ================= P8 记忆候选确认 =================
  t0 = Date.now();
  await p.click('.tab[data-tab=chat]'); await p.waitForTimeout(800);
  const beforeReview = await p.evaluate(()=>window.TomorrowAPI.get('/api/tomorrow/extract?limit=100'));
  const r8 = await send(MEMO);
  await p.waitForTimeout(1500);
  let cand = null;
  const review=await p.locator('#reviewMemory').count();
  if(review){
    await p.click('.tab[data-tab=memory]');
    await p.waitForFunction(async mark=>{
      const list=await window.TomorrowAPI.get('/api/tomorrow/extract?limit=100');
      return list?.items.some(row=>row.requiresConfirmation && row.text.includes(mark));
    },MEMO_MARK,{timeout:CARD_MS,polling:1500}).catch(()=>{});
    const pending=await p.evaluate(()=>window.TomorrowAPI.get('/api/tomorrow/extract?limit=100'));
    const item=pending?.items.find(row=>row.requiresConfirmation && row.text.includes(MEMO_MARK) &&
      beforeReview?.items.every(old=>old.id!==row.id));
    const facts=()=>p.evaluate(()=>window.TomorrowAPI.get('/api/tomorrow/memory?scope=global&verify='+Date.now()));
    const pre=await facts();
    if(item && pre?.items.every(row=>row.text!==item.text)){
      await p.click('#reviewMemory');
      await p.locator('#reviewSave').waitFor();
      for(let n=0;n<pending.items.length && await p.innerText('#reviewText')!==item.text;n++){
        if(!await p.isVisible('#reviewNext')) break;
        await p.click('#reviewNext');
      }
      if(await p.innerText('#reviewText')===item.text){
        const response=p.waitForResponse(r=>new URL(r.url()).pathname==='/api/tomorrow/extract' && r.request().method()==='PATCH');
        await p.click('#reviewSave');
        const saved=await response;
        const result=await saved.json();
        await p.waitForFunction(()=>document.querySelector('#reviewStatus').textContent.includes('已保存'));
        const after=await facts();
        const queue=await p.evaluate(()=>window.TomorrowAPI.get('/api/tomorrow/extract?limit=100'));
        cand={verified:!!(r8?.text && saved.status()===200 && result.summary?.acked===1 &&
          result.results[0].id===item.id && result.results[0].status==='done' &&
          queue.items.every(row=>row.id!==item.id) && after.items.some(row=>row.text===item.text))};
      }
      await p.click('#reviewClose');
    }
  }
  for (let i = 0; !review && i < CARD_MS / 2000 && !cand; i++) {
    await p.click('.tab[data-tab=memory]'); await p.waitForTimeout(1500);
    cand = await p.evaluate((mark) => {
      const cards = [...document.querySelectorAll('#extractList [data-ex]')];
      const hit = cards.find((c) => (c.getAttribute('data-ex-text') || '').includes(mark) || c.innerText.includes(mark));
      return hit ? { id: hit.getAttribute('data-ex'), text: (hit.getAttribute('data-ex-text') || '').slice(0, 120), total: cards.length } : null;
    }, MEMO_MARK);
    if (!cand) { await p.click('.tab[data-tab=chat]'); await p.waitForTimeout(1200); }
  }
  let p8ok = false; let p8ev = '';
  if (review) { p8ok=cand?.verified===true; p8ev=p8ok?'确认前未写，确认回执与队列、记忆回读一致':'候选、回执或读回不一致'; } else if (cand) {
    const beforeExtract = netExtract.length;
    await p.click(`#extractList [data-ex="${cand.id}"] [data-ex-confirm]`);
    let removed = false; let memBody = '';
    for (let i = 0; i < 40; i++) {
      await p.waitForTimeout(500);
      const st = await p.evaluate((mark) => {
        const cards = [...document.querySelectorAll('#extractList [data-ex]')];
        return { still: cards.some((c) => (c.getAttribute('data-ex-text') || '').includes(mark)), body: document.body.innerText };
      }, MEMO_MARK);
      removed = !st.still; memBody = st.body;
      if (removed && memBody.includes(MEMO_MARK)) break;
    }
    const writes = netExtract.slice(beforeExtract);
    const wroteMemory = writes.some((w) => /\/memory$/.test(w.method || '') || w.method === 'POST');
    const memoryStatus = writes.filter((w) => w.method === 'POST').map((w) => w.status);
    const extractStatus = writes.filter((w) => w.method === 'PATCH').map((w) => w.status);
    p8ok = !!((r8 && r8.text) && removed && memBody.includes(MEMO_MARK) && memoryStatus.includes(200) && extractStatus.includes(200));
    p8ev = '候选=' + cand.text + ' 共' + cand.total + '条 | 回复=' + (r8 ? r8.text.slice(0, 60) : '无') +
      ' | POST memory=' + JSON.stringify(memoryStatus) + ' PATCH extract=' + JSON.stringify(extractStatus) +
      ' 候选移出=' + removed + ' 记忆页含原文=' + memBody.includes(MEMO_MARK);
  } else {
    p8ev = '未出现待确认候选（最近回复：' + ((r8 ? r8.text : '') || '无').replace(/\s+/g, ' ').slice(0, 120) + '）';
  }
  await shot('P8-记忆候选');
  check('P8 记忆候选确认', p8ok, p8ev, Date.now() - t0);

  // ================= P9 推送配置 =================
  t0 = Date.now();
  await p.click('.tab[data-tab=mine]'); await p.waitForTimeout(1800);
  const notifyVisible0 = await p.evaluate(() => {
    const c = document.querySelector('#notifyCard');
    return c ? !c.classList.contains('mine-more-hidden') : false;
  });
  if (!notifyVisible0) { await p.click('#mineMore'); await p.waitForTimeout(800); }
  // 等推送通道状态从"检查中"落定
  let subText = '';
  for (let i = 0; i < 20; i++) {
    subText = await p.evaluate(() => (document.querySelector('#notifySubText') || {}).textContent || '');
    if (subText && !/检查中/.test(subText)) break;
    await p.waitForTimeout(500);
  }
  const setSwitch = async (sel, want) => {
    for (let i = 0; i < 4; i++) {
      const cur = await p.getAttribute(sel, 'aria-checked');
      if ((cur === 'true') === want) return true;
      await p.click(sel);
      await p.waitForTimeout(1200);
    }
    return (await p.getAttribute(sel, 'aria-checked')) === (want ? 'true' : 'false');
  };
  // 先把两个开关归零再打开：重跑同一数据目录时也保证真的产生一次服务端同意写回执（否则"已开→不用写"测不到写链路）
  const beforePush = netPush.length;
  const offMaster = await setSwitch('#notifyMaster', false);
  const swMaster = offMaster && await setSwitch('#notifyMaster', true);
  const offNow = await setSwitch('[data-notify="pushNow"]', false);
  const swNow = offNow && await setSwitch('[data-notify="pushNow"]', true);
  await p.waitForTimeout(1000);
  const summary = await p.evaluate(() => (document.querySelector('#notifySummary') || {}).textContent || '');
  const pushWrites = netPush.slice(beforePush);
  const pushOk = pushWrites.some((w) => w.status === 200 && /"ok"\s*:\s*true/.test(w.body));
  // 刷新后仍在（服务端同意记录）
  await p.reload(); await skipOnboarding(p);
  await p.click('.tab[data-tab=mine]'); await p.waitForTimeout(1500);
  if (!(await p.evaluate(() => !document.querySelector('#notifyCard').classList.contains('mine-more-hidden')))) {
    await p.click('#mineMore'); await p.waitForTimeout(800);
  }
  await p.waitForTimeout(1200);
  const persisted = await p.evaluate(() => ({
    master: (document.querySelector('#notifyMaster') || { getAttribute: () => null }).getAttribute('aria-checked'),
    pushNow: (document.querySelector('[data-notify="pushNow"]') || { getAttribute: () => null }).getAttribute('aria-checked'),
    sub: (document.querySelector('#notifySubText') || {}).textContent || '',
  }));
  await shot('P9-推送配置');
  check('P9 推送配置', swMaster && swNow && pushOk && /正在推/.test(summary) && /判断结果/.test(summary) &&
    persisted.master === 'true' && persisted.pushNow === 'true' && !!persisted.sub && !/检查中/.test(persisted.sub),
    '总开关=' + swMaster + ' 判断结果推送=' + swNow + ' 回执=' + JSON.stringify(pushWrites.map((w) => w.status)) +
    ' 摘要=' + summary + ' 刷新后=' + JSON.stringify({ master: persisted.master, pushNow: persisted.pushNow }) +
    ' 通道=' + persisted.sub.slice(0, 60), Date.now() - t0);

  // ================= P10 健康表（健康仪表盘页） =================
  t0 = Date.now();
  // 演示会话模式（鉴权关）下 health-mock.html 的请求不带 x-p5-session（该页只有 credentials:'include'，
  // 而演示会话是内存 token 不是 cookie）→ 原生 401。脚本给这个静态页的 API 请求补演示会话头，
  // 断言仪表盘数据与不出现"暂无数据"；登录态部署（cookie）下补头无害、原生就能过。
  const healthNative = await p.evaluate(() => fetch('/api/tomorrow/collect/health-mock').then((r) => r.status).catch(() => 0));
  let healthToken = null;
  try {
    healthToken = await p.evaluate(() => fetch('/api/tomorrow/session', { method: 'POST' })
      .then((r) => (r.ok ? r.json() : null)).then((j) => (j && j.token) || null).catch(() => null));
  } catch (_) {}
  if (healthToken) {
    await ctx.route('**/api/tomorrow/collect/health-mock*', (route) => {
      const headers = Object.assign({}, route.request().headers(), { 'x-p5-session': healthToken, 'x-requested-with': 'fetch' });
      return route.continue({ headers });
    }).catch(() => {});
  }
  // 当前经典版的 #healthOpen 是同页跳转（location.href='/health-mock.html'），不是 window.open；
  // 旧脚本等 popup 会永远等不到。按当前 UI 等同页 URL 导航，再在原 page 上取指标卡。
  let health = null; let healthApiStatus = 0; let healthErrs = [];
  p.on('pageerror', (e) => healthErrs.push(e.message));
  p.on('response', (r) => { if (/\/api\/tomorrow\/collect\/health-mock/.test(r.url())) healthApiStatus = r.status(); });
  const healthNav = p.waitForURL(/health-mock\.html/, { timeout: 15000 }).catch(() => null);
  await p.click('#healthOpen');
  await healthNav;
  await p.waitForLoadState('domcontentloaded').catch(() => {});
  for (let i = 0; i < 40; i++) {
    await p.waitForTimeout(500);
    health = await p.evaluate(() => ({
      cards: document.querySelectorAll('.metric-card').length,
      bannerHidden: (document.querySelector('#simBanner') || {}).hidden,
      dayKey: (document.querySelector('#dayKey') || {}).textContent || '',
      text: document.body.innerText.slice(0, 300),
    })).catch(() => null);
    if (health && health.cards > 0) break;
  }
  await shot('P10-健康表', p).catch(() => {});
  check('P10 健康表', !!(health && health.cards >= 4 && health.bannerHidden === false && /\d{4}-\d{2}-\d{2}/.test(health.dayKey) &&
    /睡眠|步数|心率/.test(health.text) && !healthErrs.length),
    '页面=' + p.url() + ' 原生health接口=' + healthNative + '(演示会话无令牌时 401)' +
    ' 注入会话后=' + healthApiStatus + ' 指标卡=' + (health ? health.cards : 0) + ' 日期=' + (health ? health.dayKey : '') +
    ' 模拟横幅可见=' + (health ? health.bannerHidden === false : false) + ' 页面报错=' + (healthErrs.join('|') || '无'), Date.now() - t0);

  // ================= 全程无页面报错 =================
  check('R1 全程无页面报错', !errs.length, errs.join(' | ') || '无');

  await b.close();
  finalize(0);
})().catch((e) => {
  console.error('[keypath] 运行异常：', e);
  try { fs.writeFileSync(path.join(SHOTS, 'fatal.txt'), String(e && e.stack || e)); } catch (_) {}
  finalize(2);
});
