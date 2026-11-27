import {test} from 'node:test';
import assert from 'node:assert/strict';
import {briefOf} from './brief.js';
test('brief uses persisted result evidence and provenance',()=>{const b=briefOf({id:'t',description:'wrong',result:{title:'ok',evidence:{quotes:['quote'],sourceText:'original'},uncertainties:['time?'],runId:'r'}});assert.deepEqual(b.evidence,['quote']);assert.equal(b.source.text,'original');assert.equal(b.source.runId,'r');assert.deepEqual(b.uncertainties,['time?']);});
test('missing uncertainty is distinct from an empty recorded list',()=>{assert.equal(briefOf({id:'t'}).uncertaintyRecorded,false);assert.equal(briefOf({id:'t',result:{uncertainties:[]}}).uncertaintyRecorded,true);assert.equal(briefOf({id:'t',description:'not provenance'}).source.text,null);});
