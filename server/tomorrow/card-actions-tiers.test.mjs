// P1 消费面 A3：动作审批分级（安全底线）——三级风险矩阵在服务端执行口 runCardAction 强制：
// L1 读取/可逆=直接执行；L2 内部可撤回写入=执行前复验 owner；L3 外部或不可逆=需用户确认回执。
// 管理偏好（manage/2 CAS content.actionPolicies）可配每级默认策略，只允许 ≥ 级地板（收紧不降级）。
// 全部输入虚构；隔离临时目录 + SQLite；不联网、不启 Next 进程、不碰仓内 .data/。
import {test, after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {registerHooks} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=fileURLToPath(new URL('../../',import.meta.url));
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'card-action-tiers-'));
for(const [key,file] of Object.entries({
  STORE_DATA_DIR:'store',LEGACY_STORE_DIR:'legacy',P5_STORE_PATH:'p5.sqlite',TOMORROW_AUTHN_DB:'authn.sqlite',
  TOMORROW_STATE_PATH:'feedback.json',TOMORROW_MEMORY_PATH:'memory.json',TOMORROW_SCENE_PATH:'scene.json',
  TOMORROW_SUPPRESSION_PATH:'suppression.json',TOMORROW_RELATIONS_PATH:'relations.json',
  TOMORROW_CALENDAR_PATH:'calendar.json',TOMORROW_BRAKE_PATH:'brake.json',TOMORROW_WAKE_PATH:'wake.json',
})) process.env[key]=path.join(dir,file);
Object.assign(process.env,{STORE_BACKEND:'sqlite',TOMORROW_AUTHN_ENABLED:'1',SCHEDULER_ENABLED:'0',
  TOMORROW_PLANNER_MODE:'rule',TOMORROW_CANDIDATE_PIPELINE_ENABLED:'0',
  REAL_MODEL_ENABLED:'0',REAL_EXECUTION:'0',REAL_OBSERVATION:'0',EXTERNAL_ACTION:'0'});
const hook=registerHooks({resolve(specifier,context,next){
  if(specifier==='next/server') return {url:pathToFileURL(path.join(root,'node_modules/next/server.js')).href,shortCircuit:true};
  if(specifier.startsWith('@/')){
    const base=path.join(root,specifier.slice(2));
    for(const file of [base+'.js',path.join(base,'index.js')])
      if(fs.existsSync(file)) return {url:pathToFileURL(file).href,shortCircuit:true};
  }
  return next(specifier,context);
}});
const wall=Date.now,network=globalThis.fetch;
const date=new Date();date.setHours(10,0,0,0);const NOW=+date;
let clock=NOW,externalCalls=0,serial=0;
Date.now=()=>clock;
globalThis.fetch=async()=>{externalCalls++;throw Error('unexpected external request');};
const route=await import('../../app/api/tomorrow/tasks/[taskId]/actions/route.js');
const {runCardAction,ACTION_TIERS,actionTierOf,actionApproval,effectiveActionPolicies}=await import('./application/cardActions.js');
const {createManageService}=await import('./application/manage.js');
const {ACTION_POLICY_TIERS,ACTION_POLICY_FLOORS,ACTION_POLICY_ALLOWED}=await import('../store/managementPreferences.js');
const {provisionAccount,loginAccount}=await import('./authn/index.js');
const {storeForOwner}=await import('./authn/ownerStore.js');
const {acceptRun,confirmRun}=await import('./runService.js');
const {createSceneStore}=await import('./sceneContext.js');
const {ensureSqlite}=await import('../store/sqlite.js');
after(()=>{
  assert.equal(externalCalls,0);
  Date.now=wall;globalThis.fetch=network;hook.deregister();
  globalThis.__todaySqlite?.close();delete globalThis.__todaySqlite;
  fs.rmSync(dir,{recursive:true,force:true});
});
const STATE='capacity=ok;context=work;timing=yes';
async function owner(){
  clock=NOW;process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED='0';
  const username='tier-fixture-'+(++serial),password='fictional-tier-password';
  const account=await provisionAccount({username,password});assert.ok(account.ok,JSON.stringify(account));
  const login=await loginAccount({username,password});assert.ok(login.ok,JSON.stringify(login));
  const who={actor:login.actor,cookie:'tomorrow_session='+login.token};
  assert.ok(createSceneStore().set(who.actor,'work').ok);
  return who;
}
async function seed(who,label){
  const store=storeForOwner(who.actor);
  const accepted=acceptRun(store,{actor:who.actor,operationId:'tier-op-'+(++serial),text:label||'分级验收资料 '+serial});
  assert.ok(accepted.ok,JSON.stringify(accepted));
  const result=await confirmRun(store,{actor:who.actor,runId:accepted.run.id,draftVersion:accepted.draftVersion});
  assert.ok(result.ok,JSON.stringify(result));return result.task.id;
}
async function action(who,id,body,headers={}){
  const r=await route.POST(new Request('https://brief.test/api/tomorrow/tasks/'+id+'/actions',{
    method:'POST',headers:{'x-requested-with':'fetch',cookie:who.cookie,origin:'https://brief.test','content-type':'application/json','x-tomorrow-state':STATE,...headers},body:JSON.stringify(body)}),{params:Promise.resolve({taskId:id})});
  return {status:r.status,body:await r.json()};
}
function url(who,id,value){const store=storeForOwner(who.actor),t=store.tasks.get(id);ensureSqlite().prepare('UPDATE tasks SET result_json=? WHERE id=? AND owner_id=?').run(JSON.stringify({...t.result,evidence:{...t.result.evidence,url:value}}),id,who.actor);}
async function grantPrefsEdit(who){
  const mp=storeForOwner(who.actor).managementPreferences;
  const cur=mp.read(who.actor);assert.ok(cur.ok,JSON.stringify(cur));
  if(cur.state.capabilities['preferences.edit']?.state==='granted')return cur;
  const g=mp.compareAndSet({actor:who.actor,operationId:'grant-prefs-'+serial,expectedVersion:cur.snapshot.version,expectedHash:cur.snapshot.contentHash,payload:{type:'grant',capabilityId:'preferences.edit',state:'granted',expectedCapabilityVersion:cur.state.capabilities['preferences.edit']?.version??0},nowMs:clock});
  assert.ok(g.ok,JSON.stringify(g));return mp.read(who.actor);
}
async function setPolicies(who,policies,prefix='pol'){
  const cur=await grantPrefsEdit(who);
  return storeForOwner(who.actor).managementPreferences.compareAndSet({actor:who.actor,operationId:'set-'+prefix+'-'+(++serial),expectedVersion:cur.snapshot.version,expectedHash:cur.snapshot.contentHash,payload:{type:'actionPolicy',actionPolicies:policies},nowMs:clock});
}

test('三级矩阵：动作归类、级地板与默认判定（L1 直接/L2 复验/L3 确认）',()=>{
  assert.deepEqual(ACTION_TIERS,{'connector.navigate':'L1','chat.composer.fill':'L2','web.open':'L3'});
  assert.equal(actionTierOf('nope'),null);assert.equal(actionTierOf('web.open'),'L3');
  const defaults=effectiveActionPolicies(null);
  assert.deepEqual(defaults,{L1:'auto',L2:'owner',L3:'confirm'});
  assert.deepEqual(ACTION_POLICY_FLOORS,{L1:'auto',L2:'owner',L3:'confirm'});
  assert.deepEqual(ACTION_POLICY_TIERS,['L1','L2','L3']);
  // 允许集：只能比级地板更严（收紧不降级）
  assert.ok(ACTION_POLICY_ALLOWED.L1.includes('auto')&&ACTION_POLICY_ALLOWED.L1.includes('deny'));
  assert.ok(!ACTION_POLICY_ALLOWED.L2.includes('auto')&&ACTION_POLICY_ALLOWED.L2.includes('confirm'));
  assert.ok(!ACTION_POLICY_ALLOWED.L3.includes('auto')&&!ACTION_POLICY_ALLOWED.L3.includes('owner')&&ACTION_POLICY_ALLOWED.L3.includes('deny'));
  // L1 直接执行：不拒绝、不复验、不要求确认
  const l1=actionApproval('connector.navigate',defaults);
  assert.deepEqual({tier:l1.tier,policy:l1.policy,refused:l1.refused,ownerVerify:l1.ownerVerify,confirmRequired:l1.confirmRequired,unknown:l1.unknown},{tier:'L1',policy:'auto',refused:false,ownerVerify:false,confirmRequired:false,unknown:false});
  // L2 复验 owner
  const l2=actionApproval('chat.composer.fill',defaults);
  assert.deepEqual({tier:l2.tier,policy:l2.policy,refused:l2.refused,ownerVerify:l2.ownerVerify,confirmRequired:l2.confirmRequired},{tier:'L2',policy:'owner',refused:false,ownerVerify:true,confirmRequired:false});
  // L3 需确认回执
  const l3=actionApproval('web.open',defaults);
  assert.deepEqual({tier:l3.tier,policy:l3.policy,refused:l3.refused,ownerVerify:l3.ownerVerify,confirmRequired:l3.confirmRequired},{tier:'L3',policy:'confirm',refused:false,ownerVerify:false,confirmRequired:true});
  // 未知动作类型 fail-closed 拒绝
  assert.equal(actionApproval('evil.exec',defaults).unknown,true);
  assert.equal(actionApproval('evil.exec',defaults).refused,true);
  // 收紧与拒绝：L3 deny 拒绝；L2 收紧 confirm 需确认；非法降级值回地板
  assert.equal(actionApproval('web.open',{L1:'auto',L2:'owner',L3:'deny'}).refused,true);
  assert.equal(actionApproval('chat.composer.fill',{L1:'auto',L2:'confirm',L3:'confirm'}).confirmRequired,true);
  assert.equal(actionApproval('chat.composer.fill',{L1:'auto',L2:'auto',L3:'confirm'}).policy,'owner');
  const merged=effectiveActionPolicies({L2:'confirm',L3:'deny',L1:'bogus'});
  assert.deepEqual(merged,{L1:'auto',L2:'confirm',L3:'deny'});
  assert.deepEqual(effectiveActionPolicies('junk'),{L1:'auto',L2:'owner',L3:'confirm'});
});

test('L2（chat.composer.fill）：prepare 复验 owner 并留痕，ack 链路不回退',async()=>{
  const a=await owner(),b=await owner(),id=await seed(a);
  const p=await action(a,id,{action:'reply',requestId:'l2'});assert.equal(p.status,200,JSON.stringify(p));
  assert.equal(p.body.tier,'L2');assert.equal(p.body.policy,'owner');assert.equal(p.body.ownerVerified,true);
  assert.equal(p.body.receipt.state,'prepared');assert.equal(p.body.receipt.ownerVerified,true);assert.equal(p.body.executed,false);
  const r=await action(a,id,{stage:'ack',receiptId:p.body.receipt.id,outcome:'filled'});
  assert.equal(r.status,200);assert.equal(r.body.receipt.state,'browser_reported');
  // 非 owner 不可见任务，自然 404（矩阵不改变既有归属边界）
  assert.equal((await action(b,id,{action:'reply',requestId:'l2-b'})).status,404);
});

test('L3（web.open）：无确认不签发可执行回执，未确认回执不可 ack',async()=>{
  const a=await owner(),id=await seed(a);url(a,id,'https://example.com/fictional');
  const p=await action(a,id,{action:'open',requestId:'l3',url:'https://evil.test'});
  assert.equal(p.status,200,JSON.stringify(p));assert.equal(p.body.confirmationRequired,true);assert.equal(p.body.tier,'L3');assert.equal(p.body.policy,'confirm');
  assert.equal(p.body.receipt,undefined,'确认前不暴露可执行回执');
  // 即使知道回执 id（可推导），pending_confirmation 也不能被 ack（服务端状态机拒绝）
  const id2='ca-'+createHash('sha256').update(JSON.stringify([a.actor,'l3'])).digest('hex');
  const early=await action(a,id,{stage:'ack',receiptId:id2,outcome:'opened'});
  assert.equal(early.status,409);assert.equal(early.body.code,'card.receipt_conflict');
});

test('L3（web.open）：确认回执协议——consent 校验、确认签发、执行、幂等',async()=>{
  const a=await owner(),b=await owner(),id=await seed(a);url(a,id,'https://example.com/fictional');
  const p=await action(a,id,{action:'open',requestId:'l3f',url:'https://evil.test'});assert.equal(p.status,200);
  // consent 必须严格 true
  assert.equal((await action(a,id,{stage:'confirm',requestId:'l3f',consent:false})).status,400);
  assert.equal((await action(a,id,{stage:'confirm',requestId:'l3f'})).status,400);
  // 非 owner 无法替他人确认
  assert.equal((await action(b,id,{stage:'confirm',requestId:'l3f',consent:true})).status,404);
  // 未知 requestId 找不到待确认意图
  assert.equal((await action(a,id,{stage:'confirm',requestId:'unknown-x',consent:true})).status,404);
  const c=await action(a,id,{stage:'confirm',requestId:'l3f',consent:true});
  assert.equal(c.status,200,JSON.stringify(c));assert.equal(c.body.executed,false);
  assert.equal(c.body.receipt.url,'https://example.com/fictional','链接只由服务端从任务推导，客户端 URL 被忽略');
  assert.equal(c.body.receipt.state,'prepared');assert.equal(c.body.receipt.consented,true);assert.equal(c.body.receipt.tier,'L3');
  const ack=await action(a,id,{stage:'ack',receiptId:c.body.receipt.id,outcome:'opened'});
  assert.equal(ack.status,200);assert.equal(ack.body.receipt.state,'browser_reported');
  // 确认幂等：重复确认返回同一回执
  const again=await action(a,id,{stage:'confirm',requestId:'l3f',consent:true});
  assert.equal(again.status,200);assert.equal(again.body.duplicate,true);assert.equal(again.body.receipt.id,c.body.receipt.id);
});

test('L3 确认过期：超过 5 分钟未确认，确认阶段 410 拒绝',async()=>{
  const a=await owner(),id=await seed(a);url(a,id,'https://example.com/fictional');
  const p=await action(a,id,{action:'open',requestId:'l3x'});assert.equal(p.status,200);
  clock+=300001;
  const c=await action(a,id,{stage:'confirm',requestId:'l3x',consent:true});
  assert.equal(c.status,410);assert.equal(c.body.code,'card.action_expired');
});

test('管理偏好可配每级策略：L3=deny 拒绝执行（服务端 403，不是前端提示）',async()=>{
  const a=await owner(),id=await seed(a);url(a,id,'https://example.com/fictional');
  const set=await setPolicies(a,{L3:'deny'});assert.ok(set.ok,JSON.stringify(set));
  const p=await action(a,id,{action:'open',requestId:'l3d'});
  assert.equal(p.status,403);assert.equal(p.body.code,'action.tier_denied');
  // L2 不受 L3 配置影响
  const r=await action(a,id,{action:'reply',requestId:'l2ok'});assert.equal(r.status,200,JSON.stringify(r));assert.equal(r.body.tier,'L2');
});

test('管理偏好可配每级策略：L2 收紧为 confirm 后，composer.fill 也需确认回执',async()=>{
  const a=await owner(),id=await seed(a);
  const set=await setPolicies(a,{L2:'confirm'});assert.ok(set.ok,JSON.stringify(set));
  const p=await action(a,id,{action:'reply',requestId:'l2c'});assert.equal(p.status,200,JSON.stringify(p));
  assert.equal(p.body.confirmationRequired,true);assert.equal(p.body.tier,'L2');assert.equal(p.body.policy,'confirm');
  const c=await action(a,id,{stage:'confirm',requestId:'l2c',consent:true});assert.equal(c.status,200,JSON.stringify(c));
  assert.equal(c.body.receipt.type,'chat.composer.fill');
  const ack=await action(a,id,{stage:'ack',receiptId:c.body.receipt.id,outcome:'filled'});assert.equal(ack.status,200);
});

test('管理偏好写校验：降级/未知级别/空配置拒绝；持久化可回读；跨账号隔离',async()=>{
  const a=await owner(),b=await owner(),id=await seed(a);url(a,id,'https://example.com/fictional');
  // 降级（L2:auto < 地板 owner）拒绝
  assert.equal((await setPolicies(a,{L2:'auto'},'bad1')).ok,false);
  // L3 降级到 owner/auto 拒绝
  assert.equal((await setPolicies(a,{L3:'owner'},'bad2')).ok,false);
  assert.equal((await setPolicies(a,{L3:'auto'},'bad3')).ok,false);
  // 未知级别/空配置拒绝
  assert.equal((await setPolicies(a,{L4:'deny'},'bad4')).ok,false);
  assert.equal((await setPolicies(a,{},'bad5')).ok,false);
  // 有效配置持久化并回读
  const set=await setPolicies(a,{L1:'owner',L3:'deny'},'good');assert.ok(set.ok,JSON.stringify(set));
  const read=storeForOwner(a.actor).managementPreferences.read(a.actor);
  assert.deepEqual(read.state.content.actionPolicies,{L1:'owner',L3:'deny'});
  // 跨账号隔离：B 未配置，A 的 L3=deny 不影响 B；A 自身 L3 被拒
  assert.equal((await action(a,id,{action:'open',requestId:'iso-a'})).status,403);
  const bid=await seed(b);url(b,bid,'https://example.com/fictional');
  const bp=await action(b,bid,{action:'open',requestId:'iso-b'});
  assert.equal(bp.status,200,JSON.stringify(bp));assert.equal(bp.body.confirmationRequired,true,'B 走默认 L3=confirm，而非 A 的 deny');
  // 恢复策略后 A 回到默认确认流
  const restore=await setPolicies(a,{L3:'confirm'},'back');assert.ok(restore.ok,JSON.stringify(restore));
  const again=await action(a,id,{action:'open',requestId:'iso-a2'});assert.equal(again.status,200);assert.equal(again.body.confirmationRequired,true);
});

test('管理服务（L4）actionPolicy 写入口：能力门控 + CAS 幂等',async()=>{
  const who=await owner();
  const service=createManageService({feedback:()=>({manageRead:()=>({ok:true,state:{version:0,capabilities:{},operations:{}}}),manageQueued:()=>({ok:true,items:[]})}),ownerStore:storeForOwner,project:()=>({ok:true}),env:{MANAGE_BYPASS:'1'},now:()=>clock,briefCatalog:()=>[]});
  const cur=storeForOwner(who.actor).managementPreferences.read(who.actor);assert.ok(cur.ok);
  // 未授权 preferences.edit → capability_denied
  const denied=service.write(who.actor,{type:'actionPolicy',operationId:'svc-denied',actionPolicies:{L3:'deny'},expectedVersion:cur.snapshot.version,expectedHash:cur.snapshot.contentHash});
  assert.equal(denied.ok,false);assert.equal(denied.code,'capability_denied');assert.equal(denied.status,403);
  // 授权后写入成功，回读快照含 actionPolicies；同 operationId 重放幂等
  await grantPrefsEdit(who);
  const cur2=storeForOwner(who.actor).managementPreferences.read(who.actor);assert.ok(cur2.ok);
  const input={type:'actionPolicy',operationId:'svc-policy',actionPolicies:{L3:'deny'},expectedVersion:cur2.snapshot.version,expectedHash:cur2.snapshot.contentHash};
  const ok=service.write(who.actor,input);
  assert.equal(ok.ok,true,JSON.stringify(ok));assert.equal(ok.snapshot.content.actionPolicies.L3,'deny');
  const replay=service.write(who.actor,input);
  assert.equal(replay.ok,true);assert.equal(replay.replayed,true);
  // 未知字段/空配置被服务层拒绝
  assert.equal(service.write(who.actor,{type:'actionPolicy',operationId:'svc-bad',actionPolicies:{},expectedVersion:0,expectedHash:'x',extra:1}).code,'unknown_field');
  assert.equal(service.write(who.actor,{type:'actionPolicy',operationId:'svc-bad2',actionPolicies:{},expectedVersion:0,expectedHash:'x'}).code,'invalid_content');
});

test('服务端执行口矩阵独立于前端：runCardAction 直连同样被矩阵约束',async()=>{
  const a=await owner(),id=await seed(a);url(a,id,'https://example.com/fictional');
  const direct=await runCardAction({actor:a.actor,taskId:id,input:{action:'open',requestId:'direct',url:'https://evil.test'},origin:'https://brief.test',stateHeader:STATE});
  assert.equal(direct.status,200);assert.equal(direct.body.confirmationRequired,true);assert.equal(direct.body.tier,'L3');
  const confirm=await runCardAction({actor:a.actor,taskId:id,input:{stage:'confirm',requestId:'direct',consent:true},origin:'https://brief.test',stateHeader:STATE});
  assert.equal(confirm.status,200,JSON.stringify(confirm));assert.equal(confirm.body.receipt.url,'https://example.com/fictional');
});
