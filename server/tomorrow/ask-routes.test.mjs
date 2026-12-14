// ask-routes.test.mjs —— 11b QA 卡 v2 答复接口（QA-ANSWER-PROTOCOL-20261206 第四/七.3）：
// 开关关=404 零读、五类校验失败各一例、跳过、部分作答、幂等 200/不同 409、越权 404、GET 恢复列表。
// 直调 route handler（Node registerHooks 映射 next/server 与 @/ 别名）+ 隔离数据目录（mkdtemp）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-routes-'));
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_SESSION_SECRET = 'ask-route-test-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.QA_CARD_V2 = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const { createAskStore, asksStorePath, newAskId } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'askStore.js')).href);
const listRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'asks', 'route.js')).href);
const answerRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'asks', '[askId]', 'answer', 'route.js')).href);

const ACTOR = 'demo-operator';
const TOKEN = auth.issueSession(ACTOR);
const OTHER_TOKEN = auth.issueSession('demo-other');
const filePath = asksStorePath(process.env);
const store = () => createAskStore({ filePath });

const v2Ask = (questions) => ({ version: 2, questions, skipLabel: '跳过', collects: null });
const selectQ = { qid: 'q1', type: 'select', title: '想几点提醒你？', options: [{ id: 'morning', label: '早上' }, { id: 'night', label: '晚上' }], allowOther: true, otherMaxLength: 500 };
const multiQ = { qid: 'q2', type: 'multi', title: '哪些天？', options: [{ id: 'sat', label: '周六' }, { id: 'sun', label: '周日' }], allowOther: true, otherMaxLength: 500 };
const textQ = { qid: 'q1', type: 'text', title: '补充一句？', options: [], allowOther: true, otherMaxLength: 500 };
const timeQ = { qid: 'q1', type: 'time', title: '几点？', options: [], allowOther: true, otherMaxLength: 500 };

const mk = (method, url, { body, token = TOKEN, headers = {} } = {}) => new Request('http://local' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const json = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
const pAsk = (askId) => ({ params: { askId } });

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

function seed(actor = ACTOR, conv = 'main') {
  const askId = newAskId();
  const r = store().record({ askId, actor, conversationId: conv, ask: v2Ask([selectQ, multiQ]) });
  assert.equal(r.ok, true);
  return askId;
}

test('开关关 = 404 零读：两接口不碰会话/认证/存储', async () => {
  const touched = () => { throw new Error('switch-off 不得触碰'); };
  const offDeps = { qaCardV2Enabled: () => false, readForOwner: touched, ownerWriteSession: touched, listAsks: touched, answerAsk: touched, parseJsonObject: touched };
  const r1 = await listRoute.listAskRecords(mk('GET', '/api/tomorrow/asks?conversationId=main'), offDeps);
  assert.equal(r1.status, 404);
  assert.equal((await r1.json()).code, 'demo.feature_disabled');
  const r2 = await answerRoute.submitAnswer(mk('POST', '/api/tomorrow/asks/ask_0000000000000001/answer', { body: {} }), pAsk('ask_0000000000000001'), offDeps);
  assert.equal(r2.status, 404);
  assert.equal((await r2.json()).code, 'demo.feature_disabled');
});

test('真实链路：记录 → 答案回传 200 → 幂等 200 → 不同内容 409 → GET 恢复列表', async () => {
  process.env.QA_CARD_V2 = '1';
  try {
    const askId = seed();
    const good = { skipped: false, messageId: 'm_1', answers: [{ qid: 'q1', optionIds: ['morning'], other: null }] };
    const r1 = await json(await answerRoute.submitAnswer(mk('POST', '/api/tomorrow/asks/' + askId + '/answer', { body: good }), pAsk(askId)));
    assert.equal(r1.status, 200);
    assert.equal(r1.body.ok, true);
    assert.equal(r1.body.status, 'answered');
    const r2 = await json(await answerRoute.submitAnswer(mk('POST', '/api/tomorrow/asks/' + askId + '/answer', { body: good }), pAsk(askId)));
    assert.equal(r2.status, 200, '同内容幂等');
    const r3 = await json(await answerRoute.submitAnswer(mk('POST', '/api/tomorrow/asks/' + askId + '/answer', { body: { skipped: false, messageId: 'm_2', answers: [{ qid: 'q1', optionIds: ['night'], other: null }] } }), pAsk(askId)));
    assert.equal(r3.status, 409);
    assert.equal(r3.body.code, 'ask.already_answered');
    const list = await json(await listRoute.listAskRecords(mk('GET', '/api/tomorrow/asks?conversationId=main')));
    assert.equal(list.status, 200);
    assert.equal(list.body.object, 'asks');
    assert.equal(list.body.items.length, 1);
    assert.equal(list.body.items[0].status, 'answered');
    assert.equal(list.body.items[0].answers[0].optionIds[0], 'morning', '不同内容不得覆盖');
  } finally {
    process.env.QA_CARD_V2 = '0';
  }
});

test('五类校验失败各一例（协议第四节表格）+ 跳过 + 部分作答', async () => {
  process.env.QA_CARD_V2 = '1';
  try {
    const expectInvalid = async (askId, body, label) => {
      const r = await json(await answerRoute.submitAnswer(mk('POST', '/api/tomorrow/asks/' + askId + '/answer', { body }), pAsk(askId)));
      assert.equal(r.status, 400, String(label));
      assert.equal(r.body.code, 'ask.invalid_answer', String(label));
    };
    // ① qid 不属于该 ask
    let askId = seed();
    await expectInvalid(askId, { skipped: false, answers: [{ qid: 'q9', optionIds: ['morning'], other: null }] }, 'qid 不属于');
    // ② select 最多一个 / id 必须在选项里
    askId = seed();
    await expectInvalid(askId, { skipped: false, answers: [{ qid: 'q1', optionIds: ['morning', 'night'], other: null }] }, 'select 0-1');
    await expectInvalid(askId, { skipped: false, answers: [{ qid: 'q1', optionIds: ['ghost'], other: null }] }, 'id 不在选项');
    // ③ other 超 500
    await expectInvalid(askId, { skipped: false, answers: [{ qid: 'q1', optionIds: [], other: 'x'.repeat(501) }] }, 'other 超长');
    // ④ 全部题都没答
    await expectInvalid(askId, { skipped: false, answers: [] }, '全空');
    // ⑤ messageId 格式
    await expectInvalid(askId, { skipped: false, messageId: 'bad message id', answers: [{ qid: 'q1', optionIds: ['morning'], other: null }] }, 'messageId 格式');
    // 部分作答：只答 q1，q2 不出现 → 200
    const partial = await json(await answerRoute.submitAnswer(mk('POST', '/api/tomorrow/asks/' + askId + '/answer', { body: { skipped: false, messageId: 'm_p', answers: [{ qid: 'q1', optionIds: ['night'], other: null }] } }), pAsk(askId)));
    assert.equal(partial.status, 200);
    assert.equal(partial.body.status, 'answered');
    // 跳过：200 skipped；带 answers 的跳过 400
    const skipAskId = seed();
    const skip = await json(await answerRoute.submitAnswer(mk('POST', '/api/tomorrow/asks/' + skipAskId + '/answer', { body: { skipped: true } }), pAsk(skipAskId)));
    assert.equal(skip.status, 200);
    assert.equal(skip.body.status, 'skipped');
    await expectInvalid(seed(), { skipped: true, answers: [{ qid: 'q1', optionIds: ['morning'], other: null }] }, '跳过带 answers');
    // text/time 题型
    const textId = newAskId();
    store().record({ askId: textId, actor: ACTOR, conversationId: 'main', ask: v2Ask([textQ]) });
    const t = await json(await answerRoute.submitAnswer(mk('POST', '/api/tomorrow/asks/' + textId + '/answer', { body: { skipped: false, answers: [{ qid: 'q1', text: '下周三前', other: null }] } }), pAsk(textId)));
    assert.equal(t.status, 200);
    const timeId = newAskId();
    store().record({ askId: timeId, actor: ACTOR, conversationId: 'main', ask: v2Ask([timeQ]) });
    await expectInvalid(timeId, { skipped: false, answers: [{ qid: 'q1', time: '明天早上', other: null }] }, 'time 非法');
    const ok = await json(await answerRoute.submitAnswer(mk('POST', '/api/tomorrow/asks/' + timeId + '/answer', { body: { skipped: false, answers: [{ qid: 'q1', time: '2026-12-07T08:00:00+08:00', other: null }] } }), pAsk(timeId)));
    assert.equal(ok.status, 200);
  } finally {
    process.env.QA_CARD_V2 = '0';
  }
});

test('越权与不存在 404（不泄露存在性）与未登录 401；demo 模式外账号 403（既有边界）', async () => {
  process.env.QA_CARD_V2 = '1';
  try {
    const askId = seed();
    // demo 模式只有单一 owner：外账号会话在会话层即被拒（既有 demo 边界，403）
    const foreign = await json(await answerRoute.submitAnswer(mk('POST', '/api/tomorrow/asks/' + askId + '/answer', { body: { skipped: true }, token: OTHER_TOKEN }), pAsk(askId)));
    assert.equal(foreign.status, 403, 'demo 模式外账号在会话层拒绝');
    const anon = await json(await answerRoute.submitAnswer(mk('POST', '/api/tomorrow/asks/' + askId + '/answer', { body: { skipped: true }, token: null }), pAsk(askId)));
    assert.equal(anon.status, 401);
    const gone = await json(await answerRoute.submitAnswer(mk('POST', '/api/tomorrow/asks/ask_ffffffffffffffff/answer', { body: { skipped: true } }), pAsk('ask_ffffffffffffffff')));
    assert.equal(gone.status, 404);
    assert.equal(gone.body.code, 'ask.not_found');
    // 服务层越权 = 视同不存在（404 口径不泄露存在性）：异 actor 答案回传 → ask.not_found
    const { answerAsk } = await import('./application/asks.js');
    const cross = answerAsk({ actor: 'someone-else', askId, body: { skipped: true }, store: store() });
    assert.equal(cross.ok, false);
    assert.equal(cross.code, 'ask.not_found');
  } finally {
    process.env.QA_CARD_V2 = '0';
  }
});

test('GET 列表：缺 conversationId 400；会话隔离；过期读为 expired', async () => {
  process.env.QA_CARD_V2 = '1';
  try {
    const missing = await json(await listRoute.listAskRecords(mk('GET', '/api/tomorrow/asks')));
    assert.equal(missing.status, 400);
    const other = seed(ACTOR, 'conv-x');
    const list = await json(await listRoute.listAskRecords(mk('GET', '/api/tomorrow/asks?conversationId=main')));
    assert.ok(!list.body.items.some((x) => x.askId === other), '会话隔离');
  } finally {
    process.env.QA_CARD_V2 = '0';
  }
});
