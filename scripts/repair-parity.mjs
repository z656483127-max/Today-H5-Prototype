// Stopped JSON-authoritative copies only. Child processes commit to both real
// stores. Restore the aligned state on success or the pre-repair state on error.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork } from "node:child_process";
import { DatabaseSync, backup } from 'node:sqlite';
import { isDeepStrictEqual as equal } from 'node:util';
import { readMessageSnapshot } from '../server/tomorrow/messageStore.js';
import { readUsageState } from '../server/tomorrow/usageLedger.js';
import { inTx, scopedMirror } from '../server/tomorrow/storage/tomorrowDb.js';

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
  const dbPath = resolve(scopedMirror(process.env.TOMORROW_SQLITE_PATH,root),'tomorrow.sqlite');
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

function runtime(paths, targets, rounds) {
  return new Promise((resolve,reject)=>{
    const env = {...process.env,STORE_DATA_DIR:paths.root,TOMORROW_STORE_MESSAGES:'dual',TOMORROW_STORE_USAGE:'dual'};
    const child=fork(new URL('./parity-runtime.mjs',import.meta.url),[],{env,timeout:120000});
    let report;
    child.on('message',value=>{report=value;});
    child.once('error',reject);
    child.once('close',code=>{
      if (code!==0 || report?.rounds!==rounds) reject(Error('Probe failed: messages or usage'));
      else resolve(report);
    });
    child.send({targets,rounds,expected:paths.dbPath});
  });
}

// Preserve exact usage ids and AUTOINCREMENT even after retention trims events.
function capture(db,name) {
  db.exec(`CREATE TEMP TABLE ${name}_messages AS SELECT * FROM tm_messages;
    CREATE TEMP TABLE ${name}_usage AS SELECT * FROM tm_usage;
    CREATE TEMP TABLE ${name}_seq AS SELECT * FROM sqlite_sequence WHERE name='tm_usage'`);
}

function restore(db,name,files,dest) {
  inTx(db,()=>{
    db.exec(`DELETE FROM tm_messages; INSERT INTO tm_messages SELECT * FROM ${name}_messages;
      DELETE FROM tm_usage; INSERT INTO tm_usage SELECT * FROM ${name}_usage;
      DELETE FROM sqlite_sequence WHERE name='tm_usage';
      INSERT INTO sqlite_sequence SELECT * FROM ${name}_seq`);
    for(const file of files) fs.copyFileSync(path.join(dest,path.basename(file)),file);
  });
}

export async function repairParity(dir, apply) {
  const paths=requireCopy(dir);
  const {root,messages,usage,dbPath}=paths;
  const files=[messages,usage];
  const db=new DatabaseSync(dbPath,{readOnly:!apply});
  const lock=path.join(root,'.parity-repair.lock');
  let locked=false;
  try {
    if(apply){
      fs.writeFileSync(lock,String(process.pid),{flag:'wx'});
      locked=true;
      if(files.some(file=>fs.existsSync(file+'.lock'))) throw Error('Store busy');
    }
    const data=source(messages,usage);
    const before=inspect(db,data);
    console.log(JSON.stringify({dbPath,before,rows:data.rows.length,events:data.events.length}));
    if(!apply) return;
    const dest=fs.mkdtempSync(path.join(root,'before-parity-'));
    console.log('backup',dest);
    for(const file of files) fs.copyFileSync(file,path.join(dest,path.basename(file)));
    await backup(db,path.join(dest,path.basename(dbPath)));
    inTx(db,()=>{
      if(!equal(inspect(db,data),before)) throw Error('Mirror changed during backup');
      capture(db,'original');
      rewrite(db,data,before);
      capture(db,'aligned');
    });
    try {
      const actors=new Map(data.events.map(([a])=>[a,'main']));
      for(const [a,c] of data.rows) if(!actors.has(a)||c==='main') actors.set(a,c);
      const reports=[];
      for(const count of [20,4]){
        const report=await runtime(paths,[...actors],count);
        const current=source(messages,usage);
        const diff=inspect(db,current);
        if(diff.messages || diff.usage || current.rows.length!==data.rows.length+count+(reports.length?20:0))
          throw Error('Persisted runtime mismatch');
        reports.push(report);
      }
      restore(db,'aligned',files,dest);
      const after=inspect(db,data);
      if(after.messages || after.usage || !equal(data,source(messages,usage))) throw Error('Final comparison failed');
      console.log(JSON.stringify({after,...reports[0],restart:reports[1]}));
    } catch(error) {
      restore(db,'original',files,dest);
      throw error;
    }
  } finally {
    db.close();
    if(locked) fs.unlinkSync(lock);
  }
}
