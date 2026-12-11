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

// E0 第 2 批（2026-12-11）记忆迁移：同一个表里装多个集合（collection 列区分），做法与单集合版一致。
// specs = { 集合名: { keyOf(item, index), actorOf(item) } }；读出 { 集合名: [...] }，每集合按 seq 保持原顺序。
// 供 memory.js 的「整份 state 读写」使用：read() 出全部集合，save(before, after) 只写变了的行，replaceAll() 全量对齐（导入/--resync）。
export function createSqliteCollectionSet({ db, table, specs }) {
  const names = Object.keys(specs);
  const blank = () => Object.fromEntries(names.map((name) => [name, []]));
  const load = () => {
    const out = blank();
    const rows = db.prepare('SELECT collection, key, body FROM ' + table + ' ORDER BY collection, seq').all();
    for (const row of rows) if (out[row.collection]) out[row.collection].push(JSON.parse(row.body));
    return out;
  };
  function save(before, after) {
    const up = db.prepare('INSERT INTO ' + table + '(collection, key, actor, seq, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT(collection, key) DO UPDATE SET actor = excluded.actor, seq = excluded.seq, body = excluded.body');
    const del = db.prepare('DELETE FROM ' + table + ' WHERE collection = ? AND key = ?');
    for (const name of names) {
      const spec = specs[name];
      const prev = new Map((before[name] || []).map((item, i) => [String(spec.keyOf(item, i)), { i, json: JSON.stringify(item) }]));
      const seen = new Set();
      (after[name] || []).forEach((item, i) => {
        const key = String(spec.keyOf(item, i)); seen.add(key);
        const old = prev.get(key); const json = JSON.stringify(item);
        if (!old || old.json !== json || old.i !== i) up.run(name, key, String(spec.actorOf(item) || ''), i, json);
      });
      for (const key of prev.keys()) if (!seen.has(key)) del.run(name, key);
    }
  }
  return {
    read: load,
    save,
    /** 全量对齐（导入 / --resync）：一个事务内清空本表再整份写入 */
    replaceAll(all) {
      return inTx(db, () => {
        db.prepare('DELETE FROM ' + table).run();
        const ins = db.prepare('INSERT INTO ' + table + '(collection, key, actor, seq, body) VALUES (?, ?, ?, ?, ?)');
        for (const name of names) (all[name] || []).forEach((item, i) => ins.run(name, String(specs[name].keyOf(item, i)), String(specs[name].actorOf(item) || ''), i, JSON.stringify(item)));
      });
    },
    /** 与单集合版同签名：fn({ 集合名: [...] }) 原地改写；fn 返回 ok:false / none 时不写 */
    update(fn, { shouldSave }) {
      return inTx(db, () => {
        const items = load();
        const before = JSON.parse(JSON.stringify(items));
        const out = fn(items);
        if (shouldSave(out)) save(before, items);
        return out;
      });
    },
  };
}
