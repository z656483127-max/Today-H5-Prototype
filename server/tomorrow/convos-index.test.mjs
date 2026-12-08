// P2 会话索引回填（infoflow 审计「归属→存储」A3，agent-163 2026-12-09）：
// 正文在 messages.json、列表在 convos.json，两轨不同步 → 旧会话不可发现。锁定：
//   ① GET /api/tomorrow/conversations 用 messages.json 派生补全（显式标题优先，owner 隔离）；
//   ② backfillConvos 幂等回填历史会话（含 244 会话规模用例），不覆盖人改标题、可报孤儿；
//   ③ messages.json 损坏时列表退回显式索引（不把列表读成 503）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convos-index-'));
Object.assign(process.env, {
  STORE_DATA_DIR: dir,
  STORE_BACKEND: 'json',
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_CONVOS_PATH: path.join(dir, 'convos.json'),
  P5_SESSION_SECRET: 'convos-index-secret',
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
});
delete process.env.TOMORROW_AUTHN_ENABLED;
delete process.env.TOMORROW_DEMO_ACTOR;

module.registerHooks({
  resolve(s, c, next) {
    if (s === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules/next/server.js')).href, shortCircuit: true };
    if (s.startsWith('@/')) {
      const base = path.join(ROOT, s.slice(2));
      for (const file of [base, base + '.js', path.join(base, 'index.js')]) {
        if (fs.existsSync(file) && fs.statSync(file).isFile()) return { url: pathToFileURL(file).href, shortCircuit: true };
      }
    }
    return next(s, c);
  },
});

const idx = await import('./conversationsIndex.js');
const { issueSession } = await import('../p5/auth.js');
const { GET } = await import('../../app/api/tomorrow/conversations/route.js');

const at = (h) => new Date(Date.UTC(2026, 11, 8, h, 0, 0)).toISOString();
const msg = (id, role, text, ts, extra = {}) => ({ id, role, text, ts, ...extra });
const conversation = (actor, conversationId, items) => ({ actor, conversationId, items });
const writeMessages = (conversations) => {
  fs.writeFileSync(process.env.TOMORROW_MESSAGES_PATH, JSON.stringify({ version: 1, conversations }));
};
const writeConvos = (convos) => {
  fs.writeFileSync(process.env.TOMORROW_CONVOS_PATH, JSON.stringify({ version: 1, convos }));
};
const readConvos = () => JSON.parse(fs.readFileSync(process.env.TOMORROW_CONVOS_PATH, 'utf8')).convos;
const getFor = async (actor) => {
  // demo 单 owner 边界：每个请求换成对应 actor（账号模式由 authn 会话决定，不走这个门）。
  process.env.TOMORROW_DEMO_ACTOR = actor;
  const res = await GET(new Request('http://127.0.0.1:3803/api/tomorrow/conversations', { headers: { 'x-p5-session': issueSession(actor) } }));
  assert.equal(res.status, 200);
  return res.json();
};

const baseMessages = [
  conversation('own-a', 'side-alpha', [msg('u1', 'user', '帮我整理今天的任务', at(1)), msg('a1', 'assistant', '好', at(1) + 60000)]),
  conversation('own-a', 'main', [msg('u2', 'user', '主对话第一句', at(2))]),
  conversation('own-b', 'side-beta', [msg('u3', 'user', 'B 的私聊', at(3))]),
  conversation('own-a', 'redacted-only', [msg('u4', 'user', '（这条已按你的要求删除）', at(4), { redacted: true })]),
];

test('派生：只取本人会话、标题取第一条用户原话、红acted-only 会话不生成标题', () => {
  writeMessages(baseMessages);
  const rows = idx.readMessagesRows({ filePath: process.env.TOMORROW_MESSAGES_PATH }).rows;
  const a = idx.conversationSummaries(rows, 'own-a');
  assert.deepEqual(a.map((x) => x.id).sort(), ['main', 'side-alpha']);
  assert.equal(a.find((x) => x.id === 'side-alpha').title, '帮我整理今天的任务');
  assert.equal(a.find((x) => x.id === 'main').title, '主对话第一句');
  assert.equal(a.find((x) => x.id === 'redacted-only'), undefined);
  assert.deepEqual(idx.conversationSummaries(rows, 'nobody'), []);
});

test('合并：显式标题优先、派生补缺、按最近消息倒序；显式孤儿行保留', () => {
  const explicit = [
    { id: 'side-alpha', title: '我改过的标题', updatedAt: 1 },
    { id: 'conv-orphan', title: '孤儿会话', updatedAt: 2 },
  ];
  const derived = [
    { id: 'side-alpha', title: '帮我整理今天的任务', updatedAt: Date.parse(at(1)) },
    { id: 'main', title: '主对话第一句', updatedAt: Date.parse(at(2)) },
  ];
  const merged = idx.mergeConversationItems(explicit, derived);
  assert.deepEqual(merged.map((x) => x.id), ['main', 'side-alpha', 'conv-orphan']);
  assert.equal(merged[1].title, '我改过的标题');
  assert.equal(merged[1].updatedAt, Date.parse(at(1)));
});

test('回填计划：补缺失、推进 updatedAt、不覆盖显式标题、列孤儿', () => {
  const messages = [
    conversation('own-a', 'side-alpha', [msg('u1', 'user', '第一句', at(1)), msg('a1', 'assistant', '答', at(2))]),
    conversation('own-a', 'side-new', [msg('u2', 'user', '新会话', at(3))]),
  ];
  const plan = idx.planConvoBackfill({
    convos: [{ id: 'side-alpha', actor: 'own-a', title: '人改标题', createdAt: 1, updatedAt: 1 },
      { id: 'conv-orphan', actor: 'own-a', title: '孤儿', createdAt: 1, updatedAt: 1 }],
    messages,
  });
  assert.equal(plan.added, 1);
  assert.equal(plan.updated, 1);
  assert.equal(plan.orphans.length, 1);
  const alpha = plan.next.find((x) => x.id === 'side-alpha');
  assert.equal(alpha.title, '人改标题');
  assert.equal(alpha.updatedAt, Date.parse(at(2)));
  assert.ok(plan.next.some((x) => x.id === 'side-new' && x.title === '新会话'));
});

test('GET /api/tomorrow/conversations：messages.json 派生补全 + 显式标题优先 + owner 隔离', async () => {
  writeMessages(baseMessages);
  writeConvos([{ id: 'side-alpha', actor: 'own-a', title: '我改过的标题', createdAt: 1, updatedAt: 1 },
    { id: 'conv-orphan', actor: 'own-a', title: '孤儿会话', createdAt: 1, updatedAt: 1 }]);
  const a = await getFor('own-a');
  assert.equal(a.object, 'conversations');
  assert.deepEqual(a.items.map((x) => x.id), ['main', 'side-alpha', 'conv-orphan']);
  assert.equal(a.items.find((x) => x.id === 'side-alpha').title, '我改过的标题');
  assert.equal(a.items.find((x) => x.id === 'main').title, '主对话第一句');
  const b = await getFor('own-b');
  assert.deepEqual(b.items.map((x) => x.id), ['side-beta']);
});

test('messages.json 损坏：列表退回显式索引（不 503、不静默清空显式条目）', async () => {
  writeMessages(baseMessages);
  writeConvos([{ id: 'side-alpha', actor: 'own-a', title: '显式标题', createdAt: 1, updatedAt: 1 }]);
  fs.writeFileSync(process.env.TOMORROW_MESSAGES_PATH, '{not json');
  const a = await getFor('own-a');
  assert.deepEqual(a.items.map((x) => x.id), ['side-alpha']);
});

test('backfillConvos：dry-run 不写；apply 幂等回填；244 会话规模一次补齐；--prune-orphans 清孤儿', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'backfill-convos-'));
  const env = { STORE_DATA_DIR: work, TOMORROW_MESSAGES_PATH: path.join(work, 'messages.json'), TOMORROW_CONVOS_PATH: path.join(work, 'convos.json') };
  const conversations = [];
  for (let i = 0; i < 244; i++) {
    const actor = 'own-' + String(i % 17).padStart(2, '0');
    conversations.push(conversation(actor, 'side-' + i, [msg('u' + i, 'user', '第 ' + i + ' 个历史会话', at(i % 24))]));
  }
  fs.writeFileSync(env.TOMORROW_MESSAGES_PATH, JSON.stringify({ version: 1, conversations }));
  fs.writeFileSync(env.TOMORROW_CONVOS_PATH, JSON.stringify({ version: 1, convos: [{ id: 'conv-orphan', actor: 'own-00', title: '无消息孤儿', createdAt: 1, updatedAt: 1 }] }));

  const dry = idx.backfillConvos({ env, apply: false });
  assert.equal(dry.ok, true);
  assert.equal(dry.added, 244);
  assert.equal(dry.orphans, 1);
  assert.equal(readConvos().length, 1); // 文件未写
  assert.equal(JSON.parse(fs.readFileSync(env.TOMORROW_CONVOS_PATH, 'utf8')).convos.length, 1);

  const first = idx.backfillConvos({ env, apply: true });
  assert.equal(first.ok, true);
  assert.equal(first.added, 244);
  assert.equal(first.applied, true);
  const after = JSON.parse(fs.readFileSync(env.TOMORROW_CONVOS_PATH, 'utf8')).convos;
  assert.equal(after.length, 245); // 244 派生 + 1 显式孤儿（默认不剪）
  assert.ok(after.every((row) => typeof row.title === 'string' && row.title && Number.isFinite(row.updatedAt)));

  const second = idx.backfillConvos({ env, apply: true });
  assert.equal(second.added, 0);
  assert.equal(second.unchanged >= 244, true);
  assert.equal(JSON.parse(fs.readFileSync(env.TOMORROW_CONVOS_PATH, 'utf8')).convos.length, 245);

  const pruned = idx.backfillConvos({ env, apply: true, pruneOrphans: true });
  assert.equal(pruned.pruned, 1);
  assert.equal(JSON.parse(fs.readFileSync(env.TOMORROW_CONVOS_PATH, 'utf8')).convos.length, 244);
});
