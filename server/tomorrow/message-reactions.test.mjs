import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import contract from '../../public/tomorrow-reactions.js';
import { createFeedbackStore } from './feedback.js';
import { withMessageReactions } from './messageReactions.js';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const sample = { kind: 'reaction', feedbackId: 'f1', msgId: 'm1', by: 'user', actor: 'owner-a' };
const page = { ok: true, items: [{ id: 'm1', role: 'assistant' }], missingItems: [] };
const markup = tomorrowPageSource();

function storeFor(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-reactions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return createFeedbackStore({ filePath: path.join(dir, 'feedback.json') });
}

test('seven shared reaction codes round-trip and invalid or conflicting glyphs write nothing', (t) => {
  const store = storeFor(t);
  assert.deepEqual(contract.entries.map((e) => e.code).sort(),
    ['celebrate', 'got_it', 'heart', 'looking_into_it', 'thumbs_up', 'using_browser', 'wave']);
  for (const entry of contract.entries) {
    const record = { ...sample, feedbackId: entry.code, msgId: entry.code, emoji: entry.emoji, reactionCode: entry.code };
    const saved = store.recordFeedback(record);
    assert.equal(saved.feedback.reactionCode, entry.code);
    assert.deepEqual([saved.created, store.recordFeedback(record).created], [true, false]);
  }
  for (const data of [{ emoji: 'unknown' }, { emoji: '👍', reactionCode: 'heart' }, { emoji: '🌐', msgId: '', taskId: 't' }]) {
    assert.equal(store.recordFeedback({ ...sample, ...data }).code, 'invalid_input');
  }
  assert.equal(store.listFeedback({ actor: sample.actor }).length, 7);
});

test('history joins reactions by owner, conversation and message, including recovered messages and distinct authors', (t) => {
  const store = storeFor(t);
  const write = (data) => assert.equal(store.recordFeedback({ ...sample, ...data }).ok, true);
  write({ emoji: '👍' });
  write({ feedbackId: 'f2', emoji: '❤', by: 'ai' });
  write({ feedbackId: 'f3', actor: 'owner-b', emoji: '👋' });
  write({ feedbackId: 'f4', conversationId: 'side', emoji: '👌' });
  const query = (actor, conv) => withMessageReactions({ ...page, missingItems: page.items }, store.fresh(), actor, conv);
  const a = query('owner-a', 'main');
  assert.deepEqual(a.items[0].reactions.map((r) => r.reactionCode), ['thumbs_up', 'heart']);
  assert.deepEqual(a.items, a.missingItems);
  assert.deepEqual(query('owner-a', 'side').items[0].reactions.map((r) => r.id), ['f4']);
  assert.deepEqual(query('owner-b', 'main').items[0].reactions.map((r) => r.id), ['f3']);
  assert.equal(store.recordFeedback({ ...sample, feedbackId: 'conflict', emoji: '🌐' }).code, 'conflict');
  const raw = JSON.parse(fs.readFileSync(store.filePath, 'utf8'));
  Object.assign(raw.feedbacks[0], { emoji: '😂' });
  delete raw.feedbacks[0].reactionCode;
  delete raw.feedbacks[0].conversationId;
  fs.writeFileSync(store.filePath, JSON.stringify(raw));
  assert.equal(query('owner-a', 'main').items[0].reactions[0].emoji, '😂');
  assert.equal(store.revokeFeedback({ actor: 'owner-a', feedbackId: 'f1' }).ok, true);
  assert.deepEqual(query('owner-a', 'main').items[0].reactions.map((r) => r.id), ['f2']);
  fs.writeFileSync(store.filePath, '{');
  assert.equal(query('owner-a', 'main').code, 'messages.storage_error');
});

test('legacy Muse outbox accepts only its glyphs, replays old rows and can replace them after withdrawal', (t) => {
  const store = storeFor(t);
  for (const emoji of ['😂','😮','😢','🙏','😍','🤔','😅','🥹','🔥','💡','✅','🙌','🤝','😴']) {
    const record = { ...sample, emoji };
    const first = store.recordFeedback(record);
    assert.equal(first.created, true);
    assert.equal(first.feedback.emoji, emoji);
    assert.equal(first.feedback.reactionCode, undefined);
    assert.equal(store.recordFeedback(record).created, false);
    const saved = withMessageReactions(page, store.fresh(), sample.actor, 'main').items[0].reactions;
    assert.deepEqual(saved.map((r) => [r.reactionCode, r.emoji]), [[null, emoji]]);
    // Simulate a POST that succeeded before the upgrade but lost its response.
    const state = JSON.parse(fs.readFileSync(store.filePath, 'utf8'));
    delete state.feedbacks[0].conversationId;
    fs.writeFileSync(store.filePath, JSON.stringify(state));
    assert.equal(store.recordFeedback(record).created, false);
    assert.equal(store.recordFeedback({ ...record, emoji: '👌' }).code, 'conflict');
    assert.equal(store.revokeFeedback({ actor: sample.actor, feedbackId: sample.feedbackId }).removed, true);
  }
  for (const body of [{ emoji: '🐉' }, { emoji: '😂', reactionCode: 'heart' },
    { emoji: '😂', reactionCode: null }, { emoji: '😂', reactionCode: '😂' }, { emoji: 'thumbs_up' }]) {
    assert.equal(store.recordFeedback({ ...sample, ...body }).code, 'invalid_input');
  }
  const modern = store.recordFeedback({ ...sample, feedbackId: 'new', emoji: '❤️', reactionCode: 'heart' });
  assert.equal(modern.feedback.reactionCode, 'heart');
  assert.equal(store.listFeedback({ actor: sample.actor }).length, 1);
});

test('Muse click → replacement → clean history restore → withdrawal keeps the real store in sync', async (t) => {
  const store = storeFor(t);
  const saved = (m, data) => store.recordFeedback({ ...data, feedbackId: data.id, actor: 'owner-a' });
  const fresh = () => withMessageReactions(page, store.fresh(), 'owner-a', 'main').items[0];
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const wrap = { classList: { contains: () => false }, getAttribute: () => 'm1', querySelector: () => null };
  const endpoint = '/api/tomorrow/feedback';
  const unicodeId = '反馈'.repeat(64);
  const nextIds = ['f1', unicodeId];
  const withdrawals = [];
  const S = { activeConv: 'main', msgFeedback: [] };
  const ctx = vm.createContext({
    S, reactionContract: contract, reactionRevision: 0, sendingReactions: new Set(),
    apiOn: () => true, ensureMsgId: () => 'm1', bubbleText: () => 'hello', fbNewId: () => nextIds.shift(),
    save() {}, renderFeedbackPanel() {}, $$: () => [], fbPainters: {},
    TomorrowAPI: { endpoints: { feedback: endpoint }, post: async (...args) => saved(...args) },
    apiSend: async (method, url, body) => {
      assert.equal(method, 'DELETE');
      const id = body === undefined ? decodeURIComponent(url.split('/').at(-1)) : body.id;
      assert.equal(url, body === undefined ? endpoint + '/' + encodeURIComponent(id) : endpoint);
      withdrawals.push([url, id]);
      const result = store.revokeFeedback({ actor: 'owner-a', feedbackId: id });
      return { ok: result.ok, status: result.ok ? 200 : 404 };
    },
  });
  const helperStart = markup.indexOf('  function withdrawFeedback(');
  const helperEnd = markup.indexOf('  function appendCardReasonPicker(', helperStart);
  assert.ok(helperStart > 0 && helperEnd > helperStart);
  vm.runInContext(markup.slice(helperStart, helperEnd), ctx);
  const start = markup.indexOf('  function removeRecord(');
  const end = markup.indexOf('  var FB_THUMB', start);
  assert.ok(start > 0 && end > start);
  vm.runInContext(markup.slice(start, end), ctx);
  S.msgFeedback.push({ id:'legacy', kind:'reaction', by:'user', emoji:'😂', msgId:'m1', synced:false, target:'chat_reply' });
  ctx.flushFeedback();
  await tick();
  assert.equal(fresh().reactions[0].emoji, '😂');
  assert.equal(S.msgFeedback[0].synced, true);
  ctx.setReaction(wrap, 'user', 'thumbs_up');
  await tick();
  assert.equal(fresh().reactions[0].emoji, '👍');
  ctx.setReaction(wrap, 'user', 'using_browser');
  await tick();
  assert.deepEqual(fresh().reactions.map((r) => r.emoji), ['🌐']);
  S.msgFeedback = [];
  ctx.restoreMessageReactions(fresh(), 'main');
  assert.equal(ctx.rxFind('m1', 'user').reactionCode, 'using_browser');
  ctx.setReaction(wrap, 'user', 'using_browser');
  await tick();
  assert.equal(fresh().reactions.length, 0);
  assert.equal(S.msgFeedback.length, 0);
  assert.deepEqual(withdrawals, [[endpoint + '/legacy', 'legacy'], [endpoint + '/f1', 'f1'], [endpoint, unicodeId]]);
});
