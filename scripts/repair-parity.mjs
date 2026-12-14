// Offline, JSON-authoritative copies only. All SQL changes and dual probes
// share one transaction. Probe writes to JSON use disposable snapshots.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync, backup } from 'node:sqlite';
import { isDeepStrictEqual as equal } from 'node:util';
import { createMessageStore, readMessageSnapshot } from '../server/tomorrow/messageStore.js';
import { recordUsage, readUsageState } from '../server/tomorrow/usageLedger.js';
import { withRepairTransaction } from '../server/tomorrow/storage/tomorrowDb.js';
import { parityStats } from '../server/tomorrow/storage/parity.js';

function requireCopy(dir) {
  const production = /(?:^|[\\/])todaycap[\\/]view-data(?:[\\/]|$)/i;
  if (production.test(dir)) throw Error('Production path forbidden');
  const root = fs.realpathSync(dir);
  const rel = path.relative(fs.realpathSync(os.tmpdir()), root);
  if (production.test(root) || !rel || rel.startsWith('..') || path.isAbsolute(rel))
    throw Error('Use a disposable copy below the OS temporary directory');
  if (process.env.STORE_DATA_DIR && path.relative(fs.realpathSync(process.env.STORE_DATA_DIR),root))
    throw Error('STORE_DATA_DIR differs from copy');
  const resolve = (value, fallback) => {
    const file = value || path.join(root,fallback);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || path.relative(root,path.dirname(fs.realpathSync(file))))
      throw Error('Expected an unlinked regular file in the copy');
    return fs.realpathSync(file);
  };
  const messages = resolve(process.env.TOMORROW_MESSAGES_PATH,'messages.json');
  const usage = resolve(process.env.TOMORROW_USAGE_PATH,'usage.json');
  const dbPath = resolve(process.env.TOMORROW_SQLITE_PATH,'tomorrow.sqlite');
  // An operator's CLI may not inherit the service environment. Never silently
  // certify the default DB when a second mirror exists in the same copy.
  if (!process.env.TOMORROW_SQLITE_PATH) {
    for (const name of fs.readdirSync(root)) {
      if (!/\.(sqlite3?|db)$/i.test(name)) continue;
      const candidate = resolve(null,name);
      if (candidate === dbPath) continue;
      const other = new DatabaseSync(candidate,{readOnly:true});
      try {
        if (other.prepare("SELECT 1 FROM sqlite_schema WHERE name IN ('tm_messages','tm_usage')").get())
          throw Error('Multiple mirrors: specify TOMORROW_SQLITE_PATH for the copied instance');
      } finally { other.close(); }
    }
  }
  for (const ext of ['-wal','-shm','-journal']) {
    if (fs.existsSync(dbPath+ext)) resolve(dbPath+ext);
  }
  if (new Set([messages,usage,dbPath]).size !== 3) throw Error('Paths overlap');
  return {root,messages,usage,dbPath};
}

function source(messages, usage) {
  const msg = readMessageSnapshot(messages);
  const ledger = readUsageState({TOMORROW_USAGE_PATH:usage,TOMORROW_STORE_USAGE:'json'});
  if (!msg.ok || !ledger.ok || ledger.missing || !msg.state.conversations.length ||
      !ledger.state.actors || Array.isArray(ledger.state.actors) || !Object.keys(ledger.state.actors).length)
    throw Error('Invalid or empty JSON source');
  const rows = msg.state.conversations.flatMap(({actor,conversationId,items}) =>
    items.map((item,i) => [actor,conversationId,i+1,item.id,item.role,item.ts,item]));
  const events = Object.entries(ledger.state.actors).flatMap(([actor,part]) => {
    if (!Array.isArray(part.events)) throw Error('Invalid usage source');
    return part.events.map(event => [actor, Number(event.at)||0,event]);
  });
  if (!rows.length || !events.length) throw Error('Refusing empty source');
  return { rows, events };
}

function inspect(db, { rows,events }) {
  const expected = new Map(rows.map(row => [JSON.stringify(row.slice(0,3)),row]));
  let messages = 0;
  for (const row of db.prepare('SELECT * FROM tm_messages').iterate()) {
    const key = JSON.stringify([row.actor,row.conversation_id,row.seq]);
    const wanted = expected.get(key);
    expected.delete(key);
    if (!wanted || !equal(wanted,[row.actor,row.conversation_id,row.seq,row.id,row.role,row.ts,JSON.parse(row.body)])) messages++;
  }
  const actual = new Map();
  for (const {actor,at,body} of db.prepare('SELECT actor,at,body FROM tm_usage ORDER BY id').iterate()) {
    if (!actual.has(actor)) actual.set(actor,[]);
    actual.get(actor).push([actor,at,JSON.parse(body)]);
  }
  let usage = 0;
  // Match usageLedger's byte-sensitive event order, including object key order.
  for (const event of events) {
    if (JSON.stringify(actual.get(event[0])?.shift()) !== JSON.stringify(event)) usage++;
  }
  for (const list of actual.values()) usage += list.length;
  return { messages:messages + expected.size, usage };
}

function rewrite(db, data, diff) {
  if (diff.messages) {
    db.exec('DELETE FROM tm_messages');
    const insert = db.prepare('INSERT INTO tm_messages(actor,conversation_id,seq,id,role,ts,body) VALUES (?,?,?,?,?,?,?)');
    for (const [actor,conv,seq,id,role,ts,item] of data.rows)
      insert.run(actor,conv,seq,id,role,ts,JSON.stringify(item));
  }
  if (diff.usage) {
    db.exec('DELETE FROM tm_usage');
    const insert = db.prepare('INSERT INTO tm_usage(actor,at,body) VALUES (?,?,?)');
    for (const [actor,at,event] of data.events) insert.run(actor,at,JSON.stringify(event));
  }
}

function probe(db, paths, data) {
  const { root, messages, usage, dbPath } = paths;
  const scratch = fs.mkdtempSync(path.join(root,'probe-'));
  try {
    const filePath = path.join(scratch,'messages.json');
    const usagePath = path.join(scratch,'usage.json');
    fs.copyFileSync(messages,filePath);
    fs.copyFileSync(usage,usagePath);
    const env = {TOMORROW_USAGE_PATH:usagePath,TOMORROW_STORE_USAGE:'dual',TOMORROW_SQLITE_PATH:dbPath};
    const store = createMessageStore({mode:'dual',filePath,dbPath});
    const targets = [...new Set([...data.rows,...data.events].map(row => row[0]))];
    const first = Object.fromEntries(['messages','usage'].map(key=>[key,parityStats(key)]));
    db.exec('SAVEPOINT parity_probe');
    for (let i=0;i<20;i++) {
      const actor = targets[i % targets.length];
      const conversationId = data.rows.find(row=>row[0]===actor)?.[1] || 'main';
      const result = store.append({actor,conversationId,id:randomUUID(),role:'user',text:'offline parity probe'});
      if (!result.ok || !recordUsage({actor,kind:'chat',env}).ok) throw Error('Probe write failed');
      store.userEpisodes({actor});
      if (!readUsageState(env,{actor}).ok) throw Error('Probe read failed');
    }
    const stats = {};
    for (const key of Object.keys(first)) {
      const current = parityStats(key);
      const delta = field => current[field]-first[key][field];
      stats[key] = {reads:delta('reads'),writes:delta('writes'),mismatches:delta('mismatches')};
      if (stats[key].reads!==20 || stats[key].writes!==20 || stats[key].mismatches) throw Error('Probe failed: '+key);
    }
    db.exec('ROLLBACK TO parity_probe; RELEASE parity_probe');
    return stats;
  } finally { fs.rmSync(scratch,{recursive:true,force:true}); }
}

export async function repairParity(dir, apply) {
  const paths = requireCopy(dir);
  const {root,messages,usage,dbPath} = paths;
  const locks = [];
  const db = new DatabaseSync(dbPath,{readOnly:!apply});
  try {
    if (apply) for (const file of [messages,usage]) {
      const lock = file+'.lock';
      fs.writeFileSync(lock,String(process.pid),{flag:'wx'});
      locks.push(lock);
    }
    const data = source(messages,usage);
    const before = inspect(db,data);
    console.log(JSON.stringify({dbPath,before,rows:data.rows.length,events:data.events.length}));
    if (!apply) return;
    const dest = fs.mkdtempSync(path.join(root,'before-parity-'));
    console.log('backup',dest);
    for (const file of [messages,usage]) fs.copyFileSync(file,path.join(dest,path.basename(file)));
    await backup(db,path.join(dest,path.basename(dbPath)));
    const result = withRepairTransaction(dbPath,db,()=>{
      if (!equal(inspect(db,data),before)) throw Error('Mirror changed during backup');
      rewrite(db,data,before);
      const stats = probe(db,paths,data);
      const after = inspect(db,data);
      if (after.messages || after.usage || !equal(data,source(messages,usage))) throw Error('Final comparison failed');
      return {after,rounds:20,storeParity:stats};
    });
    console.log(JSON.stringify(result));
  } finally {
    db.close();
    for (const lock of locks) fs.unlinkSync(lock);
  }
}
