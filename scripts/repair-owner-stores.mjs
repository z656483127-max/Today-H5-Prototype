// Offline only. node scripts/repair-owner-stores.mjs labels|parity /absolute/data [--apply]
// Stop writers first. Only use parity on a JSON-authoritative mirror, never a sqlite primary.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { createMemoryStore } from '../server/tomorrow/memory.js';
import { inferLabels } from '../server/tomorrow/memory/goal.js';
import { TOPICS } from '../server/tomorrow/memory/topics.js';
import { saveSubmittedFact } from '../server/store/memoryFacts.js';
import { importMessagesToSqlite } from '../server/tomorrow/messageStore.js';
import { importUsageToSqlite } from '../server/tomorrow/usageLedger.js';

const [action, dir, flag] = process.argv.slice(2);
if (!dir || !path.isAbsolute(dir) || !['labels','parity'].includes(action) ||
    (flag && flag !== '--apply')) throw Error('Expected labels|parity /absolute/data [--apply]');
const apply = flag === '--apply';
const file = name => path.join(dir, name);
const read = name => JSON.parse(fs.readFileSync(file(name),'utf8'));
function snapshot(names) {
  const dest = fs.mkdtempSync(file('before-' + action + '-'));
  for (const name of names) {
    if (fs.existsSync(file(name + '.lock'))) throw Error('Store busy');
    fs.copyFileSync(file(name), path.join(dest,name),fs.constants.COPYFILE_EXCL);
  }
  console.log('backup', dest);
  return dest;
}
if (action === 'labels') {
  const { facts } = read('memory.json');
  const store = createMemoryStore({filePath:file('memory.json'),mode:'json',fts:false});
  const owners = new Set(facts.map(f => f.actor));
  const batches = new Map();
  let eligible = 0, tagged = 0, changes = 0;
  for (const actor of owners) {
    const result = store.list({actor,scope:'global'});
    if (!result.ok) throw Error('Invalid owner store');
    const batch = [];
    for (const row of result.items) {
      if (!['fact','goal'].includes(row.type) || row.certainty === 'denied') continue;
      eligible++;
      if (row.topic) tagged++;
      const labels = inferLabels(row.text,row.subject);
      const topic = row.topic || labels.topic || (labels.goal && '其他');
      if (!TOPICS.includes(topic) || (row.topic && (!labels.goal || row.type === 'goal'))) continue;
      batch.push({factId:row.factId,topic,goal:labels.goal});
      changes++;
    }
    if (batch.length) batches.set(actor,batch);
  }
  console.log({apply, eligible, tagged, changes});
  if (apply && changes) {
    snapshot(['memory.json']);
    for (const [actor, batch] of batches) {
      const result = saveSubmittedFact(store,actor,batch,{maintenanceLabels:true});
      if (!result.ok || result.labeled.length !== batch.length) throw Error('Partial label update');
    }
  }
} else {
  const dbPath = file('tomorrow.sqlite');
  const { conversations } = read('messages.json');
  const { actors } = read('usage.json');
  if (!conversations.length || !Object.keys(actors).length ||
      !Object.values(actors).every(v => Array.isArray(v.events))) throw Error('Missing or invalid source');
  console.log({apply, conversations:conversations.length, actors:Object.keys(actors).length});
  if (apply) {
    const dest = snapshot(['messages.json','usage.json']);
    const db = new DatabaseSync(dbPath,{readOnly:true});
    try { await backup(db,path.join(dest,'tomorrow.sqlite')); } finally { db.close(); }
    const messages = importMessagesToSqlite({filePath:file('messages.json'),dbPath,resync:true});
    if (!messages.ok) throw Error('Message sync failed');
    const usage = importUsageToSqlite({env:{STORE_DATA_DIR:dir,TOMORROW_SQLITE_PATH:dbPath},resync:true});
    if (!usage.ok) throw Error('Usage sync failed');
    console.log({messages,usage});
  }
}
