// 聊天里取消 / 改时间（Q2，cc 2026-12-07）真机回归：手动跑，要真模型。
// 先在页面上说两件事并点「确认，建成任务」，再在聊天里说「取消明天的面试」「把买牛奶改到后天上午十点」，
// 最后读任务页接口看：面试 = 已取消，买牛奶 dueAt 变了；回复里不能出现"去任务页操作/我这边动不了"。
// 用法：TZ=Asia/Shanghai node scripts/task-change-e2e.cjs [http://localhost:3530]
const { chromium, devices } = require('playwright');
const BASE = process.argv.find((a) => /^https?:/.test(a)) || 'http://localhost:3530';
// 每轮换一组名字，避免同一数据目录里多轮遗留同名任务（同名多件时它会正确地反问，判定就不准了）
const PAIRS = [['面试', '买牛奶'], ['体检', '买鸡蛋'], ['看牙', '买面包'], ['开家长会', '买苹果'], ['复诊', '买酸奶'], ['练车', '买纸巾']];
let EVT, BUY; // 开跑前读任务页，挑一组当前没有未完成同名任务的
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ ...devices['iPhone 13'] })).newPage();
  const tasksSeen = [];
  p.on('response', async (r) => { if (/\/api\/tomorrow\/tasks(\?|$)/.test(r.url()) && r.request().method() === 'GET') { try { tasksSeen.push(await r.json()); } catch {} } });
  await p.goto(BASE + '/tomorrow.html'); await p.waitForTimeout(2500);
  await p.click('#obSkipAll').catch(() => {}); await p.waitForTimeout(800);
  await p.click('.tab[data-tab=tasks]'); await p.waitForTimeout(2500);
  const pre = tasksSeen.at(-1) || {};
  const openNames = new Set((pre.items || pre.tasks || pre.data || []).filter((t) => !/cancel|done|complete/.test(String(t.status) + String(t.disposition))).map((t) => String(t.name || t.title || '')));
  const extra = [['取快递', '买牙膏'], ['交水费', '买洗衣液'], ['剪头发', '买电池']];
  [EVT, BUY] = [...PAIRS, ...extra].find(([a, c]) => !openNames.has(a) && !openNames.has(c)) || ['面试' + Date.now() % 100, '买牛奶' + Date.now() % 100];
  await p.click('.tab[data-tab=chat]'); await p.waitForTimeout(800);
  const lastBot = () => p.evaluate(() => { const m = [...document.querySelectorAll('.msg')].filter((e) => !e.closest('#onboarding') && !/^你/.test(((e.querySelector('.who') || {}).innerText || '').trim())); return m.length ? m.at(-1).innerText : ''; });
  const say = async (text, wait = 45000) => {
    const before = await lastBot();
    const done = p.waitForResponse((r) => r.url().includes('/api/chat') && r.request().method() === 'POST', { timeout: wait });
    await p.fill('#composerInput', text); await p.click('#sendBtn');
    await done.then((r) => r.finished()).catch(() => {});
    let last = '', stable = 0;
    for (let t = 0; t < wait && stable < 4; t += 500) { await p.waitForTimeout(500); const now = await lastBot(); stable = now && now !== before && now === last ? stable + 1 : 0; last = now; }
    return last;
  };
  for (const t of ['明天下午三点' + EVT, '明天' + BUY]) {
    const n0 = (await p.$$('.plan-yes')).length;
    await p.fill('#composerInput', t); await p.click('#sendBtn');
    await p.waitForFunction((n) => document.querySelectorAll('.plan-yes:not([disabled])').length > n, n0, { timeout: 60000 });
    const confirmed = p.waitForResponse((r) => r.url().includes('/api/tomorrow/plan/confirm'), { timeout: 30000 });
    await (await p.$$('.plan-yes:not([disabled])')).at(-1).click();
    await confirmed; await p.waitForTimeout(1500);
  }
  const r1 = await say('取消明天的' + EVT);
  const r2 = await say('把' + BUY + '改到后天上午十点');
  await p.click('.tab[data-tab=tasks]'); await p.waitForTimeout(3000);
  const body = tasksSeen.at(-1) || {};
  const items = body.items || body.tasks || body.data || [];
  const find = (k) => items.filter((t) => String(t.name || t.title || '') === k).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0] || {};
  const iv = find(EVT); const milk = find(BUY);
  const res = [
    ['取消回执不推给任务页', !/动不了|任务页.*(操作|删)|做不了/.test(r1), r1],
    [EVT + ' 已取消', iv.disposition === 'cancelled' || /cancel/.test(String(iv.status)), JSON.stringify({ d: iv.disposition, s: iv.status, n: items.length })],
    ['改时间回执不推给任务页', !/动不了|改不了|任务页.*改/.test(r2), r2],
    [BUY + ' 改到了后天 10 点', !!milk.dueAt && new Date(milk.dueAt).getHours() === 10, JSON.stringify({ dueAt: milk.dueAt ? new Date(milk.dueAt).toString() : null })],
  ];
  for (const [n, ok, ev] of res) console.log((ok ? 'PASS ' : 'FAIL ') + n + '  ' + String(ev).replace(/\s+/g, ' ').slice(0, 180));
  await b.close(); process.exit(res.every((r) => r[1]) ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
