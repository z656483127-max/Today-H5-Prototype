// S3（2026-12-19）：更正「写新值 + 旧值失效」在同一个事务里完成（JSON 与 SQLite 两种后端）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMemoryStore } from './memory.js';

const NOW = Date.UTC(2026, 11, 19, 8, 0, 0);
const fakeRelations = { grouped: () => ({ groups: {} }), upsertMany: () => ({ ok: true }), list: () => ({ ok: true, items: [] }), remove: () => ({ ok: true }) };
// Windows 上 SQLite 句柄在进程退出前不释放，目录统一在最后尽力清理（删不掉不算失败）
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 's3-'));
const dir = () => fs.mkdtempSync(path.join(ROOT, 'c-'));
test.after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* Windows 句柄未释放 */ } });
const stores = {
  json: (d) => createMemoryStore({ filePath: path.join(d, 'memory.json'), mode: 'json', now: () => NOW, fts: false, relationStore: fakeRelations }),
  sqlite: (d) => createMemoryStore({ filePath: path.join(d, 'memory.json'), mode: 'sqlite', dbPath: path.join(d, 't.sqlite'), now: () => NOW, fts: false, relationStore: fakeRelations }),
};
const activeTexts = (mem) => (mem.list({ actor: 'u1', scope: 'global' }).items || []).filter((f) => f.expiresAt == null).map((f) => f.text).sort();

for (const [kind, make] of Object.entries(stores)) {
  test(`${kind}：带 supersedes 写新值时，旧值在同一次写入里失效，并留下原因`, () => {
    const d = dir(); const mem = make(d);
    const old = mem.saveAs('chat', 'u1', { text: '他在上海工作', scope: 'global', certainty: 'stated', source: 'test' });
    assert.ok(old.ok, JSON.stringify(old));
    const r = mem.saveAs('chat', 'u1', { text: '他在杭州上班', scope: 'global', certainty: 'stated', source: 'test', supersedes: [{ factId: old.fact.factId, reason: '新说法更正（工作）' }] });
    assert.ok(r.ok);
    assert.ok((r.slotUpdates || []).some((u) => u.factId === old.fact.factId && u.op === 'supersede'));
    assert.deepEqual(activeTexts(mem), ['他在杭州上班']);
    const prev = mem.profileSnapshot('u1').state.facts.find((f) => f.factId === old.fact.factId);
    assert.equal(prev.supersededBy, 'statement');
    assert.match(prev.supersededNote.reason, /更正/);
  });

  test(`${kind}：新值写不进（校验失败）→ 旧值不动；别人的、已失效的、不存在的 id 一律跳过`, () => {
    const d = dir(); const mem = make(d);
    const old = mem.saveAs('chat', 'u1', { text: '他在上海工作', scope: 'global', certainty: 'stated', source: 'test' });
    const other = mem.saveAs('chat', 'u2', { text: '她在北京工作', scope: 'global', certainty: 'stated', source: 'test' });
    const bad = mem.saveAs('chat', 'u1', { text: '', scope: 'global', supersedes: [{ factId: old.fact.factId }] });
    assert.equal(bad.ok, false);
    assert.deepEqual(activeTexts(mem), ['他在上海工作'], '新值没写进，旧值保持有效');
    const r = mem.saveAs('chat', 'u1', { text: '他喜欢喝拿铁', scope: 'global', certainty: 'stated', source: 'test', supersedes: [{ factId: other.fact.factId }, { factId: 'fact-nope' }] });
    assert.ok(r.ok);
    assert.ok((mem.list({ actor: 'u2', scope: 'global' }).items || []).every((f) => f.expiresAt == null), '不能顶掉别人的事实');
  });
}
