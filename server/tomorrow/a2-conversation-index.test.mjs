// a2-conversation-index.test.mjs —— inf A2 验收（2026-12-08）：「会话索引收敛」。
// 缺陷：会话内容在 messages.json（messageStore），会话列表在 convos.json（X11 路由），两份存储各写各的；
// 历史会话只在 messages 里、索引里没有行 → GET /api/tomorrow/conversations 列表为空（退出重登/换设备后历史找不到）。
// 修复口径（inf 审计建议的第二种）：列表从 messages.json 派生——messages 是会话存在性的真相，convos.json 只做
// 标题覆盖/最近更新时间；DELETE 同时删会话原话（否则派生列表会把已删会话又列出来 = 假删除）；convos.json 纳入 purge。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2-conversation-index-'));

// ---- 隔离环境：必须在动态 import 产品模块之前设置（不写仓库 data/）----
process.env.STORE_BACKEND = 'json';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.TOMORROW_CONVOS_PATH = path.join(dir, 'convos.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.SCHEDULER_ENABLED = '0';
process.env.RATE_LIMIT_MAX = '1000';
process.env.P5_SESSION_SECRET = 'a2-conversation-index-secret';
process.env.TOMORROW_DEMO_ACTOR = 'a2-alice';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });

function installAliasHooks() {
  if (typeof module.registerHooks === 'function') {
    module.registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
        if (specifier.startsWith('@/')) {
          const base = path.join(ROOT, specifier.slice(2));
          for (const cand of [base + '.js', path.join(base, 'index.js')]) {
            if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
          }
          return { url: pathToFileURL(base).href, shortCircuit: true };
        }
        return nextResolve(specifier, context);
      },
    });
  }
}
installAliasHooks();

const toUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const ROUTE = await import(toUrl('app/api/tomorrow/conversations/route.js'));
const auth = await import(toUrl('server/p5/auth.js'));
const { createMessageStore } = await import(toUrl('server/tomorrow/application/messages.js'));

const ACTOR = process.env.TOMORROW_DEMO_ACTOR;
const CONVOS_PATH = process.env.TOMORROW_CONVOS_PATH;
const MESSAGES_PATH = process.env.TOMORROW_MESSAGES_PATH;
test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

const token = auth.issueSession(ACTOR);
const getReq = () => new Request('http://local/api/tomorrow/conversations', { headers: { 'x-p5-session': token } });
const delReq = (id) => new Request('http://local/api/tomorrow/conversations?id=' + encodeURIComponent(id), {
  method: 'DELETE', headers: { 'x-p5-session': token },
});
const call = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
const seedConvos = (rows) => fs.writeFileSync(CONVOS_PATH, JSON.stringify({ version: 1, convos: rows }, null, 2), 'utf8');
const readConvos = () => JSON.parse(fs.readFileSync(CONVOS_PATH, 'utf8'));
function resetMessages() {
  try { fs.rmSync(MESSAGES_PATH, { force: true }); } catch {}
  try { fs.rmSync(MESSAGES_PATH + '.lock', { force: true }); } catch {}
}
function seedMessages() {
  resetMessages();
  const store = createMessageStore();
  const put = (conversationId, id, role, text, ts, actor = ACTOR) => {
    const r = store.append({ actor, conversationId, id, role, text, ...(ts ? { ts } : {}) });
    assert.equal(r.ok, true, JSON.stringify(r));
  };
  // 历史旁聊（索引里没有行）：2016-12-01 说的
  put('side-legacy', 'u-side-legacy-1', 'user', '明天去杭州出差，帮我查下天气', '2026-12-01T10:00:00.000Z');
  put('side-legacy', 'a-side-legacy-1', 'assistant', '好的，杭州明天小雨。', '2026-12-01T10:01:00.000Z');
  // 新的旁聊（索引里也没有行）：2026-12-02 说的
  put('side-new', 'u-side-new-1', 'user', '新的旁聊：周末去哪儿玩', '2026-12-02T08:00:00.000Z');
  // 主对话与别人的会话不进列表
  put('main', 'u-main-1', 'user', '主对话里说的', '2026-12-02T09:00:00.000Z');
  put('side-bob', 'u-bob-1', 'user', '别人会话里说的', '2026-12-02T10:00:00.000Z', 'a2-bob');
}

test('A2 GET：messages 里有、convos.json 里没有的历史旁聊也列出（旧行为 = 列表为空，历史找不到）', async () => {
  seedMessages();
  seedConvos([]); // 索引空：修复前 GET 返回 items:[]
  const listed = await call(await ROUTE.GET(getReq()));
  assert.equal(listed.status, 200, JSON.stringify(listed));
  const ids = listed.body.items.map((x) => x.id);
  assert.deepEqual(ids, ['side-new', 'side-legacy'], '只列本人的旁聊（不含主对话、不含别人的），按更新时间倒序');
  const legacy = listed.body.items.find((x) => x.id === 'side-legacy');
  assert.equal(legacy.title, '明天去杭州出差，帮我查下天气', '标题派生自首条用户原话');
  assert.equal(legacy.updatedAt, Date.parse('2026-12-01T10:01:00.000Z'), 'updatedAt = 最近一条可见消息时间（ms）');
});

test('A2 GET：convos.json 行优先（改过的标题/更新时间覆盖派生值），仅索引的新旁聊也列出', async () => {
  seedMessages();
  seedConvos([
    { id: 'side-legacy', actor: ACTOR, title: '杭州行程', createdAt: 1000, updatedAt: Date.parse('2026-12-03T00:00:00.000Z') },
    { id: 'side-only', actor: ACTOR, title: '仅索引的旁聊', createdAt: 2000, updatedAt: Date.parse('2026-12-04T00:00:00.000Z') },
    { id: 'side-bob', actor: 'a2-bob', title: '别人的索引行', createdAt: 3000, updatedAt: Date.parse('2026-12-05T00:00:00.000Z') },
  ]);
  const listed = await call(await ROUTE.GET(getReq()));
  assert.equal(listed.status, 200, JSON.stringify(listed));
  const byId = Object.fromEntries(listed.body.items.map((x) => [x.id, x]));
  assert.deepEqual(Object.keys(byId), ['side-only', 'side-legacy', 'side-new'], '按 updatedAt 倒序：索引时间 > 新旁聊派生时间');
  assert.equal(byId['side-legacy'].title, '杭州行程', '用户改过的标题以索引为准');
  assert.equal(byId['side-only'].title, '仅索引的旁聊');
  assert.equal(byId['side-bob'], undefined, '别人的索引行不得回给本人');
});

test('A2 DELETE：删会话同时删原话，列表不再派生回来（修复前只删索引行 = 假删除）', async () => {
  seedMessages();
  seedConvos([{ id: 'side-legacy', actor: ACTOR, title: '杭州行程', createdAt: 1000, updatedAt: 4000 }]);
  const deleted = await call(await ROUTE.DELETE(delReq('side-legacy')));
  assert.equal(deleted.status, 200, JSON.stringify(deleted));
  assert.equal(deleted.body.removed, true);
  assert.equal(readConvos().convos.some((c) => c.id === 'side-legacy'), false, '索引行已删');
  const store = createMessageStore();
  assert.deepEqual(store.list({ actor: ACTOR, conversationId: 'side-legacy' }).items, [], '会话原话一并删除');
  const listed = await call(await ROUTE.GET(getReq()));
  assert.deepEqual(listed.body.items.map((x) => x.id), ['side-new'], '已删会话不得被派生列表重新列出');
  // 只有 messages、索引里没有行的旁聊：DELETE 也要真的删掉（removed:true）
  const legacyOnly = await call(await ROUTE.DELETE(delReq('side-new')));
  assert.equal(legacyOnly.status, 200, JSON.stringify(legacyOnly));
  assert.equal(legacyOnly.body.removed, true);
  assert.deepEqual(createMessageStore().list({ actor: ACTOR, conversationId: 'side-new' }).items, []);
  // 不存在 / 主对话：幂等 removed:false，不报错
  const ghost = await call(await ROUTE.DELETE(delReq('side-nope')));
  assert.equal(ghost.status, 200);
  assert.equal(ghost.body.removed, false);
  const main = await call(await ROUTE.DELETE(delReq('main')));
  assert.equal(main.status, 200);
  assert.equal(main.body.removed, false);
});

test('A2 GET 健壮性：messages.json 损坏时列表仍回索引行（派生失败不拖垮整个列表）', async () => {
  seedMessages();
  const good = fs.readFileSync(MESSAGES_PATH, 'utf8');
  seedConvos([{ id: 'side-only', actor: ACTOR, title: '仅索引的旁聊', createdAt: 5000, updatedAt: 5000 }]);
  fs.writeFileSync(MESSAGES_PATH, '{not json', 'utf8');
  try {
    const listed = await call(await ROUTE.GET(getReq()));
    assert.equal(listed.status, 200, JSON.stringify(listed));
    assert.deepEqual(listed.body.items.map((x) => x.id), ['side-only']);
  } finally {
    fs.writeFileSync(MESSAGES_PATH, good, 'utf8');
  }
});

test('A2 purge：convos.json 纳入按 owner 清除清单（其他 owner 原样保留）', async () => {
  const { purgeAdditionalDomains } = await import('./application/ownerPurge.js');
  const ownerA = 'own-a2-purge-a';
  const ownerB = 'own-a2-purge-b';
  seedConvos([
    { id: 'c-a1', actor: ownerA, title: 'A 的旁聊', createdAt: 1, updatedAt: 1 },
    { id: 'c-b1', actor: ownerB, title: 'B 的旁聊', createdAt: 2, updatedAt: 2 },
  ]);
  const env = { ...process.env, STORE_DATA_DIR: path.join(dir, 'store'), TOMORROW_CONVOS_PATH: CONVOS_PATH, TOMORROW_MEMORY_PATH: process.env.TOMORROW_MEMORY_PATH };
  const domains = purgeAdditionalDomains(ownerA, env);
  const convosDomain = domains.find((d) => d.name === 'convos');
  assert.ok(convosDomain, 'convos 域必须登记进 purge 清单：' + JSON.stringify(domains.map((d) => d.name)));
  assert.equal(convosDomain.failed, undefined, JSON.stringify(convosDomain));
  assert.equal(convosDomain.removed, 1);
  assert.deepEqual(readConvos().convos.map((c) => c.id), ['c-b1'], '只清目标 owner 的行');
});
