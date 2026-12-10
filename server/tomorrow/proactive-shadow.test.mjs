// A2 主控主动开口·影子：只判断只记日志、不发送；开关关时零调用
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { shadowAfterTick, shadowInputs, shadowSkipReason, SHADOW_REJUDGE_MS, ruleSummary } from './application/proactiveShadow.js';
import { parseShadow, readShadowLog } from './readModels/proactiveShadow.js';

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pshadow-'));
const inputs = { tasks: [{ name: '交房租', status: 'queued', dueAt: Date.now() - 3600e3 }], messages: [{ role: 'user', ts: '2026-12-08T10:00:00Z', text: '好的' }], agentText: '' };

test('开关关：不调模型、不写日志', async () => {
  let called = 0;
  const r = await shadowAfterTick('u1', { ok: true }, { env: {}, deps: { complete: async () => { called++; return {}; } } });
  assert.equal(r.skipped, 'disabled');
  assert.equal(called, 0);
});

test('开关开：模型判断与规则结果并排写进影子日志；输入带过期任务', async () => {
  const filePath = path.join(dir(), 's.json');
  let seen;
  const complete = async (o) => { seen = o; return { content: '{"speak":true,"text":"房租过期了，今天交一下","about":"交房租","reason":"已过期"}', usage: { total_tokens: 50 } }; };
  const r = await shadowAfterTick('u1', { ok: true, skipped: 'no_subscriptions' }, { env: { TOMORROW_PROACTIVE_SHADOW: '1', STORE_DATA_DIR: dir() } /* 隔离预算账：不写仓库 data/，否则一天内多跑几次全量就把 u1 的影子预算用完（cc 12-10 查 shadow 偶发失败根因） */, deps: { complete, filePath, inputs } });
  assert.ok(r.ok);
  assert.match(seen.messages[1].content, /交房租（到期 .*已过期）/);
  const rows = readShadowLog({ actor: 'u1', filePath });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].model, { speak: true, text: '房租过期了，今天交一下', about: '交房租', reason: '已过期' });
  assert.equal(rows[0].rule.skipped, 'no_subscriptions');
});

test('解析：非法输出不算判断；不说时不留文本', () => {
  assert.equal(parseShadow('随便说点'), null);
  assert.equal(parseShadow('{"speak":"yes"}'), null);
  assert.deepEqual(parseShadow('{"speak":false,"text":"x"}'), { speak: false, text: '', about: '', reason: '' });
  assert.equal(shadowInputs('u', { tasks: [{ name: 'a', status: 'done' }], messages: [], agentText: '' }).tasks, '');
});

test('节流：没信号不调模型；输入没变一小时内不重判', () => {
  const seen = new Map();
  const empty = { tasks: '', recent: '', agentTasks: '' };
  const rule = { sent: 0, skipped: null };
  assert.equal(shadowSkipReason('u', empty, rule, 0, seen), 'no_signal');
  const inp = { tasks: '- 交报告（到期 x）', recent: '', agentTasks: '' };
  assert.equal(shadowSkipReason('u', inp, rule, 0, seen), null);
  assert.equal(shadowSkipReason('u', inp, rule, 5 * 60000, seen), 'unchanged');
  assert.equal(shadowSkipReason('u', { ...inp, recent: '他：在吗' }, rule, 10 * 60000, seen), null);
  assert.equal(shadowSkipReason('u', { ...inp, recent: '他：在吗' }, rule, 10 * 60000 + SHADOW_REJUDGE_MS, seen), null);
});

test('规则结果归一：sent/skipped 是数组；观察期的「规则想发」从 observed 取（交叉验证修）', () => {
  assert.deepEqual(ruleSummary({ ok: true, sent: [{ id: 1 }, { id: 2 }], skipped: [{ id: 3 }], deliveryStatus: 'sent' }),
    { ok: true, skipped: null, sent: 2, wouldPush: 0, dryRun: false, status: 'sent' });
  assert.deepEqual(ruleSummary({ ok: true, dryRun: true, sent: [], observed: [{ wouldPush: true }, { wouldPush: true, duplicate: true }, { wouldPush: false }], deliveryStatus: 'dry_run' }),
    { ok: true, skipped: null, sent: 0, wouldPush: 1, dryRun: true, status: 'dry_run' });
  assert.equal(ruleSummary({ ok: true, skipped: 'consent_blocked' }).skipped, 'consent_blocked');
});
