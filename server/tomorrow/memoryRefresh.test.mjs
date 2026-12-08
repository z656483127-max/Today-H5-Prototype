// B2 #48 持续刷新测试：refresh 走既有 save CAS（version+1）、lastRefreshedAt 更新、置信 note 追加、taboo 保持、陈旧版本 conflict。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMemoryStore } from './memory.js';
import { refresh } from './memoryRefresh.js';

function store() { return createMemoryStore({ filePath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mrefresh-')), 'memory.json'), now: () => 1000 }); }

test('refresh：version+1、lastRefreshedAt 更新、置信 note 追加进 source', () => {
  const s = store();
  const f = s.save('a', { text: '供应商按含税价沟通', scope: 'global', source: '来自对话', lastRefreshedAt: 100 }).fact;
  assert.equal(f.version, 1);
  const r = refresh(s, 'a', f.factId, 1, { evidence: '报价单确认 13%', now: 5000 });
  assert.equal(r.ok, true);
  assert.equal(r.fact.version, 2, 'version+1');
  assert.equal(r.fact.lastRefreshedAt, 5000, 'lastRefreshedAt 更新');
  assert.ok(r.fact.source.includes('[刷新] 报价单确认 13%'), '置信 note 追加');
  assert.equal(r.fact.text, '供应商按含税价沟通', '文本不变');
  const again = refresh(s, 'a', f.factId, 2, { now: 6000 });
  assert.equal(again.ok, true);
  assert.equal(again.fact.version, 3);
  assert.ok(again.fact.source.includes('[刷新] 无新证据（仅重置信）'), '无证据刷新 note');
});

test('refresh：CAS 兼容——陈旧版本 conflict、非法 version invalid_input、缺失 not_found', () => {
  const s = store();
  const f = s.save('a', { text: 'x', scope: 'global' }).fact;
  assert.equal(refresh(s, 'a', f.factId, 99).code, 'conflict', '陈旧版本 conflict');
  assert.equal(refresh(s, 'a', f.factId, 0).code, 'invalid_input');
  assert.equal(refresh(s, 'a', 'missing-id', 1).code, 'not_found');
  assert.equal(refresh(s, 'b', f.factId, 1).code, 'forbidden');
  assert.equal(refresh(s, 'a', '', 1).code, 'invalid_input');
});

test('refresh：taboo 记忆刷新后仍 taboo（type 保持、decay 字段保留）', () => {
  const s = store();
  const f = s.save('a', { text: '不再提旧项目', scope: 'global', type: 'taboo', decay: 0.5, lastRefreshedAt: 10 }).fact;
  const r = refresh(s, 'a', f.factId, f.version, { evidence: '用户再次确认边界', now: 900 });
  assert.equal(r.ok, true);
  assert.equal(r.fact.type, 'taboo', 'type 保持 taboo');
  assert.equal(r.fact.decay, 0.5, 'decay 字段保留');
  assert.equal(r.fact.lastRefreshedAt, 900);
});
