// audit-20261206.test.mjs —— DSH 2026-12-06 代码审计 ②③⑥ 的回归（cc 修；① 闸门绕过见 server/tck/gate-bypass.test.mjs）。
//   ② 输入框分流收归服务端 composerRoute：回放集 + 留出集；取消/改期在聊天里也不开建任务工具。
//   ③ 请求体上限：parseJsonObject 流式计数，超限 413，不整包读入内存。
//   ⑥ 「记住：X」指令轮：写成功后服务端把原话 + 服务端回执落进会话账本。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-20261206-'));
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });

const { composerRoute, routeIntent } = await import('./intentRouter.js');
const { COMPOSER_REPLAY } = await import('../../evals/intent/composer-replay.mjs');
const { COMPOSER_HOLDOUT } = await import('../../evals/intent/composer-holdout.mjs');
const { COMPOSER_RESIDUAL } = await import('../../evals/intent/composer-residual.mjs');
const { parseJsonObject, DEFAULT_MAX_JSON_BYTES } = await import('./parseJsonObject.js');
const { recordCommandTurn, createMessageStore } = await import('./application/messages.js');

test('② 分流：回放集与留出集全对（plan=任务草案，chat=聊天）', () => {
  for (const [name, set] of [['回放', COMPOSER_REPLAY], ['留出', COMPOSER_HOLDOUT]]) {
    const wrong = set.filter(([t, e]) => composerRoute(t).route !== e).map(([t, e]) => t + ' 期望 ' + e);
    assert.deepEqual(wrong, [], name + '集错判');
  }
});

test('② 分流：显式提醒压过文档词与问句；"帮我"本身不是派活', () => {
  assert.equal(composerRoute('明天下午提醒我交方案').route, 'plan');
  assert.equal(composerRoute('能不能提醒我明天8点吃药？').route, 'plan');
  for (const t of ['谢谢你帮我整理的清单', '帮我问问明天天气怎么样', '帮我写一段给老板的请假消息']) assert.equal(composerRoute(t).route, 'chat', t);
});

test('② 服务端聊天路由同口径：取消/改期/情绪不判成任务（不开 task_create，避免反向建出任务）', () => {
  for (const t of ['取消明天的面试', '明天下午的面试不去了', '把周五的提醒删了', '明天要面试了好紧张']) {
    assert.notEqual(routeIntent(t).intent, 'task', t);
  }
  assert.equal(routeIntent('提醒我明天取消会员自动续费').intent, 'task', '以"提醒我"开头的仍是任务');
});

test('② 复测残留集：输入框与聊天建任务工具两层都对（叫我/正反问/否定提醒/单字发/快捷入口）', () => {
  const wrong = [];
  for (const [t, route, intent] of COMPOSER_RESIDUAL) {
    const c = composerRoute(t).route; const r = routeIntent(t).intent;
    if (c !== route || r !== intent) wrong.push(t + ' 期望 ' + route + '/' + intent + ' 实际 ' + c + '/' + r);
  }
  assert.deepEqual(wrong, []);
});

test('② 两层不打架：输入框判聊天的句子，聊天层一律不开建任务工具（不反向建任务）', () => {
  const all = [...COMPOSER_REPLAY, ...COMPOSER_HOLDOUT, ...COMPOSER_RESIDUAL];
  const clash = all.filter(([t]) => composerRoute(t).route === 'chat' && routeIntent(t).intent === 'task').map(([t]) => t);
  assert.deepEqual(clash, []);
});

test('② 快捷入口「帮我整理今天的任务」走聊天且不追问验收人/预算；真派活仍追问', async () => {
  const { screenGaps, trackTaskGaps } = await import('./application/gapDetect.js');
  for (const t of ['帮我整理今天的任务。', '帮我理一下这周的安排']) {
    assert.equal(composerRoute(t).route, 'chat', t);
    assert.equal(screenGaps({ text: t }).triggered, false, t);
    assert.equal(trackTaskGaps([t]).questions.length, 0, t);
  }
  assert.equal(screenGaps({ text: '帮我整理客厅装修方案' }).triggered, true, '具体产出/派活不受影响');
});

const req = (body, headers = {}) => new Request('http://x/api', { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } });

test('③ 请求体上限：声明长度超限 / 实际流超限 → 413；正常 JSON 照常解析', async () => {
  const big = '{"text":"' + 'a'.repeat(DEFAULT_MAX_JSON_BYTES) + '"}';
  const r1 = await parseJsonObject(req(big));
  assert.equal(r1.status, 413);
  const stream = new ReadableStream({ start(c) { for (let i = 0; i < 40; i += 1) c.enqueue(new TextEncoder().encode('x'.repeat(64 * 1024))); c.close(); } });
  const r2 = await parseJsonObject(new Request('http://x/api', { method: 'POST', body: stream, duplex: 'half' }));
  assert.equal(r2.status, 413, '无 content-length 的流也要按实际字节截停');
  const ok = await parseJsonObject(req('{"text":"你好"}'));
  assert.deepEqual(ok, { ok: true, body: { text: '你好' } });
  assert.equal((await parseJsonObject(req('[]'))).status, 400);
  assert.equal((await parseJsonObject(req(''))).status, 400);
  assert.deepEqual(await parseJsonObject(req(''), { optional: true }), { ok: true, body: {} });
  assert.equal((await parseJsonObject(req('{"a":"' + 'b'.repeat(2000) + '"}'), { maxBytes: 1000 })).status, 413);
});

test('⑥ 指令轮落账：原话 + 服务端回执按同一 turnId 进会话；非法 turn 不写；重放幂等', () => {
  const actor = 'audit-actor';
  const turn = { conversationId: 'main', turnId: 'turn-abc123', utterance: '记住：我不吃香菜' };
  const r = recordCommandTurn(actor, turn, '记下了：「我不吃香菜」。');
  assert.equal(r.ok, true, JSON.stringify(r));
  const items = createMessageStore().list({ actor, conversationId: 'main' }).items;
  assert.deepEqual(items.map((m) => [m.role, m.text, m.mode]).sort(), [['assistant', '记下了：「我不吃香菜」。', 'rule'], ['user', '记住：我不吃香菜', undefined]].sort());
  assert.equal(recordCommandTurn(actor, turn, '记下了：「我不吃香菜」。').ok, true, '同一轮重放不重复落账');
  assert.equal(createMessageStore().list({ actor, conversationId: 'main' }).items.length, 2);
  assert.equal(recordCommandTurn(actor, { turnId: '', utterance: 'x' }, 'y').ok, false);
  assert.equal(recordCommandTurn(actor, null, 'y'), null, '没带 turn = 老客户端，不落账也不报错');
});
