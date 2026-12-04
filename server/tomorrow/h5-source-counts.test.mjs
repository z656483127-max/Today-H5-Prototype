import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'h5-counts-'));process.env.STORE_DATA_DIR=dir;process.env.TOMORROW_MEMORY_PATH=path.join(dir,'memory.json');process.env.TOMORROW_AUTHN_ENABLED='0';
const {probeH5Sources}=await import('./collect/h5Sources.js');
const nowMs=Date.parse('2026-12-04T12:00:00Z'),env={COLLECT_TYPES:'1'};
test('off does not inspect actor or readers',()=>assert.deepEqual(probeH5Sources(new Proxy({},{get(){throw Error('read');}}),{env:{}}),{enabled:false}));
test('five sources count today only, exclude future, total includes source counts',()=>{
 const readers=Object.fromEntries(['chat','memory','file','voice','mcp'].map(s=>[s,actor=>{assert.equal(actor,'u1');return [{createdAt:'2026-12-04T01:00:00Z'},{at:nowMs+1000},{ts:'2026-12-03T01:00:00Z'}];}]));
 const r=probeH5Sources('u1',{env,nowMs,readers});for(const s of Object.keys(readers))assert.equal(r.sources[s].itemCountToday,1);assert.equal(r.todayTotal,5);
});
test('failed or absent read surfaces return zero plus note rather than active fiction',()=>{
 const readers=Object.fromEntries(['chat','memory','file','voice'].map(s=>[s,()=>{throw Error('unavailable fixture');}]));const r=probeH5Sources('u2',{env,nowMs,readers});for(const s of ['chat','memory','file','voice','mcp']){assert.equal(r.sources[s].itemCountToday,0);assert.equal(r.sources[s].status,'unavailable');assert.ok(r.sources[s].note);}
});
