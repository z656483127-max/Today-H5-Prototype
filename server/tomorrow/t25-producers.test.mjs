import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {registerHooks} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';

const dir = fs.mkdtempSync(path.join(os.tmpdir(),'t25-producers-'));
const extractFile = path.join(dir,'extract.json');
const suppressionFile = path.join(dir,'suppression.json');
Object.assign(process.env,{
  STORE_BACKEND:'sqlite',STORE_DATA_DIR:dir,LEGACY_STORE_DIR:dir,
  P5_STORE_PATH:path.join(dir,'p5.sqlite'),TOMORROW_MEMORY_PATH:path.join(dir,'memory.json'),
  TOMORROW_EXTRACT_PATH:extractFile,TOMORROW_SUPPRESSION_PATH:suppressionFile,
  TOMORROW_STATE_PATH:path.join(dir,'feedback.json'),TOMORROW_AUTHN_ENABLED:'0',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED:'1',SCHEDULER_ENABLED:'0',
  TOMORROW_MESSAGES_PATH:path.join(dir,'messages.json'),P5_SESSION_SECRET:'t25-producer-isolated-secret',
  TOMORROW_DEMO_ACTOR:'chat-admission',REAL_MODEL_ENABLED:'0',TOMORROW_EXTRACT_MODEL:'0',
});
const {store} = await import('../store/index.js');
const {ensureSqlite} = await import('../store/sqlite.js');
const {acceptRun,confirmRun,recoverRun} = await import('./runService.js');
const {recordEvent} = await import('./events/record.js');
const {addPending,listPending} = await import('./extractStore.js');
const {createSuppressionStore} = await import('./suppression.js');
const {planTaskId} = await import('./planService.js');
const {getPublishedSource} = await import('./candidatePipeline.js');
const db = ensureSqlite();
after(()=>{db.close();delete globalThis.__todaySqlite;fs.rmSync(dir,{recursive:true,force:true});});
const count = (table,actor) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE actor=?`).get(actor).n;
const accept = (actor,operationId) => acceptRun(store,{actor,operationId,text:'明天上午整理项目方案'});
const confirm = (actor,accepted) => confirmRun(store,{actor,runId:accepted.run.id,draftVersion:accepted.draftVersion});

test('关闭分支不增候选、路由或回执字段，原三种生产者仍按既有行为运行',async()=>{
  process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED='0';
  try {
    const actor='disabled';
    const done=await confirm(actor,accept(actor,'disabled-plan'));
    assert.equal(done.ok,true);
    assert.equal(Object.hasOwn(done,'candidateAdmission'),false);
    const event=recordEvent({actor,channel:'chat',text:'原事件',sourceKey:'off'});
    assert.equal(event.ok,true);
    assert.equal(Object.hasOwn(event,'candidateAdmission'),false);
    assert.deepEqual(addPending(actor,[{text:'没有提供原文的旧候选'}]),{ok:true,added:1});
    assert.equal(count('tomorrow_candidate_routes',actor),0);
    assert.equal(count('tomorrow_admission_candidates',actor),0);
  } finally {process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED='1';}
});

test('计划确认、重复确认、恢复均使用同一持久候选与冻结证据，不重执行',async()=>{
  const actor='plan-normal',accepted=accept(actor,'plan-normal');
  const first=await confirm(actor,accepted);
  assert.equal(first.ok,true);
  assert.equal(first.candidateAdmission.lane,'queue');
  const again=await confirm(actor,accepted);
  assert.equal(again.duplicate,true);
  assert.equal(again.candidateAdmission.candidateId,first.candidateAdmission.candidateId);
  assert.equal(recoverRun(store,{actor,runId:accepted.run.id}).candidateAdmission.candidateId,first.candidateAdmission.candidateId);
  const saved=getPublishedSource({actor,sourceKind:'plan',sourceId:accepted.run.id}).publication;
  assert.equal(saved.payload.evidences[0].observedAt,accepted.draft.evidence.occurredAt);
  assert.equal(saved.payload.freshUntil,accepted.draft.evidence.freshUntil);
  assert.equal(store.tasks.get(first.task.id).attempt,1);
  assert.equal(count('tomorrow_candidate_routes',actor),1);
  assert.equal(count('tomorrow_route_queue',actor),1);
});

test('任务已提交后候选写失败显式报告；重试补齐候选而不重执行任务',async()=>{
  const actor='plan-failure',accepted=accept(actor,'plan-failure');
  db.exec("CREATE TRIGGER fail_plan_route BEFORE INSERT ON tomorrow_route_queue WHEN NEW.actor='plan-failure' BEGIN SELECT RAISE(ABORT,'injected'); END");
  let failed;
  try {failed=await confirm(actor,accepted);} finally {db.exec('DROP TRIGGER fail_plan_route');}
  assert.equal(failed.ok,false);
  assert.equal(failed.taskCommitted,true);
  assert.equal(failed.code,'candidate_queue.storage_error');
  assert.equal(store.tasks.get(failed.taskId).status,'succeeded');
  assert.equal(count('tomorrow_admission_candidates',actor),0);
  const repaired=await confirm(actor,accepted);
  assert.equal(repaired.ok,true);
  assert.equal(repaired.task.id,failed.taskId);
  assert.equal(repaired.task.attempt,1);
  assert.equal(count('tomorrow_candidate_routes',actor),1);
});

test('过期计划显式拒绝；重复确认不续命，不把完成任务伪报未保存',async()=>{
  const actor='plan-stale',accepted=accept(actor,'plan-stale');
  const draft={...accepted.draft,evidence:{...accepted.draft.evidence,occurredAt:'2020-01-01T00:00:00Z',freshUntil:'2020-01-02T00:00:00Z'}};
  assert.equal(store.runs.setDraft({id:accepted.run.id,expectedVersion:1,draft,plannerMode:'rule'}).ok,true);
  accepted.draftVersion=2;
  const result=await confirm(actor,accepted);
  assert.equal(result.ok,false);
  assert.equal(result.reasonCode,'refused_stale');
  assert.equal(result.taskCommitted,true);
  assert.equal(count('tomorrow_route_queue',actor),0);
  const again=await confirm(actor,accepted);
  assert.equal(again.reasonCode,'refused_stale');
  assert.equal(again.candidateAdmission.candidateId,result.candidateAdmission.candidateId);
});

test('计划准入不把可撤回屏蔽冻结成永久拒绝，呈现约束留给实时消费者',async()=>{
  const actor='plan-suppressed',accepted=accept(actor,'plan-suppressed');
  const suppression=createSuppressionStore();
  const created=suppression.create({actor,scope:'task',taskId:planTaskId('plan-suppressed'),reason:'显式屏蔽'});
  assert.equal(created.ok,true);
  const admitted=await confirm(actor,accepted);
  assert.equal(admitted.ok,true);
  assert.equal(admitted.candidateAdmission.lane,'queue');
  assert.equal(count('tomorrow_route_queue',actor),1);
  assert.equal(suppression.revoke(actor,created.rule.id).ok,true);
  assert.equal((await confirm(actor,accepted)).ok,true);
});

test('事件生产保留原始来源，重复观察不刷新候选时效，账号间各自独立',()=>{
  const actor='event-source',recordedAt=new Date().toISOString();
  const first=recordEvent({actor,channel:'chat',text:'我正在准备演示',sourceKey:'same-event',recordedAt});
  assert.equal(first.ok,true);
  assert.equal(first.candidateAdmission.ok,true);
  const again=recordEvent({actor,channel:'chat',text:'我正在准备演示',sourceKey:'same-event',recordedAt:new Date(Date.now()+1000).toISOString()});
  assert.equal(again.eventId,first.eventId);
  assert.equal(again.candidateAdmission.candidateId,first.candidateAdmission.candidateId);
  assert.equal(again.candidateAdmission.payload.evidences[0].observedAt,recordedAt);
  assert.equal(count('tomorrow_candidate_routes',actor),1);
  const other=recordEvent({actor:'event-other',channel:'chat',text:'我正在准备演示',sourceKey:'same-event',recordedAt});
  assert.notEqual(other.eventId,first.eventId);
  assert.notEqual(other.candidateAdmission.candidateId,first.candidateAdmission.candidateId);
});

test('空事实事件仍留原始记录，但派生拒绝；plan与控制事件不重复产候选',()=>{
  const actor='event-empty';
  const empty=recordEvent({actor,channel:'chat',text:'',sourceKey:'empty-event'});
  assert.equal(empty.ok,true);
  assert.equal(empty.candidateAdmission.reasonCode,'empty_fact');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM tomorrow_events WHERE event_id=?').get(empty.eventId).n,1);
  for (const channel of ['plan','feedback','system','taboo']) {
    const result=recordEvent({actor,channel,text:'控制事件',sourceKey:channel});
    assert.equal(result.ok,true);
    assert.equal(Object.hasOwn(result,'candidateAdmission'),false);
  }
  assert.equal(count('tomorrow_candidate_routes',actor),0);
});

test('事件候选写失败回执不隐藏，raw event可读且下次重试补齐',()=>{
  const actor='event-failure';
  db.exec("CREATE TRIGGER fail_event_route BEFORE INSERT ON tomorrow_route_queue WHEN NEW.actor='event-failure' BEGIN SELECT RAISE(ABORT,'injected'); END");
  let failed;
  try {failed=recordEvent({actor,channel:'voice',text:'记录会议内容',sourceKey:'voice-1'});}
  finally {db.exec('DROP TRIGGER fail_event_route');}
  assert.equal(failed.ok,true);
  assert.equal(failed.candidateAdmission.ok,false);
  assert.equal(count('tomorrow_candidate_routes',actor),0);
  const again=recordEvent({actor,channel:'voice',text:'记录会议内容',sourceKey:'voice-1'});
  assert.equal(again.eventId,failed.eventId);
  assert.equal(again.candidateAdmission.ok,true);
});

test('事件首次候选写失败后，重试不能借新鲜度参数延长首份证据时效',()=>{
  const actor='event-first-expiry',freshUntil=new Date(Date.now()+60000).toISOString();
  db.exec("CREATE TRIGGER fail_event_expiry BEFORE INSERT ON tomorrow_route_queue WHEN NEW.actor='event-first-expiry' BEGIN SELECT RAISE(ABORT,'injected'); END");
  let first;
  try {first=recordEvent({actor,channel:'chat',text:'首次时效',sourceKey:'immutable-expiry',freshUntil});}
  finally {db.exec('DROP TRIGGER fail_event_expiry');}
  assert.equal(first.candidateAdmission.ok,false);
  const again=recordEvent({actor,channel:'chat',text:'首次时效',sourceKey:'immutable-expiry',freshUntil:new Date(Date.now()+8*86400000).toISOString()});
  assert.equal(again.candidateAdmission.ok,true);
  const source=getPublishedSource({actor,sourceKind:'event',sourceId:first.eventId}).publication;
  assert.equal(source.payload.freshUntil,freshUntil);
});

test('抽取缺原文、无有效观察时间、已过期均不能写待确认列表',()=>{
  for (const [actor,options,reason] of [
    ['extract-no-source',{},'no_evidence'],
    ['extract-no-time',{originText:'记住测试事实',observedAt:'invalid'},'no_evidence'],
    ['extract-stale',{originText:'记住测试事实',observedAt:'2020-01-01T00:00:00Z'},'refused_stale'],
  ]) {
    const result=addPending(actor,[{text:'测试事实'}],options);
    assert.equal(result.ok,false);
    assert.equal(result.reasonCode,reason);
    assert.equal(listPending(actor).length,0);
  }
});

test('抽取仅入待确认域，推断不升格；重试保持原文时间，跨账号不串',()=>{
  const actor='extract-normal',observedAt=new Date().toISOString();
  const facts=[{text:'可能偏爱简洁',certainty:'inferred'}];
  const options={originText:'我猜自己可能偏爱简洁',originId:'turn-extract',observedAt};
  const first=addPending(actor,facts,options);
  assert.equal(first.ok,true);
  assert.equal(first.added,1);
  const candidate=listPending(actor)[0];
  assert.equal(candidate.certainty,'inferred');
  assert.equal(candidate.at,observedAt);
  assert.equal(candidate.originText,options.originText);
  const again=addPending(actor,facts,{...options,observedAt:new Date(Date.now()+1000).toISOString()});
  assert.equal(again.added,0);
  assert.equal(listPending(actor)[0].at,observedAt);
  assert.equal(count('tomorrow_candidate_routes',actor),1);
  assert.equal(addPending('extract-other',facts,options).ok,true);
  assert.notEqual(listPending('extract-other')[0].candidateId,candidate.candidateId);
  assert.equal(fs.existsSync(path.join(dir,'memory.json')),false);
});

test('显式禁提指令本身可以进入确认域，普通事实重放不覆盖它',()=>{
  const actor='extract-taboo',fact={text:'测试主题'};
  assert.equal(addPending(actor,[fact],{originText:'记住测试主题'}).ok,true);
  const id=listPending(actor)[0].id;
  assert.equal(addPending(actor,[{...fact,type:'taboo'}],{originText:'别再提测试主题'}).ok,true);
  assert.equal(addPending(actor,[fact],{originText:'记住测试主题'}).ok,true);
  const [saved]=listPending(actor);
  assert.equal(saved.id,id);
  assert.equal(saved.type,'taboo');
  assert.equal(saved.originText,'别再提测试主题');
});

test('抽取候选发布失败零 pending，失败修复后可用相同输入重试',()=>{
  const actor='extract-failure',facts=[{text:'失败重试候选'}],options={originText:'记住失败重试候选'};
  db.exec("CREATE TRIGGER fail_extract_route BEFORE INSERT ON tomorrow_route_queue WHEN NEW.actor='extract-failure' BEGIN SELECT RAISE(ABORT,'injected'); END");
  let failed;
  try {failed=addPending(actor,facts,options);} finally {db.exec('DROP TRIGGER fail_extract_route');}
  assert.equal(failed.ok,false);
  assert.equal(listPending(actor).length,0);
  assert.equal(count('tomorrow_candidate_routes',actor),0);
  assert.equal(addPending(actor,facts,options).ok,true);
  assert.equal(count('tomorrow_candidate_routes',actor),1);
});

test('同批前项通过但后项为空：显式拒绝且整批不写 JSON pending',()=>{
  const actor='extract-partial',before=fs.readFileSync(extractFile,'utf8');
  const result=addPending(actor,[{text:'前项通过'},{text:'  '}],{originText:'记住前项通过'});
  assert.equal(result.ok,false);
  assert.equal(result.reasonCode,'empty_fact');
  assert.equal(result.added,0);
  assert.equal(listPending(actor).length,0);
  assert.equal(fs.readFileSync(extractFile,'utf8'),before);
  assert.equal(count('tomorrow_candidate_routes',actor),1,'SQL receipt保留以供重试，不能当成已确认事实');
});

test('发布后 JSON 写失败显式报错，重试复用首次证据时间且不创建第二份候选',t=>{
  const actor='extract-json-failure',facts=[{text:'JSON失败恢复'}];
  const observedAt=new Date().toISOString(),options={originText:'记住JSON失败恢复',observedAt};
  const rename=fs.renameSync;
  const fault=t.mock.method(fs,'renameSync',(from,to)=>{
    if (to===extractFile) throw new Error('injected JSON failure');
    return rename(from,to);
  });
  let failed;
  try {failed=addPending(actor,facts,options);} finally {fault.mock.restore();}
  assert.equal(failed.ok,false);
  assert.equal(failed.code,'extract.storage_error');
  assert.equal(listPending(actor).length,0);
  assert.equal(count('tomorrow_candidate_routes',actor),1);
  const repaired=addPending(actor,facts,{...options,observedAt:new Date(Date.now()+2000).toISOString()});
  assert.equal(repaired.ok,true);
  assert.equal(listPending(actor)[0].at,observedAt);
  assert.equal(count('tomorrow_candidate_routes',actor),1);
});

// cc 2026-12-06：明说「记住 X」按 Today 原版当场写入（不再进候选），本例改用同为模板句的「以后…」驱动候选准入管线。
test('真实 chat handler在回复完成后发送独立准入回执；失败重放可补接线且不改聊天成功事实',async t=>{
  const root=fileURLToPath(new URL('../../',import.meta.url));
  const hooks=registerHooks({resolve(specifier,context,next){
    if(specifier.startsWith('@/')) {
      const base=path.join(root,specifier.slice(2));
      for(const candidate of [base,base+'.js',path.join(base,'index.js')]) {
        if(fs.existsSync(candidate)&&fs.statSync(candidate).isFile()) return {url:pathToFileURL(candidate).href,shortCircuit:true};
      }
    }
    return next(specifier,context);
  }});
  t.after(()=>hooks.deregister());
  const {POST}=await import('../../app/api/chat/route.js');
  const {issueSession}=await import('../p5/auth.js');
  const submit=()=>POST(new Request('http://localhost/api/chat',{method:'POST',
    headers:{'x-p5-session':issueSession('chat-admission')},
    body:JSON.stringify({text:'以后我做饭少放点盐',turnId:'admission-turn',conversationId:'main',noTools:true}),
  }));
  // 2026-12-17 记忆门（ResponsePlan.memoryActionOf）：与用户本人无关的句子整轮 skip、不进候选链；
  // 这里用一句关于他自己的话（→ candidate）继续覆盖「准入回执 + 失败重放补接线」。
  db.exec("CREATE TRIGGER fail_chat_admission BEFORE INSERT ON tomorrow_route_queue WHEN NEW.actor='chat-admission' BEGIN SELECT RAISE(ABORT,'injected'); END");
  let failed;
  try {failed=await (await submit()).text();} finally {db.exec('DROP TRIGGER fail_chat_admission');}
  assert.match(failed,/event: turn.completed/);
  assert.doesNotMatch(failed,/event: turn.failed/);
  assert.match(failed,/event: memory.admission/);
  assert.match(failed,/candidate_queue.storage_error/);
  assert.ok(failed.indexOf('event: turn.completed')<failed.indexOf('event: memory.admission'));
  const replay=await (await submit()).text();
  assert.match(replay,/"replayed":true/);
  assert.match(replay,/event: memory.admission/);
  assert.match(replay,/"added":1/);
  // P0-1 之后：真实聊天轮还会生产一条 channel=chat 的事件候选（source_kind='event'）。
  // 首次在本触发器注入下失败；重放时同轮 recordEvent 幂等重试补齐候选——这正是「重放可补接线」。
  const routes=db.prepare('SELECT source_kind FROM tomorrow_candidate_routes WHERE actor=?').all('chat-admission');
  assert.deepEqual(routes.map(r=>r.source_kind).sort(),['event','memory_extract']);
  assert.equal(count('tomorrow_route_queue','chat-admission'),2);
});
