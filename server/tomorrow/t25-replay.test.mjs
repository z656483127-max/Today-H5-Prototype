// Independent regressions from consumer review; no production function mocks.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't25-independent-replay-'));
Object.assign(process.env, {
  STORE_BACKEND:'sqlite', STORE_DATA_DIR:dir, LEGACY_STORE_DIR:dir,
  P5_STORE_PATH:path.join(dir,'p5.sqlite'), TOMORROW_EXTRACT_PATH:path.join(dir,'extract.json'),
  TOMORROW_STATE_PATH:path.join(dir,'feedback.json'), TOMORROW_AUTHN_ENABLED:'0',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED:'1', SCHEDULER_ENABLED:'0',
});
const { addPending, listPending, removePending } = await import('./extractStore.js');
const { recordEvent, deleteEvent } = await import('./events/record.js');
const { ensureSqlite } = await import('../store/sqlite.js');
const { getPublishedSource } = await import('./candidatePipeline.js');
const { EVIDENCE_TTL_MS } = await import('./evidenceChain.js');
const iso = time => new Date(time).toISOString();
const count = (table, actor) => ensureSqlite().prepare('SELECT COUNT(*) AS n FROM ' + table + ' WHERE actor=?').get(actor).n;
after(() => {
  globalThis.__todaySqlite?.close(); delete globalThis.__todaySqlite;
  fs.rmSync(dir,{recursive:true,force:true});
});

test('explicit event deletion cleans candidate copies and does not delete another owner source', () => {
  const event={channel:'memory',text:'需要真删的来源',sourceKey:'delete-source',recordedAt:iso(Date.now())};
  const a=recordEvent({...event,actor:'delete-a'}),b=recordEvent({...event,actor:'delete-b'});
  assert.equal(a.candidateAdmission.ok,true); assert.equal(b.candidateAdmission.ok,true);
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED='0';
  try {assert.equal(deleteEvent({actor:'delete-a',eventId:a.eventId}).ok,true);}
  finally {process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED='1';}
  for (const table of ['tomorrow_admission_candidates','tomorrow_candidate_routes','tomorrow_route_queue','tomorrow_event_candidate_sources']) {
    assert.equal(count(table,'delete-a'),0); assert.equal(count(table,'delete-b'),1);
  }
  assert.equal(recordEvent({...event,actor:'delete-a'}).ok,false);
  assert.equal(count('tomorrow_candidate_routes','delete-a'),0);
});

test('独立反例：未撤回的抽取候选过期后同源重放须显式拒绝，不能沿用旧 queue 成功回执', t => {
  const actor='review-expired-extract', now=Date.now();
  const options={originText:'记住本次待确认事实',originId:'immutable-turn',observedAt:iso(now)};
  assert.equal(addPending(actor,[{text:'本次待确认事实'}],options).ok,true);
  const before=listPending(actor)[0];
  t.mock.method(Date,'now',()=>now+EVIDENCE_TTL_MS+1);
  const result=addPending(actor,[{text:'本次待确认事实'}],options);
  assert.equal(result.ok,false,JSON.stringify(result));
  assert.equal(result.reasonCode,'refused_stale');
  assert.equal(listPending(actor).length,0, 'expired candidates are not offered for confirmation');
  const stored=JSON.parse(fs.readFileSync(process.env.TOMORROW_EXTRACT_PATH,'utf8')).pending.filter(p=>p.actor===actor);
  assert.equal(stored.length,1);
  assert.equal(stored[0].id,before.id);
  assert.equal(stored[0].at,before.at);
  assert.equal(count('tomorrow_candidate_routes',actor),1);
});

test('独立反例：用户移除待确认项后同源重放不得复活，另一账号仍可新增', () => {
  const actor='review-withdrawn-extract';
  const options={originText:'记住同源重放事实',originId:'withdrawn-turn',observedAt:iso(Date.now())};
  const facts=[{text:'同源重放事实'}];
  assert.equal(addPending(actor,facts,options).ok,true);
  const before=listPending(actor)[0];
  assert.equal(removePending(actor,before.id).removed,true);
  const result=addPending(actor,facts,options);
  assert.equal(result.ok,false,JSON.stringify(result));
  assert.equal(listPending(actor).length,0);
  assert.equal(addPending('review-withdrawn-other',facts,options).ok,true);
  assert.equal(listPending('review-withdrawn-other').length,1);
});

test('独立反例：事件派生首次失败后重试不能用新 TTL 延长旧来源有效期', t => {
  const actor='review-event-expiry',now=Date.now();
  const input={actor,channel:'chat',text:'来源事实',sourceKey:'source-with-failed-publication',
    recordedAt:iso(now),freshUntil:iso(now+60_000)};
  const db=ensureSqlite();
  db.exec("CREATE TEMP TRIGGER fail_independent_event BEFORE INSERT ON tomorrow_route_queue WHEN NEW.actor='review-event-expiry' BEGIN SELECT RAISE(ABORT,'synthetic publication failure'); END");
  let first;
  try {first=recordEvent(input);} finally {db.exec('DROP TRIGGER fail_independent_event');}
  assert.equal(first.ok,true);
  assert.equal(first.candidateAdmission.ok,false);
  assert.equal(count('tomorrow_events',actor),1);
  assert.equal(count('tomorrow_candidate_routes',actor),0);
  t.mock.method(Date,'now',()=>now+120_000);
  const retry=recordEvent({...input,freshUntil:iso(now+86_400_000)});
  assert.equal(retry.eventId,first.eventId);
  assert.equal(retry.candidateAdmission.ok,false,JSON.stringify(retry));
  assert.equal(retry.candidateAdmission.reasonCode,'refused_stale');
  assert.equal(getPublishedSource({actor,sourceKind:'event',sourceId:retry.eventId}).publication.payload.freshUntil,input.freshUntil);
  assert.equal(count('tomorrow_route_queue',actor),0);
});

test('独立反例：抽取批次后项拒绝时 pending 零提交，已派生回执如实区分', () => {
  const actor='review-partial-extract',options={originText:'本轮抽取原文',originId:'partial-turn',observedAt:iso(Date.now())};
  const tasksBefore=ensureSqlite().prepare('SELECT COUNT(*) AS n FROM tasks').get().n;
  const result=addPending(actor,[{text:'首条有效事实'},{text:'x'.repeat(32769)}],options);
  assert.equal(result.ok,false);
  assert.equal(result.added,0);
  assert.equal(listPending(actor).length,0);
  assert.equal(result.candidateAdmissions.length,2);
  assert.equal(result.candidateAdmissions[0].ok,true);
  assert.equal(result.candidateAdmissions[1].ok,false);
  assert.equal(count('tomorrow_route_queue',actor),1);
  assert.equal(ensureSqlite().prepare('SELECT COUNT(*) AS n FROM tasks').get().n,tasksBefore);
});
