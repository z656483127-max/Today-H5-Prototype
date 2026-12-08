// A2 主控主动开口·影子：只判断只记日志、不发送；开关关时零调用
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { shadowAfterTick, shadowInputs } from './application/proactiveShadow.js';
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
  const r = await shadowAfterTick('u1', { ok: true, skipped: 'no_subscriptions' }, { env: { TOMORROW_PROACTIVE_SHADOW: '1' }, deps: { complete, filePath, inputs } });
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
