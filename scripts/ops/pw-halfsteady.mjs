// P0 半稳功能验收（Playwright）
// 场景1 实时组件：liveNow 存在+有内容 → 切页隐藏暂停 → 切回恢复
// 场景2 任务卡片：.task-card + .fc-facts(事实块) + .fc-dispo(四堆) + .fc-state(徽章)
// 场景3 结构化渲染：对话回复触发 renderStructured → data-structured / fc- / kpi class
// 运行：Playwright MCP browser_run_code_unsafe，或本脚本配合 playwright 库
// 基线 URL：https://31529052.r3.cpolar.cn/tomorrow.html（beta05/<已轮换凭据>）

const results = {};

async function loginIfNeeded(page) {
  const ok = await page.evaluate(async () => {
    return await fetch('/api/tomorrow/authn/session', { credentials: 'same-origin' }).then(r => r.ok).catch(() => false);
  });
  if (!ok) {
    await page.evaluate(async () => {
      await fetch('/api/auth/login/password', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
        body: JSON.stringify({ account: 'beta05', password: (process.env.BETA05_PASSWORD || '') }) });
    });
    await page.waitForTimeout(900);
    await page.reload();
    await page.waitForTimeout(2500);
  }
}

async function scenario1_liveWidgets(page) {
  // 明天页（默认）
  const initial = await page.evaluate(() => {
    const now = document.getElementById('liveNow') || document.querySelector('.live-now');
    return { hasLiveNow: !!now, text: now ? now.innerText.slice(0, 60) : '', pageTodayVisible: (document.getElementById('page-today') || {}).className || '' };
  });
  // 切到任务页 → 实时组件应隐藏/暂停
  const hidden = await page.evaluate(() => {
    const btn = document.querySelector('[data-page="tasks"]') || [...document.querySelectorAll('button')].find(b => /任务/.test(b.innerText));
    if (btn) btn.click();
    return true;
  });
  await page.waitForTimeout(800);
  const paused = await page.evaluate(() => {
    const w = document.getElementById('liveWidgets');
    return { hidden: !w || w.offsetParent === null || w.style.display === 'none', pageTasksVisible: !!document.getElementById('page-tasks') };
  });
  results.s1 = { initial, hidden: hidden.clicked === true, paused };
  return { initial, paused };
}

async function scenario2_taskCard(page) {
  // 任务页
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find(b => /任务/.test(b.innerText));
    if (btn) btn.click();
  });
  await page.waitForTimeout(1200);
  const card = await page.evaluate(() => {
    const c = document.querySelector('.task-card');
    if (!c) return { hasCard: false };
    return {
      hasCard: true,
      facts: !!c.querySelector('.fc-facts'),
      dispo: c.querySelectorAll('.fc-dispo, [class*="dispo"]').length,
      state: !!c.querySelector('.fc-state'),
      title: (c.querySelector('.fc-title') || {}).innerText || '',
      text: c.innerText.slice(0, 150),
    };
  });
  results.s2 = card;
  return card;
}

async function scenario3_structured(page) {
  // 对话页
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find(b => /聊天|对话|说/.test(b.innerText) && b.innerText.length < 4);
    if (btn) btn.click();
  });
  await page.waitForTimeout(600);
  await page.evaluate(async () => {
    const input = document.getElementById('composerInput');
    if (!input) return;
    input.focus();
    input.value = '给我列3个今天的待办，一行一个';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(s => setTimeout(s, 250));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await page.waitForTimeout(9000);
  const structured = await page.evaluate(() => {
    const bubbles = [...document.querySelectorAll('.msg .bubble, [class*="bubble"]')].slice(-2);
    const last = bubbles[bubbles.length - 1];
    if (!last) return { hasReply: false };
    return {
      hasReply: true,
      hasDataStructured: !!last.querySelector('[data-structured], .data-structured'),
      fcCount: last.querySelectorAll('[class*="fc-"], .fc-fact, .fc-title').length,
      kpi: !!last.querySelector('[class*="kpi"]'),
      text: last.innerText.slice(0, 120),
      classes: last.className || '',
    };
  });
  results.s3 = structured;
  return structured;
}

export async function run(page) {
  await page.setViewportSize({ width: 430, height: 950 });
  await page.goto('https://31529052.r3.cpolar.cn/tomorrow.html');
  await page.waitForTimeout(3500);
  await loginIfNeeded(page);
  await scenario1_liveWidgets(page);
  await scenario2_taskCard(page);
  await scenario3_structured(page);
  return results;
}
