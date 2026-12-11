// E0 第 4 批（2026-12-11）：「整份读、改、写回」的 JSON 集合 → SQLite 的通用后端【infrastructure】。
// 适用：原来是 { version, <items>: [...] } 一个数组、每次在锁里整体读改写的存储（后台任务等）。
// 做法：表里一行一个条目（主键 = 条目 id），seq 记它在数组里的先后；写入时在一个 IMMEDIATE 事务里
//   读出整份 → 交给原来的改写函数 → 只把变了的行写回（新增 / 改动 / 次序变了 upsert，消失的 delete）。
//   这样上层的改写逻辑一行不用改，跨进程并发由 SQLite 事务保证（比文件锁更稳）。
import { inTx } from './tomorrowDb.js';

export function createSqliteCollection({ db, table, keyOf, actorOf }) {
  const selectAll = () => db.prepare('SELECT ' + 'task_id, seq, body FROM ' + table + ' ORDER BY seq').all();
  const load = () => selectAll().map((r) => JSON.parse(r.body));
  function save(before, after) {
    const prev = new Map(before.map((it, i) => [keyOf(it), { i, json: JSON.stringify(it) }]));
    const seen = new Set();
    const up = db.prepare('INSERT INTO ' + table + '(task_id, actor, seq, body) VALUES (?, ?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET actor = excluded.actor, seq = excluded.seq, body = excluded.body');
    after.forEach((it, i) => {
      const k = keyOf(it); seen.add(k);
      const old = prev.get(k); const json = JSON.stringify(it);
      if (!old || old.json !== json || old.i !== i) up.run(k, String(actorOf(it) || ''), i, json);
    });
    const del = db.prepare('DELETE FROM ' + table + ' WHERE task_id = ?');
    for (const k of prev.keys()) if (!seen.has(k)) del.run(k);
  }
  return {
    read: () => load(),
    /** fn(items) 原地改写（与 JSON 版同一个函数）；返回 { out, changed }。fn 返回 ok:false / none 时不写 */
    update(fn, { shouldSave }) {
      return inTx(db, () => {
        const items = load();
        const before = items.map((x) => JSON.parse(JSON.stringify(x)));
        const holder = { items };
        const out = fn(holder);
        if (shouldSave(out)) save(before, holder.items);
        return out;
      });
    },
    replaceAll(items) { return inTx(db, () => save(load(), items)); },
  };
}
