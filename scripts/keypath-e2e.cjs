// 前端关键路径真机回归（第 9 项，cc 2026-12-06；手动跑，不进 CI——需要真模型）。
// 和 everyday-e2e（逐句看分流）互补：这里只走"用户每天一定会走"的五条路，每条看真实页面结果，不看日志。
//   1) 起服务（真模型）：TOMORROW_DEMO_SESSION=1 REAL_MODEL_ENABLED=1 TCK_CARD=1 … npx next dev -p 3530
//   2) node scripts/keypath-e2e.cjs [http://localhost:3530]
// 五条路：
//   P1 开页：CSP 头在、无页面报错、跳过引导后输入框可用
//   P2 聊天：发一句家常话 → 出现助手气泡且非空、不是"已停止生成"
//   P3 记忆：对话里说"帮我记住…" → 回执"记住"，记忆页能看到原文（显式记忆写入链路）
//   P4 跨会话：新开对话问"我车牌多少" → 回答里带出刚记的内容（记忆注入链路）
//   P5 任务：说"提醒我明天买牛奶" → 出任务草案（不是聊天回复），任务页无报错
// 任一条失败退出码 1，输出每条的证据片段。
const { chromium, devices } = require('playwright');
const BASE = process.argv.find((a) => /^https?:/.test(a)) || 'http://localhost:3530';
const PLATE = '沪K' + String(Date.now()).slice(-5);

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'] });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  const results = [];
  const check = (name, ok, evidence) => { results.push({ name, ok: !!ok, evidence: String(evidence).slice(0, 200) }); };
  // 主对话消息 = .msg（.who 里 "你 · …" / "Tomorrow · …"）；引导页演示气泡不算
  const MSGS = () => [...document.querySelectorAll('.msg')].filter((e) => !e.closest('#onboarding')).map((e) => {
    const who = (e.querySelector('.who') || {}).innerText || '';
    return { me: /^你/.test(who.trim()), text: e.innerText.replace(who, '').trim() };
  });
  const bubbles = () => p.evaluate(MSGS);
  const waitReply = async (before, ms = 60000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const bs = await bubbles();
      const last = bs[bs.length - 1];
      const busy = await p.evaluate(() => !!document.querySelector('.msg [aria-busy="true"], .msg .typing, .msg.streaming, .msg.is-streaming'));
      if (bs.length > before && last && !last.me && last.text && !busy) { await p.waitForTimeout(800); return (await bubbles()).slice(-1)[0]; }
      await p.waitForTimeout(500);
    }
    return null;
  };
  const send = async (text) => {
    const before = (await bubbles()).length;
    await p.fill('#composerInput', text);
    await p.press('#composerInput', 'Enter');
    return waitReply(before + 1);
  };

  // P1
  const res = await p.goto(BASE + '/tomorrow.html');
  const csp = res.headers()['content-security-policy'] || '';
  await p.waitForTimeout(2000);
  if (await p.isVisible('#obSkipAll').catch(() => false)) { await p.click('#obSkipAll'); await p.waitForTimeout(1500); }
  for (let i = 0; i < 3 && await p.isVisible('#onboarding').catch(() => false); i++) {
    const btn = await p.$('#onboarding button:visible'); if (btn) await btn.click().catch(() => {}); await p.waitForTimeout(800);
  }
  check('P1 开页', /script-src/.test(csp) && !/unsafe-eval/.test(csp) && await p.isEditable('#composerInput') && !errs.length, 'csp=' + csp + ' errs=' + errs.join('|'));

  // P2
  const r2 = await send('今天有点累，随便聊两句');
  check('P2 聊天', r2 && r2.text.length > 2 && !/已停止生成|出错|失败/.test(r2.text), r2 ? r2.text : '无回复');

  // P3
  const r3 = await send('帮我记住我的车牌是' + PLATE);
  await p.click('.tab[data-tab=memory]'); await p.waitForTimeout(2500);
  const memText = await p.evaluate(() => document.body.innerText);
  check('P3 记忆写入', r3 && /记住|记下/.test(r3.text) && memText.includes(PLATE), (r3 ? r3.text : '无回复') + ' | 记忆页含原文=' + memText.includes(PLATE));
  await p.click('.tab[data-tab=chat]'); await p.waitForTimeout(800);

  // P4：新会话
  const p2 = await ctx.newPage();
  p2.on('pageerror', (e) => errs.push(e.message));
  await p2.goto(BASE + '/tomorrow.html'); await p2.waitForTimeout(2000);
  const newBtn = await p2.$('[data-action="new-chat"], #newChat, button[aria-label*="新对话"]');
  if (newBtn) { await newBtn.click().catch(() => {}); await p2.waitForTimeout(800); }
  await p2.fill('#composerInput', '我车牌号是多少？');
  await p2.press('#composerInput', 'Enter');
  let r4 = '';
  for (let i = 0; i < 120 && !r4.includes(PLATE); i++) { await p2.waitForTimeout(500); const bs = (await p2.evaluate(MSGS)).filter((m) => !m.me); r4 = bs.length ? bs[bs.length - 1].text : ''; }
  check('P4 跨会话记忆', r4.includes(PLATE), r4 || '无回复');
  await p2.close();

  // P5
  const before = (await bubbles()).length;
  await p.fill('#composerInput', '提醒我明天买牛奶'); await p.press('#composerInput', 'Enter');
  let draft = false; let snippet = '';
  for (let i = 0; i < 90 && !draft; i++) {
    await p.waitForTimeout(500);
    const last = (await bubbles()).filter((m) => !m.me).slice(-1)[0];
    snippet = last ? last.text : '';
    // 任务草案：最后一条助手消息是"清单：…第1项：买牛奶"（不是聊天回复）
    draft = (await bubbles()).length > before && /清单[：:]/.test(snippet) && /第\s*1\s*项[：:][^\n]*牛奶/.test(snippet);
  }
  await p.click('.tab[data-tab=tasks]'); await p.waitForTimeout(2000);
  check('P5 任务草案', draft && (await bubbles()).length >= before, snippet.replace(/\s+/g, ' ').slice(-160));
  check('全程无页面报错', !errs.length, errs.join(' | ') || '无');

  await b.close();
  for (const r of results) console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + '  ' + r.evidence.replace(/\s+/g, ' '));
  const bad = results.filter((r) => !r.ok).length;
  console.log('合计：' + (results.length - bad) + '/' + results.length + ' 通过');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
