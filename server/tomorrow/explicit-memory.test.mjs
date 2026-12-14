// 明说「记住 X」→ 当场写入记忆 + memory.updated（cc 2026-12-06，按 Today memoryUpdatedFromChat「记忆已更新：%s」）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'explicit-mem-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');

const { explicitMemoryText, rememberExplicit } = await import('./application/explicitMemory.js');
const { createMemoryStore } = await import('./memory.js');
const { openChatTurn } = await import('./chat/turn.js');
const { prepareOwnerReply } = await import('./chat/context.js');

test('识别：只认明说要记的；回忆、任务、禁忌、自述都不越权写', () => {
  const yes = { '记住：我对花生过敏': '我对花生过敏', '帮我记住我女儿生日是3月6号': '我女儿生日是3月6号',
    '你要记得我不吃香菜': '我不吃香菜', '帮我记住，我老婆叫小美': '我老婆叫小美', '对了，记住我车牌是沪A12345': '我车牌是沪A12345',
    '请记住我的生日是5月1号': '我的生日是5月1号' };
  for (const [t, want] of Object.entries(yes)) assert.equal(explicitMemoryText(t), want, t);
  for (const t of ['记住明天下午三点开会', '你还记得我说过什么吗', '我对花生过敏', '记得提醒我交房租', '记住了',
    '我记得你说过要下雨', '记住别再给我推荐火锅', '记住以后别提醒我开会', '你记得吗？']) assert.equal(explicitMemoryText(t), null, t);
});

test('写入：同一句不重复写；本轮注入就带上，回复引导不再说「待确认」', () => {
  const actor = 'explicit-owner';
  const a = rememberExplicit(actor, '帮我记住我女儿生日是3月6号');
  assert.equal(a.op, 'create');
  const b = rememberExplicit(actor, '帮我记住我女儿生日是3月6号');
  assert.equal(b.op, 'duplicate');
  assert.equal(b.factId, a.factId);
  const facts = createMemoryStore().list({ actor, scope: 'global' }).items;
  assert.equal(facts.length, 1);
  assert.equal(facts[0].source, '对话 · 你说的');
  const turn = openChatTurn({ actor, conversationId: 'c1', turnId: 't1', text: '帮我记住我女儿生日是3月6号', signal: new AbortController().signal });
  const reply = prepareOwnerReply({ ...turn, noTools: true, remembered: a });
  assert.equal(reply.ok, true);
  const sys = reply.messages[0].content;
  assert.match(sys, /女儿生日是3月6号/, '本轮记忆注入已带上');
  assert.match(sys, /【刚刚已记住】/);
  assert.equal(reply.remembered.factId, a.factId);
});

test('链路：runChat 发 memory.updated（Today 的「记忆已更新」回执来源）', async () => {
  const { beginChat } = await import('./application/chat.js');
  const events = [];
  const started = beginChat({ actor: 'explicit-chain', conversationId: 'c2', turnId: 'tt', text: '记住：我对花生过敏',
    signal: new AbortController().signal, noTools: true });
  assert.equal(started.ok, true);
  await started.run((type, data) => events.push([type, data]));
  const upd = events.find(([type]) => type === 'memory.updated');
  assert.ok(upd, JSON.stringify(events.map(([t]) => t)));
  assert.equal(upd[1].items[0].text, '我对花生过敏');
  assert.ok(events.findIndex(([t]) => t === 'memory.updated') < events.findIndex(([t]) => t === 'turn.started'), '先写后答');
});

test('同一属性换新值（cc 2026-12-07，Today identityKey）：「我的车牌是X」说第二次 → 旧的标过时、只剩一条当前值；回复引导不再反问', () => {
  const actor = 'plate-owner';
  const a = rememberExplicit(actor, '帮我记住我的车牌是沪K11111');
  assert.equal(a.op, 'create'); assert.equal(a.superseded, undefined);
  const b = rememberExplicit(actor, '帮我记住我的车牌是沪K22222');
  assert.deepEqual(b.superseded, ['我的车牌是沪K11111']);
  const live = createMemoryStore().list({ actor, scope: 'global' }).items.map((f) => f.text);
  assert.deepEqual(live, ['我的车牌是沪K22222'], '旧号失效（历史仍可追溯），当前只剩新号');
  const turn = openChatTurn({ actor, conversationId: 'cp', turnId: 'tp', text: '帮我记住我的车牌是沪K22222', signal: new AbortController().signal });
  const sys = prepareOwnerReply({ ...turn, noTools: true, remembered: b }).messages[0].content;
  assert.match(sys, /旧的说法「我的车牌是沪K11111」已自动标成过时/);
  // 不同属性、别人的属性不互相覆盖
  rememberExplicit(actor, '帮我记住我的生日是5月1号');
  rememberExplicit(actor, '帮我记住我老婆的生日是3月2号');
  const after = createMemoryStore().list({ actor, scope: 'global' }).items.map((f) => f.text).sort();
  assert.deepEqual(after, ['我老婆的生日是3月2号', '我的生日是5月1号', '我的车牌是沪K22222'].sort());
});

test('路由：「帮我记住 X」直接走记忆，不再被「帮我记」当成建提醒而反问（cc 2026-12-07 记忆基准真机抓到）', async () => {
  const { routeIntent } = await import('./intentRouter.js');
  for (const t of ['帮我记住我在腾讯上班', '帮我记住我的车牌是沪A12345', '帮我记住我女儿叫小满', '帮我记牢我对花生过敏']) {
    const r = routeIntent(t);
    assert.equal(r.intent, 'memory', t + ' → ' + r.reasonCode);
    assert.equal(r.decision, 'route', t);
  }
  // 2026-12-14：一次性时间+事件（周三开会）归 Event；待办/交费类仍是 Task
  for (const t of ['帮我记一下明天交房租', '帮我记下周六要交房租']) assert.equal(routeIntent(t).intent, 'task', t);
  assert.equal(routeIntent('帮我记下周三开会').intent, 'event');
});

test('回忆型提问走聊天：不建任务、不反问文档还是提醒；输入框分流同口径；正常的提醒命令不受影响', async () => {
  const { routeIntent, composerRoute } = await import('./intentRouter.js');
  for (const t of ['你答应每周五几点提醒我写周报？', '我上次让你提醒我什么来着？', '我之前说过要买哪些东西？']) {
    assert.equal(routeIntent(t).intent, 'chat', t);
    assert.equal(routeIntent(t).decision, 'route', t);
    assert.equal(composerRoute(t).route, 'chat', t);
  }
  // 2026-12-14：提醒我 + 时间 → Event(reminders)；纯截止动作仍 Task（输入框 plan 同口径）
  assert.equal(routeIntent('提醒我明天交报告').intent, 'event');
  assert.equal(routeIntent('明天要交报告').intent, 'task');
  assert.equal(composerRoute('明天要交报告').route, 'plan');
  const { trackTaskGaps } = await import('./application/gapDetect.js');
  assert.equal(trackTaskGaps(['给我安排工作时要注意什么？']).questions.length, 0, '问注意事项不追问验收人/预算');
  assert.ok(trackTaskGaps(['帮我把客厅装一下吧']).questions.length > 0, '派活照旧追问');
});

test('明确的周五承诺有回执、可回读且不创建提醒', async () => {
  const { beginChat } = await import('./application/chat.js');
  const events = [];
  const actor = 'weekly-report';
  await beginChat({ actor, conversationId:'main', turnId:'weekly', text:'记住：我周五要交季度报告。',
    signal:new AbortController().signal, noTools:true }).run((type,data) => events.push({ type,data }));
  const receipt = events.find(e => e.type === 'memory.updated');
  assert.ok(receipt);
  const row = createMemoryStore().list({actor,scope:'global'}).items[0];
  assert.equal(row.factId, receipt.data.items[0].factId);
  assert.equal(row.topic, '工作');
  assert.equal(row.timeContext.status, 'resolved');
  assert.equal(new Date(row.timeContext.date).getUTCDay(), 5);
  assert.equal(explicitMemoryText('记住明天下午三点开会'), null);
  assert.equal(explicitMemoryText('记住：我周五要交报告，提醒我'), null);
});

test('明确长期目标落 topic 与 goal，主题不改变作用域', () => {
  const key = 'goal-topic';
  rememberExplicit(key, '记住：我的目标是学会英语。');
  const row = createMemoryStore().list({actor:key,scope:'global'}).items[0];
  assert.equal(row.topic, '学习成长');
  assert.equal(row.type, 'goal');
  assert.equal(row.theme, null);
});

test('dual 同一时间跨会话先排序再截断，连续记账与 JSON 一致', async () => {
  const { createMessageStore } = await import('./messageStore.js');
  const { recordUsage, readUsageState } = await import('./usageLedger.js');
  const env = { STORE_DATA_DIR:dir, TOMORROW_STORE_USAGE:'dual' };
  const actor = 'parity-check';
  const options = {filePath:path.join(dir,'ties.json'), dbPath:path.join(dir,'tomorrow.sqlite')};
  const dual = createMessageStore({...options,mode:'dual'});
  const sql = createMessageStore({...options,mode:'sqlite'});
  for (const id of ['z','a']) {
    assert.ok(dual.append({actor,conversationId:id,id,role:'user',text:id,ts:'2026-01-01T00:00:00Z'}).ok);
    assert.ok(recordUsage({actor,kind:'chat',model:id,env}).ok);
  }
  assert.equal(dual.userEpisodes({actor,limit:1})[0].conversationId,'a');
  assert.deepEqual(sql.userEpisodes({actor}),dual.userEpisodes({actor}));
  assert.deepEqual(readUsageState({...env,TOMORROW_STORE_USAGE:'sqlite'},{actor}).state.actors[actor],
    readUsageState(env,{actor}).state.actors[actor]);
});
