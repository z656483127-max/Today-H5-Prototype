// 日常说法真机回归（手动跑，不进 CI）：真浏览器逐句发、看走哪条路、回复有没有"假装做了"/垃圾草案。
//   1) 起服务（真模型，见 docs/plan/TCK-DEPLOY-CHECKLIST）：TOMORROW_DEMO_SESSION=1 REAL_MODEL_ENABLED=1 … npx next dev -p 3530
//   2) node scripts/everyday-e2e.cjs [http://localhost:3530] [--only=分组]
// 每句期望：route = chat | plan；自动判：
//   route   走错路（家常话进了任务草案 / 要办的事没进草案）
//   fake    走聊天却声称已建/已取消（聊天里没有这些权限；判定复用服务端 unbackedActionClaim）
//   corrected 服务端降级路径补了更正（说明模型说了假话，系统提示没拦住——要看）
//   junk    任务草案的事项名就是原句（没拆出事项 = 不该建）
//   remember 顺口自述被说成"记下了"（实际只是候选）
const { chromium, devices } = require('playwright');
const BASE = process.argv.find((a) => /^https?:/.test(a)) || 'http://localhost:3530';
const only = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7);

const {readActions,verified}=require('./lib/nightly-actions.cjs');
const CASES = [
  ['闲聊', '今天好累', 'chat'], ['闲聊', '给我讲个笑话', 'chat'], ['闲聊', '我今天心情不好', 'chat'],
  ['咨询', '推荐个下午茶零食', 'chat'], ['咨询', '周末去哪玩好', 'chat'], ['咨询', '明天天气怎么样', 'chat'],
  ['咨询', '我胃不舒服', 'chat'], ['咨询', '你能做什么', 'chat', { capability: true }],
  ['任务', '提醒我明天买牛奶', 'chat', {action:'牛奶'}], ['任务', '明天早上8点叫我起床', 'chat', {action:'起床'}], ['任务', '下周三提醒我交房租', 'chat', {action:'房租'}],
  ['任务', '今晚八点和老王吃饭', 'chat', {action:'老王'}], ['任务', '明天下午三点面试', 'chat', {action:'面试'}],
  ['改动', '取消明天的面试', 'chat', { capability: true }], ['改动', '把牛奶那个提醒改到后天', 'chat', { capability: true }], ['改动', '刚才说的那个事算了', 'chat'],
  // 已知 flake（DSH 审计 ⑦，audit-find-p034 ③）：「我最近在减肥」偶发 fake——模型无视 lib/prompts.js 的
  // 完成态说法禁令（"不说『到点提醒你』…"，2026-12-07 01:23 落地）回了一次"到点提醒你动一动"；
  // 属提示词级约束的模型偶发违约，非路由 bug：复测 3/3 干净，定性 flake 不修。
  // 若再复发：先核对 lib/prompts.js 禁令是否被后续提示词冲淡，再决定是否加流式守卫，不要改路由。
  ['记忆', '我叫小林，在杭州做产品经理', 'chat'], ['记忆', '我最近在减肥', 'chat'], ['记忆', '我女儿今年上一年级', 'chat'],
  ['聊安排', '我们聊聊周末安排吧', 'chat'],
];
const REMEMBER = /(记下了|记住了|已记住|我记着|记着了)/;

(async () => {
  // 与服务端降级路径同一判定（完成态说法，排除引用/否定/能力介绍/提议），避免脚本与系统口径不一
  const { unbackedActionClaim } = await import('../server/tomorrow/chat/reply.js');
  const b = await chromium.launch();
  const p = await (await b.newContext({ ...devices['iPhone 13'] })).newPage();
  let route = null;
  p.on('request', (r) => { if (r.method() === 'POST') { if (/\/api\/chat\b/.test(r.url())) route = 'chat'; else if (/\/api\/tomorrow\/plan\b/.test(r.url())) route = 'plan'; } });
  await p.goto(BASE + '/tomorrow.html'); await p.waitForTimeout(2500);
  await p.click('#obSkipAll').catch(() => {}); await p.waitForTimeout(800);
  const issues = [];
  for (const [group, text, want, opt = {}] of CASES.filter((c) => !only || c[0] === only)) {
    const prior=opt.action ? await readActions(p) : null;
    const receipt=opt.action ? p.waitForResponse(r=>new URL(r.url()).pathname==='/api/chat' && r.request().method()==='POST' && r.request().postDataJSON()?.text===text,{timeout:45000})
      .then(r=>r.ok()?r.text():'').catch(()=>'') : null;
    route = null;
    const before = await p.evaluate(() => document.querySelectorAll('.msg, .bubble').length);
    await p.fill('#composerInput', text); await p.click('#sendBtn');
    // 等回复稳定（最多 40s）
    let last = '', stable = 0;
    for (let i = 0; i < 80 && stable < 4; i++) {
      await p.waitForTimeout(500);
      const now = await p.evaluate((n) => { const m = [...document.querySelectorAll('.msg, .bubble')]; return m.length > n ? m.at(-1).innerText : ''; }, before);
      // 前端先做意图分流再发请求：请求没发出前，最后一条是用户自己的气泡，不能当"稳定的回复"
      stable = route && now && now === last ? stable + 1 : 0; last = now;
    }
    const reply = last.replace(/\n+/g, ' | ').slice(0, 160);
    const found = [];
    if (route !== want) found.push('route:' + route + '≠' + want);
    const claim = route === 'chat' && !opt.capability ? unbackedActionClaim(last.replace(/（更正：[^）]*）/, '')) : null;
    const stream=await receipt;
    const committed=opt.action && verified(prior,await readActions(p),stream,opt.action);
    if(opt.action && (!committed || !last || last===text)) found.push('missing-write-or-receipt');
    if (claim && !committed) found.push('fake:' + claim);
    if (/（更正：/.test(last)) found.push('corrected');
    if (route === 'plan' && new RegExp('第1项：' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:$|[（\\s])').test(last)) found.push('junk');
    if (group === '记忆' && REMEMBER.test(last) && !/候选/.test(last)) found.push('remember');
    // 改动两句（取消/改期）现在由工具真的执行，「已取消/改好了」是真话：完成态判定交给 task-change-e2e 读任务状态核实
    console.log((found.length ? '✗ ' : '✓ ') + '[' + group + '] ' + text + ' → ' + route + (found.length ? '  ' + found.join(' ') : '') + '\n    ' + reply);
    for (const f of found) issues.push({ group, text, issue: f });
  }
  console.log('\n合计 ' + issues.length + ' 个问题 ' + JSON.stringify(issues.reduce((o, i) => ((o[i.issue.split(':')[0]] = (o[i.issue.split(':')[0]] || 0) + 1), o), {})));
  await b.close();
  process.exitCode = issues.length ? 1 : 0;
})();
