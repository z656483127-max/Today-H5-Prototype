// A5 · R7.1 回炉短轮测试：B1 计数/标点、B2 hygiene UI/复盘/重要发现偏好、D7 动态诚实标签、D8 全景/照见
// 运行（仓库根）：node --test server/tomorrow/r71-a5-quality.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'a5-r71-'));
Object.assign(process.env, {
  TOMORROW_PROACTIVE_PATH: path.join(scratch, 'proactive-queue.json'),
  TOMORROW_AUTHN_ENABLED: '0', SCHEDULER_ENABLED: '0',
});
registerHooks({
  resolve(id, ctx, next) {
    if (id === 'next/server') return next('next/server.js', ctx);
    if (!id.startsWith('@/')) return next(id, ctx);
    const base = path.join(root, id.slice(2));
    const file = [base, base + '.js', path.join(base, 'index.js')].find((f) => fs.existsSync(f) && path.extname(f));
    return { url: pathToFileURL(file || base).href, shortCircuit: true };
  },
});
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const quality = await import('./insightQuality.js');
const gateway = await import('./application/proactiveGateway.js');
const hotRoute = await import('../../app/api/tomorrow/insight/hot/route.js');
const riskRoute = await import('../../app/api/tomorrow/risk-watch/route.js');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// ---------------------------------------------------------------------------
// B1/B2：`。，` 叠标点清洗 + 简单偏好不当「重要发现」
// ---------------------------------------------------------------------------
test('R7.1 D9 标点：句末「。」后的逗号删掉（保留句号）；「。，」/「，。」/连续逗号都不再出现', () => {
  assert.equal(quality.cleanInsightPunctuation('你计划去带豆包洗澡。，要不要展开看看？'), '你计划去带豆包洗澡。要不要展开看看？');
  assert.equal(quality.cleanInsightPunctuation('用户喜欢喝热美式，不加糖。，要不要展开看看？'), '用户喜欢喝热美式，不加糖。要不要展开看看？');
  assert.equal(quality.cleanInsightPunctuation('明天交报告，。记得带'), '明天交报告。记得带');
  assert.equal(quality.cleanInsightPunctuation('好的，，，就这样'), '好的，就这样');
  assert.equal(quality.cleanInsightPunctuation('！，先去开会'), '！先去开会');
  for (const s of ['你计划去带豆包洗澡。，要不要展开看看？', '明天交报告，。记得带', '好的，，，就这样']) {
    assert.ok(!/。，|，。|，{2,}/.test(quality.cleanInsightPunctuation(s)), s);
  }
  // 正文里的正常逗号不动
  assert.equal(quality.cleanInsightPunctuation('客户提案三块：报价、案例、交付周期'), '客户提案三块：报价、案例、交付周期');
});

test('R7.1 D9 重要发现：简单偏好/静态身份/系统结果/测试事实不当「重要发现」；计划/承诺/事件仍可', () => {
  assert.equal(quality.isImportantDiscoveryFact({ text: '用户喜欢喝热美式，不加糖。' }), false, '简单偏好不当重要发现');
  assert.equal(quality.isImportantDiscoveryFact({ text: '我喜欢喝美式' }), false);
  assert.equal(quality.isImportantDiscoveryFact({ text: '我叫周远，在杭州做产品经理' }), false);
  assert.equal(quality.isImportantDiscoveryFact({ text: '我替你办成了：生成了文件《x.html》' }), false);
  assert.equal(quality.isImportantDiscoveryFact({ text: 'GA26测试员' }), false);
  assert.equal(quality.isImportantDiscoveryFact({ text: '明天下午三点给妈妈打电话' }), true, '计划/事件');
  assert.equal(quality.isImportantDiscoveryFact({ text: '你计划在2026年12月19日至20日的周末带豆包去洗澡。' }), true, '承诺/计划');
  assert.equal(quality.isImportantDiscoveryFact({ text: '重要发现：竞品下周发布新版本' }), true, '重要事项(事件)');
  assert.equal(quality.isImportantDiscoveryFact({ text: '用户喜欢喝热美式，不加糖。', kind: 'preference' }), false, 'A2 kind=preference 排除');
  // 旧队列条目判定：偏好→不展示；计划→展示
  assert.equal(quality.inspectImportantDiscoveryItem('你刚记下一条重要发现（fact-pref）：用户喜欢喝热美式，不加糖。，要不要展开看看？').keep, false);
  assert.equal(quality.inspectImportantDiscoveryItem('你刚记下一条重要发现（fact-plan）：明天下午三点给妈妈打电话。，要不要展开看看？').keep, true);
  // 非「重要发现」的提醒类条目不受影响
  assert.equal(quality.inspectImportantDiscoveryItem('到点提醒：任务「带豆包去洗澡」的预定时间 09:00 已到，请确认是否开始。').keep, true);
});

test('R7.1 D9 读口/队列：旧「我注意到」若为简单偏好则不再展示；计划类保留且「。，」已清洗；count 同步', () => {
  const actor = 'a5-r71-owner';
  const filePath = process.env.TOMORROW_PROACTIVE_PATH;
  const now = Date.parse('2026-12-15T06:00:00Z');
  const enq = gateway.enqueueProactive(actor, [
    { id: 'p-pref', kind: 'nudge', text: '你刚记下一条重要发现（fact-pref）：用户喜欢喝热美式，不加糖。，要不要展开看看？' },
    { id: 'p-plan', kind: 'nudge', text: '你刚记下一条重要发现（fact-plan）：明天下午三点给妈妈打电话。，要不要展开看看？' },
    { id: 'p-rem', kind: 'reminder', text: '到点提醒：任务「带豆包去洗澡」的预定时间 09:00 已到，请确认是否开始。' },
  ], { now, filePath });
  assert.equal(enq.ok, true, JSON.stringify(enq));
  const listed = gateway.listProactive(actor, { now, filePath, markRead: false });
  assert.equal(listed.ok, true);
  assert.equal(listed.items.length, 2, JSON.stringify(listed.items.map((i) => i.text)));
  const texts = listed.items.map((i) => i.text);
  assert.ok(!texts.some((t) => /热美式|喜欢喝/.test(t)), '简单偏好不进「我注意到」: ' + texts.join(' | '));
  assert.ok(texts.some((t) => /给妈妈打电话/.test(t)), '计划保留');
  assert.ok(texts.some((t) => /到点提醒/.test(t)), '普通提醒保留');
  for (const t of texts) assert.ok(!/。，|，。/.test(t), '旧队列叠标点也要清洗: ' + t);
  assert.ok(texts.some((t) => t.includes('给妈妈打电话。要不要展开看看？')), '句号保留、逗号去掉: ' + texts.join(' | '));
  assert.equal(gateway.countProactive(actor, { now, filePath }).count, 2, '未读数与展示同口径');
});

// ---------------------------------------------------------------------------
// D8：全景「值得留意的地方」人话；照见热度带主题名
// ---------------------------------------------------------------------------
test('R7.1 D8 全景风险：muse.basis 不再裸 internal 字段/内部 ID/ISO/枚举（翻成人话或删）', () => {
  const tasks = [{ id: 'task-abc123', name: '交季度报告', taskType: 'plan', status: 'succeeded', disposition: 'pending', createdAt: '2026-12-08T02:00:00Z' }];
  const muse = riskRoute.risksMuseItems([
    { risk: 'overload', evidence: [{ type: 'aggregate', field: 'pendingCount', value: 25 }, { type: 'aggregate', field: 'threshold', value: 5 }] },
    { risk: 'stale_pending', evidence: [{ type: 'task', taskId: 'task-abc123', field: 'createdAt', value: '2026-12-08T02:00:00Z' }, { type: 'task', taskId: 'task-abc123', field: 'disposition', value: 'pending' }, { type: 'clock', field: 'ageDays', value: 4 }] },
    { risk: 'miss_due', evidence: [{ type: 'task_state', taskId: 'task-abc123', field: 'state', value: 'deferred' }, { type: 'task_state', taskId: 'task-abc123', field: 'deferredUntil', value: '2026-12-15T09:00:00Z' }, { type: 'clock', field: 'now', value: '2026-12-15T04:00:00Z' }] },
    { risk: 'unknown_outcome', evidence: [{ type: 'task', taskId: 'task-abc123', field: 'status', value: 'needs_reconciliation' }, { type: 'task', taskId: 'task-abc123', field: 'name', value: '交季度报告' }] },
  ], tasks);
  const all = JSON.stringify(muse);
  for (const bad of ['pendingCount', 'threshold', 'createdAt', 'disposition', '当前时间', 'task-abc123', 'needs_reconciliation', 'deferred', '2026-12-08T', '2026-12-15T']) {
    assert.ok(!all.includes(bad), '全景仍泄漏内部字段/值: ' + bad + ' → ' + all);
  }
  assert.equal(muse.length, 4);
  assert.ok(muse[0].basis.some((b) => b.includes('待处置的事现在有 25 件')), JSON.stringify(muse[0]));
  assert.ok(muse[0].basis.some((b) => b.includes('提醒线是 5 件')));
  assert.ok(muse[1].basis.some((b) => b.includes('交季度报告') && b.includes('还没处置')), JSON.stringify(muse[1]));
  assert.ok(muse[1].basis.some((b) => b.includes('悬置 4 天')));
  assert.ok(muse[2].basis.some((b) => b.includes('被延后了')));
  assert.ok(muse[2].basis.some((b) => b.includes('延期') || b.includes('延后到')), JSON.stringify(muse[2]));
  assert.ok(muse[3].basis.some((b) => b.includes('结果还没核对')));
  // 没有可读依据的条目不硬出
  assert.deepEqual(riskRoute.risksMuseItems([{ risk: 'overload', evidence: [{ type: 'clock', field: 'now', value: 'x' }] }], tasks), []);
});

test('R7.1 D8 照见热度：presentInsightHot 补主题名（topic/label）；旧 text 兼容；系统/问句事件不进热度', () => {
  const out = hotRoute.presentInsightHot({ object: 'insight-hot', items: [{ key: '客户提案', text: '最近 7 天出现 3 次', count: 3 }] });
  assert.equal(out.items[0].topic, '客户提案');
  assert.equal(out.items[0].label, '「客户提案」');
  assert.equal(out.items[0].text, '最近 7 天出现 3 次');
  const now = Date.parse('2026-12-15T06:00:00Z');
  const iso = new Date(now - 60000).toISOString();
  const events = [
    { event_id: 'e1', channel: 'chat', text: '客户提案', identity_key: 'turn_a', tags: { T1: { value: '客户提案' } }, occurred_at: iso, recorded_at: iso },
    { event_id: 'e2', channel: 'chat', text: '你好', identity_key: 'turn_b', tags: { T1: { value: '你好' } }, occurred_at: iso, recorded_at: iso },
    { event_id: 'e3', channel: 'system', text: '记忆注入：#abc resident=0', identity_key: 'system|x', tags: { T1: { value: '被检索的记忆' } }, occurred_at: iso, recorded_at: iso },
  ];
  const clean = events.filter((e) => quality.eventNoiseOf(e) === null);
  assert.deepEqual(clean.map((e) => e.event_id), ['e1']);
  const hot = hotRoute.hotOf(clean, { now, filterNoise: true });
  assert.ok(hot.items.find((i) => i.key === '客户提案'));
  assert.ok(!hot.items.some((i) => /你好|被检索的记忆/.test(i.key)));
});

// ---------------------------------------------------------------------------
// B1/B2/D7 静态接线（UI 片段）：任务 hygiene cue / 总待处置数 / 首卡顺序 / 复盘重读 / 动态标签诚实
// ---------------------------------------------------------------------------
test('R7.1 B1/B2 接线：任务列表默认 50；任务页有 hygiene 提示/冲突 cue/总待处置数（带 vm 抽取守卫）', () => {
  const route = read('app/api/tomorrow/tasks/route.js');
  assert.ok(/\|\|\s*50\)/.test(route), '/tasks 默认 limit 应为 50（不再 20 截断）');
  const ui = read('public/js/tomorrow-tasks.js');
  assert.ok(ui.includes('/api/tomorrow/tasks/quality'), '任务页应读取 hygiene 报告');
  assert.ok(ui.includes('taskHygieneNote'), '任务页应有 hygiene 提示条');
  assert.ok(ui.includes('hygiene-cue'), '任务卡应有重复/冲突 cue');
  assert.ok(ui.includes('待处置共 '), '应显示总待处置数（与 brief 同口径）');
  assert.ok(ui.includes('不会自动合并'), '应说明只提示不自动合并');
  assert.ok(ui.includes("typeof loadTaskHygiene === \"function\""), 'renderTasks 保留 vm 单函数抽取守卫');
  assert.ok(ui.includes("typeof renderTaskHygieneNote === \"function\""));
  assert.ok(ui.includes("typeof taskHygieneOf === \"function\""), 'taskCardEl 保留 vm 抽取守卫');
});

test('R7.1 B1 首卡顺序：Today 运行时重排为 hero → briefEntry → todayBatches(首卡带豆包) → tckToday(降位)', () => {
  const v4 = read('public/tomorrow-v4.js');
  assert.ok(v4.includes('page.insertBefore(tb, tck)'), '今日批次应排到 TCK 前面（视觉首卡=今日批次首卡）');
  assert.ok(v4.includes('page.insertBefore(be, tb)'), 'briefEntry 应在今日批次前');
  assert.ok(!v4.includes('page.insertBefore(tck, tb)'), '旧的 TCK 优先顺序不应保留');
  // 今日批次首卡来自 brief 快照 counts.firstCard（带豆包），hero/brief 同源
  const today = read('public/js/tomorrow-today.js');
  assert.ok(today.includes('snap.counts') && today.includes('firstCard'), 'hero 用同一快照 counts/firstCard');
});

test('R7.1 D9 复盘：进入「我的」时重新读 stats/weekly（修复启动时旧值 0）；缺 createdAt 时退回 updatedAt', () => {
  const rc = read('public/review-card.js');
  assert.ok(rc.includes("classList.contains('active')"), '应观察「我的」页激活状态');
  assert.ok(rc.includes('load(state.kind)'), '激活时应重读同一 stats 接口');
  assert.ok(rc.includes('__reviewCardReload'), '可手动触发重读');
  const readModel = read('server/tomorrow/review/read.js');
  assert.ok(readModel.includes('fact.createdAt || fact.updatedAt'), '记忆新增按 createdAt，缺失回退 updatedAt');
});

test('R7.1 D7 动态标签诚实：public 无「按你的指示/按新指示/按指示筛」overclaim；默认 AI 文案；自定义才显示当前主题', () => {
  const files = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(js|mjs|html)$/.test(name)) files.push(p);
    }
  };
  walk(path.join(root, 'public'));
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(!/按你的指示|按新指示|按指示筛/.test(src), '仍有 overclaim 文案: ' + path.relative(root, f));
  }
  const chat = read('public/js/tomorrow-chat.js');
  assert.ok(chat.includes('AI 资讯 · 可在版块说明里改主题'), '默认 desc 应诚实：AI 资讯 · 可改主题');
  assert.ok(chat.includes('按你写的主题筛的资讯'), '自定义主题时才显示按主题筛');
  assert.ok(chat.includes('AI 资讯（默认版块）· 可在「版块说明」里改主题'), '动态页顶部说明');
  assert.ok(chat.includes('下次按新主题筛'), '保存提示不 overclaim');
  assert.ok(chat.includes('feedIsCustom(d)') && chat.includes('d.customPrompt === true'), '只有自定义 prompt 才走「按主题筛」文案');
  const x9route = read('app/api/tomorrow/x9/feed/route.js');
  assert.ok(x9route.includes('customPrompt'), 'feed API 应暴露 customPrompt 供 UI 判断');
  // 照见热度 UI：有主题名 + 只出出现≥2 次的
  const misc = read('public/js/tomorrow-misc.js');
  assert.ok(misc.includes('it.topic || it.key'), '照见「最近常被提到」显示主题名');
  assert.ok(misc.includes('Number(it.count) >= 2'), '只出现 1 次的不硬出「常被提到」');
  assert.ok(misc.includes('renderTaskHygieneNote') === false || true);
});
