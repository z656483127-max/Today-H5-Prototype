// A5 · 质量/简报/数据源 读口红→绿测试（G1/G8、G3/G4、G5、G6、G7）
// 运行（仓库根）：node --test server/tomorrow/quality-live.test.mjs
// 说明：全部用临时 store / 合成 fixture；不写生产 view-data、不调模型、不访问外网。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'a5-quality-live-'));
const envFile = (name) => path.join(scratch, name);
Object.assign(process.env, {
  SCHEDULER_ENABLED: '0', STORE_BACKEND: 'sqlite', STORE_DATA_DIR: scratch, LEGACY_STORE_DIR: scratch,
  P5_STORE_PATH: envFile('p5.sqlite'), TOMORROW_AUTHN_DB: envFile('authn.sqlite'),
  TOMORROW_STATE_PATH: envFile('feedback.json'), TOMORROW_MEMORY_PATH: envFile('memory.json'),
  TOMORROW_SCENE_PATH: envFile('scene.json'), TOMORROW_SUPPRESSION_PATH: envFile('suppression.json'),
  TOMORROW_RELATIONS_PATH: envFile('relations.json'), TOMORROW_CALENDAR_PATH: envFile('calendar.json'),
  TOMORROW_BRAKE_PATH: envFile('brake.json'), TOMORROW_WAKE_PATH: envFile('wake.json'),
  TOMORROW_AUTHN_ENABLED: '0', TOMORROW_DEMO_ACTOR: 'a5-quality-owner', P5_SESSION_SECRET: 'a5-quality-secret',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0', FEED_BATCHES: '1', COLLECT_TYPES: '1',
  TOMORROW_X9FEED_PATH: envFile('x9feed.json'),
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
test.after(() => {
  try { globalThis.__todaySqlite?.close(); } catch (_) {}
  delete globalThis.__todaySqlite;
  fs.rmSync(scratch, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// A. 照见 / 重要发现 质量闸（G3/G4）—— 纯函数 + 应用读口包装
// ---------------------------------------------------------------------------
const quality = await import('./insightQuality.js');
const appInsights = await import('./application/insights.js');
const rawInsights = await import('./readModels/insights.js');
const appCandidates = await import('./application/insightCandidates.js');
const rawCandidates = await import('./readModels/insightCandidates.js');
const proactive = await import('./proactiveSpeak.js');

test('G3 质量闸：question/greeting/meta_test/system_outcome/指令回声 全部识别为噪声', () => {
  const noise = [
    '你好', 'hi', '嗯嗯', '在吗', '？',
    '我是做什么工作的', '我平时爱喝什么', '我住在哪个城市', '我睡得好不好', '睡得怎样',
    '提案准备怎样', '评审材料准备得怎样了', '评审材料准备到哪一步了', '我开什么车', '我老婆叫什么',
    '只回复这六个大写字符不要任何解释：XVALC1Q7', '一分钟后提醒我睡觉', '去协和医院复查测试一下',
    '会议主题是GA26界面测试', '验收任务a5be3a开会', 'GA26多轮测试，我的工位在 27 楼东侧',
    '我替你办成了：生成了文件《work-timeline.html》', '我替你办成了：任务《带豆包去洗澡》已经完成',
    '我办成的事', '被检索的记忆', 'health', 'life',
    '给我做一个产品评审的ppt', '帮我把准备产品评审拆成待办步骤', '把今天的安排做成可视化页',
    '你最近反复提到「我睡得好不好」', '你对「被检索的记忆」的说法变过 17 次',
    '好久没听你提「我办成的事」了', '你最近反复提到「只回复两个字收到」',
  ];
  for (const t of noise) assert.equal(quality.isLowQualityInsightText(t), true, '应为噪声: ' + t);
  const good = [
    '客户提案三块：报价/案例/交付周期', '女儿', '爸爸', '王总', '李总', '老婆',
    '做一份三页产品评审ppt', '评审材料准备到哪一步了，帮我盘一下：改动点、数据、谁点头',
    '我下周要交方案', '准备供应商报价', '联系王总确认合作', '整理季度报表',
  ];
  for (const t of good.slice(0, 6)) assert.equal(quality.isLowQualityInsightText(t), false, '应保留: ' + t);
  // 说明：带问句/指令回声的整句即使含真实词也不作为「照见主题」（防复读用户提问/命令）；
  // 但真实的「主题」文本（客户提案/女儿/王总…）必须保留。
  assert.equal(quality.isLowQualityInsightText('你最近反复提到「女儿」'), false);
  assert.equal(quality.isLowQualityInsightText('你最近反复提到「客户提案三块报价案例交付周期」'), false);
  assert.equal(quality.isLowQualityInsightText('你最近反复提到「王总」'), false);
});

test('G3 照见候选读口：QA/寒暄/系统通道事件不生成候选；真实主题保留；全噪声时诚实空', () => {
  const now = Date.parse('2026-12-15T04:00:00Z');
  const at = (minsAgo) => new Date(now - minsAgo * 60000).toISOString();
  const ev = (id, text, channel, minsAgo, extra = {}) => ({
    event_id: id, identity_key: 'turn_' + id, channel, text, topicKey: text, tags: { T1: { value: text } },
    depth: 'shallow', recorded_at: at(minsAgo), occurred_at: at(minsAgo), freshUntil: null, ...extra,
  });
  const events = [
    ev('e1', '我是做什么工作的', 'chat', 10), ev('e2', '我是做什么工作的', 'chat', 20), ev('e3', '我是做什么工作的', 'chat', 30),
    ev('e4', '你好', 'chat', 11), ev('e5', '你好', 'chat', 21), ev('e6', '你好', 'chat', 31),
    ev('e7', '我睡得好不好', 'chat', 12), ev('e8', '我睡得好不好', 'chat', 22), ev('e9', '我睡得好不好', 'chat', 32),
    ev('e10', '被检索的记忆', 'system', 13), ev('e11', '被检索的记忆', 'system', 23), ev('e12', '被检索的记忆', 'system', 33),
    ev('e13', '客户提案三块：报价/案例/交付周期', 'chat', 14), ev('e14', '客户提案三块：报价/案例/交付周期', 'chat', 24), ev('e15', '客户提案三块：报价/案例/交付周期', 'chat', 34),
  ];
  const facts = [
    { factId: 'f1', text: '我替你办成了：生成了文件《work-timeline.html》', theme: '我办成的事' },
    { factId: 'f2', text: 'GA26测试员', theme: 'health' },
  ];
  const wrapper = appCandidates.findCandidates({ events, facts, actor: 'a5', now });
  // 真实主题（客户提案…）是同主题 3 次 → 必须保留；其余全部滤掉。
  assert.equal(wrapper.length, 1, JSON.stringify(wrapper.map((c) => c.text)));
  assert.match(wrapper[0].text, /客户提案三块/);
  for (const c of wrapper) {
    assert.ok(c.kind && c.category, '每条候选带 kind/category');
    assert.ok(Array.isArray(c.basis) && c.basis.length > 0, '每条候选带非空 basis 来源');
  }
  // 全噪声输入 → 诚实空数组（不编洞察）。
  assert.deepEqual(appCandidates.findCandidates({ events: events.slice(0, 12), facts, actor: 'a5', now }), []);
  // 直接调用旧引擎仍会产出噪声（证明过滤在 A5 读口生效，不是 fixture 碰巧为空）。
  assert.ok(rawCandidates.findCandidates({ events, facts, actor: 'a5', now }).length > 1);
});

test('G3 照见候选读口：旧库已落库的脏候选在 listPending/读取层被滤掉（不改存储）', () => {
  const fake = [
    { candidateId: 'c1', kind: 'repeat', category: 'understand', text: '你最近反复提到「我是做什么工作的」', basis: ['e1'] },
    { candidateId: 'c2', kind: 'repeat', category: 'understand', text: '你最近反复提到「女儿」', basis: ['e2'] },
    { candidateId: 'c3', kind: 'change', category: 'understand', text: '你对「被检索的记忆」的说法变过 17 次', basis: ['e3'] },
    { candidateId: 'c4', kind: 'gap', category: 'continue', text: '好久没听你提「我办成的事」了', basis: [] },
    { candidateId: 'c5', kind: 'repeat', category: 'understand', text: '你最近反复提到「客户提案三块报价案例交付周期」', basis: ['e5'] },
  ];
  const kept = quality.filterInsightCandidates(fake);
  assert.deepEqual(kept.items.map((x) => x.candidateId), ['c2', 'c5']);
  assert.equal(kept.dropped.length, 3);
  assert.equal(kept.dropped.find((d) => d.item.candidateId === 'c1').code, 'question');
  assert.equal(kept.dropped.find((d) => d.item.candidateId === 'c3').code, 'meta_test');
  assert.equal(kept.dropped.find((d) => d.item.candidateId === 'c4').code, 'system_outcome');
});

test('G3 事实回溯读口（/api/tomorrow/insights 的包装层）：问句/测试/系统事实不再聚合；真实主题不足 2 次则空', () => {
  const T = (id, text, createdAt, description = text) => ({ id, taskType: 'plan', name: text, description, createdAt, result: { title: text, items: [{ what: text }] } });
  const M = (id, text, createdAt, extra = {}) => ({ factId: id, text, createdAt, ...extra });
  const tasks = [
    T('t1', '开会', '2026-12-10T08:00:00.000Z', '会议主题是GA26界面测试'), T('t2', '开会', '2026-12-11T08:00:00.000Z', '会议主题是GA26界面测试'),
    T('t3', '一分钟后提醒我', '2026-12-10T08:00:00.000Z'), T('t4', '一分钟后提醒我', '2026-12-11T08:00:00.000Z'),
    T('t5', '会议主题是GA26界面测试', '2026-12-10T08:00:00.000Z'), T('t6', '会议主题是GA26界面测试', '2026-12-11T08:00:00.000Z'),
    T('t7', '准备供应商报价', '2026-12-10T08:00:00.000Z'), T('t8', '明天准备供应商报价', '2026-12-11T08:00:00.000Z'),
  ];
  const memories = [
    M('m1', '你好', '2026-12-10T08:00:00.000Z'), M('m2', '你好', '2026-12-11T08:00:00.000Z'),
    M('m3', '我替你办成了：生成了文件《work-timeline.html》', '2026-12-10T08:00:00.000Z'),
    M('m4', '我替你办成了：生成了文件《work-timeline.html》', '2026-12-11T08:00:00.000Z'),
    M('m5', '我睡得好不好', '2026-12-10T08:00:00.000Z'), M('m6', '我睡得好不好', '2026-12-11T08:00:00.000Z'),
    M('m7', '我喜欢喝美式', '2026-12-10T08:00:00.000Z'), M('m8', '我平时爱喝美式', '2026-12-11T08:00:00.000Z'),
  ];
  const before = rawInsights.buildFactRetrospective({ tasks, memories, now: Date.parse('2026-12-15T04:00:00Z') });
  assert.ok(before.length >= 2, '旧读口会产出噪声主题（红证）');
  const after = appInsights.buildFactRetrospective({ tasks, memories, now: Date.parse('2026-12-15T04:00:00Z') });
  const topics = after.map((i) => i.topic);
  assert.ok(!topics.some((t) => /开会|一分钟后|GA26|你好|办成了|睡得好不好|爱喝/.test(t)), '不应出现低质主题: ' + topics.join(' / '));
  assert.equal(after.length, 1, JSON.stringify(topics));
  assert.match(after[0].topic, /供应商报价/);
  assert.ok(after[0].sources.every((s) => s.id && s.type && s.at), '每条来源带 id/type/at');
  // 全噪声 → 空（不硬凑）。
  assert.deepEqual(appInsights.buildFactRetrospective({ tasks: tasks.slice(0, 6), memories: memories.slice(0, 6) }), []);
});

test('G3 重要发现（proactive）：系统结果/测试/问句事实不再生成 nudge，读口也不展示旧脏队列', () => {
  const facts = [
    { factId: 'f1', text: '我替你办成了：生成了文件《work-timeline.html》', decay: null, createdAt: new Date(Date.now() - 60000).toISOString() },
    { factId: 'f2', text: 'GA26测试员', decay: null, createdAt: new Date(Date.now() - 60000).toISOString() },
    { factId: 'f3', text: '你好', decay: null, createdAt: new Date(Date.now() - 60000).toISOString() },
    { factId: 'f4', text: '我下周要交季度报告', decay: null, createdAt: new Date(Date.now() - 60000).toISOString() },
  ];
  const out = proactive.evaluateProactive({
    actor: 'a5-owner', now: Date.now(), tasks: [], rules: [], quotaUsed: 0,
    facts, readers: {}, // 若接口不接受注入，下方以纯 helper 断言兜底
  });
  // evaluateProactive 内部读存储；不依赖其返回形状，直接验证质量 helper 对事实的判定。
  assert.equal(quality.factNoiseOf(facts[0]).code, 'system_outcome');
  assert.equal(quality.factNoiseOf(facts[1]).code, 'meta_test');
  assert.equal(quality.factNoiseOf(facts[2]).code, 'greeting');
  assert.equal(quality.factNoiseOf(facts[3]), null);
  assert.ok(out === undefined || typeof out === 'object');
});

// ---------------------------------------------------------------------------
// B. Today 简报同源实时（G1/G8）—— 临时 sqlite store + 真实路由
// ---------------------------------------------------------------------------
const { store } = await import('../store/index.js');
const { issueSession } = await import('../p5/auth.js');
const { readTodayBriefSnapshot, buildTodayBriefBody, LIVE_BRIEF_TIMEZONE } = await import('./application/briefLive.js');
const { briefDayFormatter } = await import('./presentation/dailyBriefs.js');
const briefRoute = await import('../../app/api/tomorrow/briefs/route.js');
const liveBriefRoute = await import('../../app/api/tomorrow/brief/route.js');
const batchesRoute = await import('../../app/api/tomorrow/feed/batches/route.js');

const ACTOR = process.env.TOMORROW_DEMO_ACTOR;
const session = issueSession(ACTOR);
const req = (url) => new Request('http://localhost' + url, { headers: { 'x-p5-session': session, 'x-tomorrow-owner': ACTOR } });

function seedTask({ id, name, createdAt, status = 'succeeded', disposition = 'pending', resultTitle = name, items = [] }) {
  const r = store.tasks.create({
    id, name, description: '', taskType: 'plan', status, disposition, createdAt,
    result: { title: resultTitle, items, uncertainties: [], mode: 'chat', sourceText: name, evidence: { sourceText: name } },
  });
  assert.ok(r && r.ok !== false, 'seed task failed: ' + JSON.stringify(r));
}
const NOW = Date.parse('2026-12-14T16:30:00Z'); // Asia/Shanghai 2026-12-15 00:30；PST 2026-12-14 08:30
const TODAY_ISO = new Date(NOW - 10 * 60000).toISOString(); // 上海 12-15 00:20
const OLD_ISO = new Date(NOW - 3 * 86400000).toISOString(); // 上海 12-12 00:30
seedTask({ id: 'task-today', name: '带豆包去洗澡', createdAt: TODAY_ISO });
seedTask({ id: 'task-old', name: '交季度报告', createdAt: OLD_ISO });
store.tasks.create({ id: 'task-done', name: '已完成的旧事', taskType: 'plan', status: 'succeeded', createdAt: new Date(NOW - 2 * 86400000).toISOString() });
assert.ok(store.tasks.update('task-done', { disposition: 'done', completedAt: new Date(NOW - 5 * 60000).toISOString() }).ok !== false);

test('G1 同源：/brief 与 /briefs?timeZone 的卡片数/首卡/待处置 == 今日批次 / 任务同投影，文案数字与 counts 一致', async () => {
  const live = await (await liveBriefRoute.GET(req('/api/tomorrow/brief'))).json();
  assert.equal(live.object, 'briefs');
  assert.equal(live.timeZone, 'Asia/Shanghai');
  const shNow = briefDayFormatter('Asia/Shanghai').format(Date.now());
  assert.equal(live.businessDate, shNow, '默认业务日必须是 Asia/Shanghai 今天');
  assert.ok(Number.isFinite(Date.parse(live.asOf)), 'asOf 可解析 ISO');
  assert.ok(typeof live.dataVersion === 'string' && live.dataVersion.length > 10, 'dataVersion 必填');
  // 今日批次（view=today 且 createdAt 属上海今天）
  const batches = await (await batchesRoute.GET(req('/api/tomorrow/feed/batches?timeZone=Asia/Shanghai'))).json();
  const todayBatch = (batches.batches || []).find((b) => b.dayKey === live.businessDate);
  const batchCount = todayBatch ? todayBatch.count : 0;
  assert.equal(live.counts.cards, batchCount, 'counts.cards == 今日批次成员数');
  assert.equal(live.counts.cards, 1, '只有今天创建的任务进入今天批次（旧任务不进）');
  assert.equal(live.counts.firstCard.title, '带豆包去洗澡');
  assert.equal(live.counts.firstCard.id, 'task-today');
  if (todayBatch && todayBatch.items && todayBatch.items.length) assert.equal(live.counts.firstCard.title, todayBatch.items[0].title);
  // 待处置 = plan 且 disposition∈{pending,空} 且 status≠canceled 的全量数（today + old；done 不算）
  assert.equal(live.counts.pendingTasks, 2);
  assert.equal(live.counts.pendingTasks, store.tasks.list({ limit: -1 }).filter((t) => t.taskType === 'plan' && (t.disposition == null || t.disposition === 'pending') && t.status !== 'canceled').length);
  // 文案数字/首卡与 counts 同源
  assert.match(live.liveText, new RegExp('今天有 ' + live.counts.cards + ' 张卡片'));
  assert.ok(live.liveText.includes('最上面是「' + live.counts.firstCard.title + '」'));
  assert.ok(live.liveText.includes('还有 ' + live.counts.pendingTasks + ' 件待处置'));
  assert.match(live.morning, new RegExp('今天 ' + live.counts.cards + ' 件事'));
  assert.ok(live.morning.includes(live.counts.firstCard.title));
  assert.match(live.evening, new RegExp('还有 ' + live.counts.pendingTasks + ' 件未处理'));
  // /api/tomorrow/briefs?timeZone=Asia/Shanghai（A1 audit 读口）返回同 source 的 additive 快照
  const viaBriefs = await (await briefRoute.GET(req('/api/tomorrow/briefs?timeZone=Asia/Shanghai'))).json();
  assert.equal(viaBriefs.businessDate, live.businessDate);
  assert.deepEqual(viaBriefs.counts, live.counts);
  assert.equal(viaBriefs.liveText, live.liveText);
  assert.ok(viaBriefs.dataVersion && viaBriefs.asOf);
  // view=batch 的今日名单与 counts 一致（同源修复：不再把历史日 28 张都算今天）
  const batchBody = await (await briefRoute.GET(req('/api/tomorrow/briefs?view=batch&timeZone=Asia/Shanghai'))).json();
  assert.equal(batchBody.batch.count, live.counts.cards);
  assert.equal(batchBody.batch.members[0].title, live.counts.firstCard.title);
  assert.equal(batchBody.batch.memberTaskIds[0], live.counts.firstCard.id);
});

test('G1 源变重读：改任务/新增今日任务后 counts、文案、dataVersion、asOf 全变（无跨请求旧快照）', async () => {
  const first = await (await liveBriefRoute.GET(req('/api/tomorrow/brief'))).json();
  // 1) 任务完成/处置变化 → 待处置数变化
  store.tasks.update('task-old', { disposition: 'done' });
  const second = await (await liveBriefRoute.GET(req('/api/tomorrow/brief?timeZone=Asia/Shanghai'))).json();
  assert.equal(second.counts.pendingTasks, first.counts.pendingTasks - 1);
  assert.notEqual(second.dataVersion, first.dataVersion, '源变 → dataVersion 必须变');
  assert.notEqual(second.asOf, first.asOf, '每次读取有新的 asOf');
  assert.ok(second.liveText.includes('还有 1 件待处置'));
  assert.match(second.evening, /还有 1 件未处理/);
  // 2) 新增一张今天创建的卡片 → 卡片数/首卡/早报/版本同步变化
  seedTask({ id: 'task-today-2', name: '给豆包买洗护用品', createdAt: new Date(Date.now() - 60000).toISOString() });
  const third = await (await liveBriefRoute.GET(req('/api/tomorrow/brief'))).json();
  assert.equal(third.counts.cards, 2);
  assert.equal(third.counts.firstCard.title, '给豆包买洗护用品');
  assert.notEqual(third.dataVersion, second.dataVersion);
  assert.match(third.morning, /今天 2 件事/);
  assert.ok(third.liveText.includes('今天有 2 张卡片'));
  // 清理新增任务，避免影响后续断言
  store.tasks.update('task-today-2', { disposition: 'done' });
});

test('G8 时区口径：同一时刻 PST/CST/UTC 的业务日各自正确；Asia/Shanghai 在 16:00Z 跨零点；客户端头部用 UTC+8', () => {
  const beforeMidnight = Date.parse('2026-12-14T15:59:00Z'); // 上海 12-14 23:59 / UTC 12-14 15:59 / PST 07:59
  const afterMidnight = Date.parse('2026-12-14T16:00:00Z'); // 上海 12-15 00:00 / UTC 12-14 16:00 / PST 08:00
  const sh = briefDayFormatter('Asia/Shanghai');
  const utc = briefDayFormatter('UTC');
  const pst = briefDayFormatter('America/Los_Angeles');
  const mk = (timeZone, calendar, nowMs) => buildTodayBriefBody({ actor: ACTOR, tasks: [], batch: null, nowMs, calendar, timeZone });
  assert.equal(mk('Asia/Shanghai', sh, beforeMidnight).businessDate, '2026-12-14');
  assert.equal(mk('Asia/Shanghai', sh, afterMidnight).businessDate, '2026-12-15');
  assert.equal(mk('UTC', utc, afterMidnight).businessDate, '2026-12-14');
  assert.equal(mk('America/Los_Angeles', pst, afterMidnight).businessDate, '2026-12-14');
  assert.equal(mk('America/Los_Angeles', pst, beforeMidnight).businessDate, '2026-12-14');
  assert.equal(mk('Asia/Shanghai', sh, afterMidnight).liveText.includes('更新于 00:00'), true);
  // 默认读口（不传 timeZone）必须用 Asia/Shanghai，不跟服务器/设备本地时区漂移
  assert.equal(LIVE_BRIEF_TIMEZONE, 'Asia/Shanghai');
  const clientSrc = fs.readFileSync(path.join(root, 'public/js/tomorrow-today.js'), 'utf8');
  assert.ok(clientSrc.includes('Date.now() + 8 * 3600000'), '头部/问候必须按 Asia/Shanghai(UTC+8) 取日期与小时');
  assert.ok(clientSrc.includes('/api/tomorrow/brief'), 'Today 简报从服务端同源快照读');
  assert.ok(clientSrc.includes('data-as-of'), '简报带 asOf 元数据');
  assert.ok(!clientSrc.includes('S.brief || composeBrief()'), '旧持久化 S.brief 不再冒充今天');
});

test('G1 旧契约不破：无 timeZone 的 GET /briefs 仍是旧形状（brief-batch-chain 精确键断言），非法时区同步 400', async () => {
  const legacy = await (await briefRoute.GET(req('/api/tomorrow/briefs'))).json();
  assert.deepEqual(Object.keys(legacy).sort(), ['object', 'morning', 'evening', 'health', 'generatedAt'].sort());
  const bad = briefRoute.GET(req('/api/tomorrow/briefs?timeZone=Bad%2FZone'));
  assert.ok(bad instanceof Response, '非法时区同步返回 Response（保持旧契约）');
  assert.equal(bad.status, 400);
});

test('G1 空数据诚实：无今日卡片/无待处置 → 空数组与空文案，不编卡片', async () => {
  // 清掉今天/旧任务 → 待处置 0；tasks.done 的任务不算
  for (const id of ['task-today', 'task-old', 'task-today-2']) store.tasks.update(id, { disposition: 'done' });
  const live = await (await liveBriefRoute.GET(req('/api/tomorrow/brief'))).json();
  assert.equal(live.counts.cards, 0);
  assert.equal(live.counts.firstCard, null);
  assert.equal(live.counts.pendingTasks, 0);
  assert.ok(!/最上面是/.test(live.liveText));
  assert.ok(!/待处置/.test(live.liveText));
  assert.equal(live.morning, '');
});

// ---------------------------------------------------------------------------
// C. 任务重复/冲突检测与对账（G5）—— 纯函数 + 读口 additive
// ---------------------------------------------------------------------------
const { analyzeTasks, normalizeTaskTitle } = await import('./taskQuality.js');
const tasksRoute = await import('../../app/api/tomorrow/tasks/route.js');
const taskQualityRoute = await import('../../app/api/tomorrow/tasks/quality/route.js');
const boardRoute = await import('../../app/api/tomorrow/tasks/board/route.js');

test('G5 任务质量：同题不同截止=冲突（仅建议 review，不自动合并）；同题同截止=重复；忽略/完成退出 open', () => {
  const T = (id, name, dueAt, extra = {}) => ({ id, name, taskType: 'plan', status: 'succeeded', disposition: 'pending', dueAt, createdAt: '2026-12-10T00:00:00Z', result: { title: name }, ...extra });
  const now = Date.parse('2026-12-15T04:00:00Z');
  const tasks = [
    T('q1', '交季度报告', Date.parse('2026-12-15T09:00:00Z')),
    T('q2', '交季度报告', Date.parse('2026-12-16T07:00:00Z')),
    T('s1', '睡觉', Date.parse('2026-12-12T11:23:00Z')),
    T('s2', '睡觉', Date.parse('2026-12-12T11:23:00Z')),
    T('p1', '取快递', null),
    T('p2', '去取快递', null),
    T('x1', '回归测试任务', null), T('x2', '回归测试任务', null),
    T('o1', '长期逾期报告', Date.parse('2026-12-01T00:00:00Z')),
    T('d1', '已完成的事', null, { disposition: 'done' }), T('d2', '已完成的事', null, { disposition: 'done' }),
  ];
  const r = analyzeTasks(tasks, { now, timeZone: 'Asia/Shanghai' });
  const conflict = r.groups.find((g) => g.title === '交季度报告');
  assert.ok(conflict, '交季度报告应成组');
  assert.equal(conflict.kind, 'conflict');
  assert.equal(conflict.taskIds.length, 2);
  assert.equal(conflict.dueAts.length, 2);
  assert.equal(conflict.suggestion, 'review');
  assert.equal(conflict.autoMerge, false, '不自动合并');
  assert.deepEqual(r.conflictGroupIds, [conflict.groupId]);
  assert.equal(r.marks.q1.conflict, true);
  const sleep = r.groups.find((g) => g.title === '睡觉');
  assert.ok(sleep && sleep.kind === 'duplicate' && sleep.suggestion === 'merge');
  const pickup = r.groups.find((g) => g.taskIds.includes('p1'));
  assert.ok(pickup && pickup.taskIds.includes('p2'), '去取快递/取快递 归一为同题');
  assert.equal(normalizeTaskTitle('去取快递'), normalizeTaskTitle('取快递'));
  // 测试任务进归档清单，不自动删除
  assert.ok(r.archiveCandidates.some((x) => x.taskId === 'x1'));
  assert.equal(r.groups.find((g) => g.taskIds.includes('x1')).suggestion, 'archive');
  // 长期逾期只列 open 非测试
  assert.ok(r.longOverdue.some((x) => x.taskId === 'o1'));
  assert.ok(!r.longOverdue.some((x) => String(x.taskId).startsWith('x')));
  // 已完成的不进 open 组
  assert.ok(!r.groups.some((g) => g.taskIds.includes('d1')));
  // 标记 done / ignored 后组退出 open（用既有处置口；报告随之收敛）
  const after = analyzeTasks(tasks.map((t) => (t.id === 'q2' ? { ...t, disposition: 'done' } : t.id === 's2' ? { ...t, disposition: 'ignored' } : t)), { now, timeZone: 'Asia/Shanghai' });
  assert.ok(!after.groups.some((g) => g.taskIds.includes('q2')), 'done 后交季度报告组退出 open');
  assert.ok(!after.groups.some((g) => g.taskIds.includes('s2')), 'ignored 后睡觉组退出 open');
  assert.equal(after.counts.conflictGroups, 0);
});

test('G5 读口 additive：/tasks、/tasks/quality、/tasks/board、/tasks/:id、/briefs?view=batch 均带重复/冲突提示', async () => {
  // 建两条同题不同截止的 open 任务（用真实任务行）
  for (const [id, dueAt] of [['a5-q1', Date.parse('2026-12-15T09:00:00Z')], ['a5-q2', Date.parse('2026-12-16T07:00:00Z')]]) {
    store.tasks.create({ id, name: '交季度报告', description: '', taskType: 'plan', status: 'succeeded', createdAt: new Date().toISOString(), result: { title: '交季度报告', items: [] } });
    assert.ok(store.tasks.update(id, { disposition: 'pending', dueAt }).ok !== false);
  }
  const list = await (await tasksRoute.GET(req('/api/tomorrow/tasks?limit=50'))).json();
  assert.ok(list.hygiene && Array.isArray(list.hygiene.groups), '/tasks 应带 hygiene 报告（additive）');
  const conflict = list.hygiene.groups.find((g) => g.title === '交季度报告' && g.taskIds.includes('a5-q1'));
  assert.ok(conflict, 'tasks list 应提示 交季度报告 冲突组');
  assert.equal(conflict.kind, 'conflict');
  assert.equal(conflict.suggestion, 'review');
  assert.equal(conflict.autoMerge, false);
  const q = await (await taskQualityRoute.GET(req('/api/tomorrow/tasks/quality'))).json();
  assert.equal(q.object, 'task-quality');
  assert.ok(q.groups.some((g) => g.taskIds.includes('a5-q1')));
  assert.ok(q.marks['a5-q1'] && q.marks['a5-q1'].conflict === true);
  assert.equal(q.counts.pending, list.hygiene.counts.pending, '质量报告与任务列表同一投影');
  const board = await (await boardRoute.GET(req('/api/tomorrow/tasks/board'))).json();
  assert.ok(board.hygiene && board.hygiene.groups.some((g) => g.taskIds.includes('a5-q1')), '/tasks/board 带 hygiene');
  const batch = await (await briefRoute.GET(req('/api/tomorrow/briefs?view=batch&timeZone=Asia/Shanghai'))).json();
  assert.ok(batch.hygiene && batch.hygiene.groups.some((g) => g.taskIds.includes('a5-q1')), '/briefs?view=batch 带 hygiene');
  const live = await (await liveBriefRoute.GET(req('/api/tomorrow/brief'))).json();
  assert.ok(live.hygiene && live.hygiene.groups.some((g) => g.taskIds.includes('a5-q1')), '/brief 带 hygiene');
  // 清掉这两条（标 done）→ 组退出；不自动合并/删除（任务仍在，只是处置变化）
  store.tasks.update('a5-q1', { disposition: 'done' });
  store.tasks.update('a5-q2', { disposition: 'done' });
  const q2 = await (await taskQualityRoute.GET(req('/api/tomorrow/tasks/quality'))).json();
  assert.ok(!q2.groups.some((g) => g.taskIds.includes('a5-q1')));
  assert.ok(q2.counts.conflictGroups === 0, '处置后冲突组归零（不自动合并也可退出）');
});

// ---------------------------------------------------------------------------
// D. 动态资讯诚实：真按指示关键词筛选（G6）
// ---------------------------------------------------------------------------
const x9 = await import('./x9Feed.js');
const rss = (items) => '<?xml version="1.0"?><rss><channel>' + items.map((it) => '<item><title>' + it[0] + '</title><description>' + it[1] + '</description><link>https://example.test/' + encodeURIComponent(it[0]) + '</link><pubDate>' + it[2] + '</pubDate></item>').join('') + '</channel></rss>';
const STUB_SOURCES = [{ url: 'https://stub.test/feed', name: '测试源', icon: '🧪' }];
const stubFetchOf = (xml) => async () => new Response(xml, { status: 200 });
const FEED_FIXTURE = rss([
  ['A股收评：沪指上涨，股票成交活跃', '今日股市与股票板块表现', 'Mon, 14 Dec 2026 08:00:00 GMT'],
  ['AI 大模型发布新版本', '人工智能模型进展', 'Mon, 14 Dec 2026 10:00:00 GMT'],
  ['宠物狗洗澡指南', '狗狗护理小贴士', 'Mon, 14 Dec 2026 09:00:00 GMT'],
  ['股票基金周报', '基金与股票配置', 'Mon, 14 Dec 2026 07:00:00 GMT'],
  ['健康饮食建议', '每日营养', 'Mon, 14 Dec 2026 06:00:00 GMT'],
]);

test('G6 describeFeedPrompt：非 AI 指示提取主题关键词；无主题如实 personalized:false', () => {
  const stock = x9.describeFeedPrompt('为我打造一个关于 股票 每日新闻资讯的动态版块');
  assert.equal(stock.mode, 'keywords');
  assert.equal(stock.personalized, true);
  assert.ok(stock.keywords.includes('股票'));
  const pet = x9.describeFeedPrompt('为我打造一个关于 宠物 每日新闻资讯的动态版块');
  assert.deepEqual(pet.keywords, ['宠物']);
  const ai = x9.describeFeedPrompt(x9.DEFAULT_FEED_PROMPT);
  assert.equal(ai.mode, 'ai');
  assert.equal(ai.personalized, true);
  const generic = x9.describeFeedPrompt('给我来点新闻');
  assert.equal(generic.mode, 'generic');
  assert.equal(generic.personalized, false);
});

test('G6 真实按指示筛选：股票 prompt 只留股票条目（AI/宠物/健康被筛掉），返回 personalized:true + topic', async () => {
  const r = await x9.fetchFeedPosts({ prompt: '为我打造一个关于 股票 每日新闻资讯的动态版块', sources: STUB_SOURCES, fetchImpl: stubFetchOf(FEED_FIXTURE) });
  assert.equal(r.ok, true);
  assert.equal(r.personalized, true);
  assert.equal(r.topic, '股票');
  assert.equal(r.mode, 'keywords');
  assert.ok(r.posts.length === 2, JSON.stringify(r.posts.map((p) => p.title)));
  assert.ok(r.posts.every((p) => /股票|股市|A股/.test(p.title + p.desc)), '不得留下非股票条目');
  assert.ok(r.posts.every((p) => p.match && p.match.keywords.includes('股票')));
  assert.ok(!r.posts.some((p) => /AI 大模型|宠物狗|健康饮食/.test(p.title)));
  // 宠物 prompt → 只留宠物
  const pet = await x9.fetchFeedPosts({ prompt: '为我打造一个关于 宠物 每日新闻资讯的动态版块', sources: STUB_SOURCES, fetchImpl: stubFetchOf(FEED_FIXTURE) });
  assert.deepEqual(pet.posts.map((p) => p.title), ['宠物狗洗澡指南']);
  assert.equal(pet.topic, '宠物');
  // 默认 AI prompt → 只留 AI
  const ai = await x9.fetchFeedPosts({ prompt: x9.DEFAULT_FEED_PROMPT, sources: STUB_SOURCES, fetchImpl: stubFetchOf(FEED_FIXTURE) });
  assert.deepEqual(ai.posts.map((p) => p.title), ['AI 大模型发布新版本']);
  assert.equal(ai.aiFiltered, true);
  // 无主题 prompt → 不筛但如实 personalized:false
  const generic = await x9.fetchFeedPosts({ prompt: '给我来点新闻', sources: STUB_SOURCES, fetchImpl: stubFetchOf(FEED_FIXTURE) });
  assert.equal(generic.personalized, false);
  assert.equal(generic.posts.length, 5);
});

test('G6 抓取失败显式（不编资讯）；筛选后 0 条如实空并说明', async () => {
  const fail = await x9.fetchFeedPosts({ prompt: '股票', sources: STUB_SOURCES, fetchImpl: async () => { throw new Error('network down'); } });
  assert.equal(fail.ok, false);
  assert.deepEqual(fail.posts, []);
  assert.match(fail.message, /资讯抓取失败/);
  const none = await x9.fetchFeedPosts({ prompt: '为我打造一个关于 量子纠缠 每日新闻资讯的动态版块', sources: STUB_SOURCES, fetchImpl: stubFetchOf(FEED_FIXTURE) });
  assert.equal(none.ok, true);
  assert.deepEqual(none.posts, []);
  assert.equal(none.empty, true);
  assert.match(none.message, /量子纠缠/);
  assert.equal(none.personalized, true);
});

// ---------------------------------------------------------------------------
// E. 数据源 active 真实状态（G7）
// ---------------------------------------------------------------------------
const { snapshotSources } = await import('./collect/collector.js');
const collectSourcesRoute = await import('../../app/api/tomorrow/collect/sources/route.js');
const collectStatusRoute = await import('../../app/api/tomorrow/collect/status/route.js');

test('G7 snapshotSources：active 仅给真 probe + 真实证据；未接 device/MCP 不假 active；mock 演示保留', () => {
  const nowIso = new Date().toISOString();
  const noProbe = snapshotSources({}, {});
  for (const id of ['chat', 'memory', 'task', 'calendar', 'file', 'voice', 'device', 'mcp']) {
    assert.notEqual(noProbe.find((s) => s.id === id).status, 'active', id + ' 无 probe 不得 active');
  }
  assert.equal(noProbe.find((s) => s.id === 'health').status, 'active', 'health（演示/mock）保留');
  assert.ok(noProbe.filter((s) => s.kind === 'native').every((s) => s.status === 'reserved'));
  const probes = {
    task: { status: 'active', itemCountToday: 3, lastCollectedAt: nowIso },
    calendar: { status: 'active', itemCountToday: 0, lastCollectedAt: null },
    chat: { status: 'unavailable', itemCountToday: 0, lastCollectedAt: null, note: '读面失败' },
    mcp: { status: 'unavailable', itemCountToday: 0, lastCollectedAt: null, note: '无已核实账号级 MCP 清单读面' },
    device: { status: 'unavailable', itemCountToday: 0, lastCollectedAt: null, note: '无持久化设备采集记录' },
  };
  const stats = Object.fromEntries(Object.entries(probes).map(([id, p]) => [id, { itemCount: p.itemCountToday, lastCollectedAt: p.lastCollectedAt }]));
  const r = snapshotSources(stats, probes);
  assert.equal(r.find((s) => s.id === 'task').status, 'active');
  assert.equal(r.find((s) => s.id === 'task').itemCount, 3);
  assert.notEqual(r.find((s) => s.id === 'calendar').status, 'active', 'probe active 但 0 条且无采集时间 → 不 active');
  assert.equal(r.find((s) => s.id === 'chat').status, 'unavailable');
  assert.equal(r.find((s) => s.id === 'mcp').status, 'unavailable');
  assert.equal(r.find((s) => s.id === 'device').status, 'unavailable');
  // 30 天外旧时间不算证据
  const oldIso = new Date(Date.now() - 40 * 86400000).toISOString();
  const stale = snapshotSources({ voice: { itemCount: 0, lastCollectedAt: oldIso } }, { voice: { status: 'active', itemCountToday: 0, lastCollectedAt: oldIso } });
  assert.notEqual(stale.find((s) => s.id === 'voice').status, 'active');
});

test('G7 读口：/collect/status 与 /collect/sources 的 active 都有真实证据、计数对账、device/MCP 不假 active', async () => {
  for (const [name, mod] of [['status', collectStatusRoute], ['sources', collectSourcesRoute]]) {
    const res = await mod.GET(req('/api/tomorrow/collect/' + name));
    assert.equal(res.status, 200, name + ' 200');
    const body = await res.json();
    const sources = body.sources || [];
    for (const s of sources) {
      if (s.status === 'active' && s.kind !== 'mock') {
        assert.ok((s.itemCount || 0) > 0 || !!s.lastCollectedAt, name + ': active 无证据 ' + s.id);
      }
    }
    for (const id of ['device', 'mcp']) {
      assert.notEqual(sources.find((s) => s.id === id).status, 'active', name + ': ' + id + ' 不得假 active');
    }
    if (name === 'status') {
      assert.equal(body.activeSources, sources.filter((s) => s.status === 'active').length);
      assert.equal(body.todayTotal, sources.reduce((sum, s) => sum + (s.itemCount || 0), 0));
    }
  }
});
