// 批次 C：模型侧记忆写工具（对齐 xagent update/forget 口径）——逐字 quote 防误改 + 版本 CAS + 写工具接线。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMemoryStore } from '../memory.js';
import { updateMemoryByTool, forgetMemoryByTool } from './memoryTools.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-tools-'));
const store = createMemoryStore({ filePath: path.join(dir, 'memory.json'), now: () => Date.now(), fts: false });

function seed(text, extra = {}) {
  const r = store.save('u', { text, scope: 'global', ...extra });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.fact;
}

test('update：quote 逐字命中 → 更正成功（版本 +1）', () => {
  const f = seed('他喜欢吃辣');
  const r = updateMemoryByTool({ actor: 'u', factId: f.factId, quote: '喜欢吃辣', text: '他不吃辣了' }, { store });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.fact.text, '他不吃辣了');
  assert.equal(r.fact.version, f.version + 1);
});

test('update：quote 不逐字 → 拒绝且原文不变', () => {
  const f = seed('他住在杭州');
  const r = updateMemoryByTool({ actor: 'u', factId: f.factId, quote: '他住在上海', text: '他住在深圳' }, { store });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'memory.quote_mismatch');
  const after = store.list({ actor: 'u', scope: 'global' }).items.find((x) => x.factId === f.factId);
  assert.equal(after.text, '他住在杭州');
});

test('update：版本过期 → version_conflict；推断类 → immutable', () => {
  const f = seed('他养了一只猫');
  const stale = updateMemoryByTool({ actor: 'u', factId: f.factId, quote: '养了一只猫', text: '他养了两只猫', version: 99 }, { store });
  assert.equal(stale.code, 'memory.version_conflict');
  const inf = seed('他可能爱喝茶', { certainty: 'inferred' });
  const blocked = updateMemoryByTool({ actor: 'u', factId: inf.factId, quote: '喝茶', text: '他爱喝咖啡' }, { store });
  assert.equal(blocked.code, 'memory.immutable_inferred');
});

test('forget：quote 逐字 → 删除；quote 不符 → 拒绝', () => {
  const f = seed('他讨厌香菜');
  const bad = forgetMemoryByTool({ actor: 'u', factId: f.factId, quote: '讨厌韭菜' }, { store });
  assert.equal(bad.code, 'memory.quote_mismatch');
  const ok = forgetMemoryByTool({ actor: 'u', factId: f.factId, quote: '讨厌香菜' }, { store });
  assert.equal(ok.ok, true);
  assert.equal(store.list({ actor: 'u', scope: 'global' }).items.some((x) => x.factId === f.factId), false);
});

test('主题域事实也能被改/删（2026-12-13 逻辑排查：此前只查 global，模型能搜到却改不动）', () => {
  const r0 = store.save('u', { text: '成都项目要下周交付', scope: 'theme', theme: '成都项目' });
  assert.equal(r0.ok, true, JSON.stringify(r0));
  const f = r0.fact;
  const up = updateMemoryByTool({ actor: 'u', factId: f.factId, quote: '成都项目要下周交付', text: '成都项目改到月底交付' }, { store });
  assert.equal(up.ok, true, JSON.stringify(up));
  assert.equal(up.fact.text, '成都项目改到月底交付');
  const del = forgetMemoryByTool({ actor: 'u', factId: f.factId, quote: '成都项目改到月底交付' }, { store });
  assert.equal(del.ok, true, JSON.stringify(del));
});

test('工具接线：executeTool 分发到 ctx.memoryUpdate/memoryForget，返回人话回执', async () => {
  const { executeTool } = await import('../../../lib/tools.js');
  const calls = [];
  const ctx = {
    memoryUpdate: async (args) => { calls.push(['update', args]); return { ok: true, fact: { factId: 'f1', text: '新说法' }, version: 3, previous: '旧说法' }; },
    memoryForget: async (args) => { calls.push(['forget', args]); return { ok: true, factId: 'f2', text: '要被忘掉的' }; },
  };
  const u = await executeTool('update_memory', { factId: 'f1', quote: '旧说法', text: '新说法' }, ctx);
  assert.equal(u.ok, true);
  assert.match(u.text, /已更正为：新说法/);
  const d = await executeTool('forget_memory', { factId: 'f2', quote: '要被忘掉的' }, ctx);
  assert.equal(d.ok, true);
  assert.match(d.text, /已忘掉这条/);
  assert.deepEqual(calls.map((c) => c[0]), ['update', 'forget']);
});
