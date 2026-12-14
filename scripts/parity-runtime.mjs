// Only invoked by repair-parity with an offline, validated copy.
import {randomUUID} from 'node:crypto';
import {createMessageStore} from '../server/tomorrow/messageStore.js';
import {recordUsage,readUsageState} from '../server/tomorrow/usageLedger.js';
import {parityStats} from '../server/tomorrow/storage/parity.js';
import {openTomorrowDb} from '../server/tomorrow/storage/tomorrowDb.js';
import fs from 'node:fs';
import path from 'node:path';

process.once('message', ({targets,rounds,expected}) => {
  const store = createMessageStore();
  const db = openTomorrowDb();
  const actual = db.prepare('PRAGMA database_list').get().file;
  if (path.relative(expected,fs.realpathSync(actual))) throw Error('Wrong runtime database');
  const find = db.prepare('SELECT seq FROM tm_messages WHERE actor=? AND conversation_id=? AND id=?');
  for(let i=0;i<rounds;i++){
    const [actor,conversationId] = targets[i%targets.length];
    const id=randomUUID();
    const write=store.append({actor,conversationId,id,role:'user',text:'offline parity check'});
    if (!write.ok || !find.get(actor,conversationId,id) || !recordUsage({actor,kind:'chat'}).ok)
      throw Error('Probe failed: messages or usage write');
    if (!store.list({actor,conversationId}).ok || !readUsageState(process.env,{actor}).ok)
      throw Error('Probe read failed');
    store.userEpisodes({actor});
    if (parityStats('messages').mismatches || parityStats('usage').mismatches)
      throw Error('Runtime parity mismatch');
  }
  const stats=parityStats();
  for (const key of ['messages','usage']) {
    const p=stats[key];
    if (!p || p.writes!==rounds || p.reads!==(key==='messages'?2:1)*rounds || p.mismatches)
      throw Error('Missing dual operations: '+key);
  }
  process.send({rounds,storeParity:stats});
});
