import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-authority-'));
Object.assign(process.env, {
  STORE_BACKEND:'sqlite', STORE_DATA_DIR:dir, LEGACY_STORE_DIR:dir, SCHEDULER_ENABLED:'0',
  TOMORROW_AUTHN_ENABLED:'0', TOMORROW_DEMO_ACTOR:'memory-review',
  P5_SESSION_SECRET:'memory-authority-test-only',
});
registerHooks({resolve(specifier, context, next) {
  const location = specifier === 'next/server' ? path.join(root,'node_modules/next/server.js') :
    specifier.startsWith('@/') ? path.join(root, specifier.slice(2)) : null;
  if (!location) return next(specifier, context);
  const file = [location, location + '.js', path.join(location,'index.js')].find(f => fs.statSync(f,{throwIfNoEntry:false})?.isFile());
  return {url:pathToFileURL(file).href, shortCircuit:true};
}});
const { ensureSqlite } = await import('../../store/sqlite.js');
const db = ensureSqlite();
const { createMemoryStore } = await import('../memory.js');
const { recordEvent } = await import('../events/record.js');
const { listEventsFor } = await import('../discovery/eventReader.js');
const { issueSession } = await import('../../p5/auth.js');
const { POST } = await import('../../../app/api/tomorrow/memory/route.js');
const detail = await import('../../../app/api/tomorrow/memory/[id]/route.js');
const briefs = await import('../../../app/api/tomorrow/briefs/route.js');
const { addPending } = await import('../extractStore.js');
const { injectableFacts } = await import('./extractConfirmation.js');
const { projectCurrentMemory } = await import('./projection.js');
const { createSuppressionStore } = await import('../suppression.js');
const { buildDecideContext, decideTask, notificationHoldForTask } = await import('../judge/decide.js');
const { defaultFeedbackStore } = await import('../feedback.js');
const actor = process.env.TOMORROW_DEMO_ACTOR;
const store = createMemoryStore();
after(() => { db.close(); delete globalThis.__todaySqlite; fs.rmSync(dir,{recursive:true,force:true}); });

function request(method, body, suffix='memory') {
  return new Request('http://example.test/api/tomorrow/' + suffix, {
    method, headers:{'x-p5-session':issueSession(actor),'content-type':'application/json'},
    body:body ? JSON.stringify(body) : undefined,
  });
}
const save = body => POST(request('POST',{scope:'global',...body})).then(r=>r.json());
const edit = (id, body) => detail.PATCH(request('PATCH',body),{params:{id}}).then(r=>r.json());
const del = (id, body={mode:'clear'}) => detail.DELETE(request('DELETE',body),{params:{id}});
const health = async () => (await (await briefs.GET(request('GET',null,'briefs'))).json()).health;

test('01 本人自述、否认、他人、推断、更正和删除在健康简报使用同一当前事实', async () => {
  assert.equal(await health(), '');
  for (const attrs of [{certainty:'denied'},{certainty:'inferred'},{subject:'other'},{subject:'agent'},{type:'taboo'}]) {
    assert.equal((await save({text:'感冒',...attrs})).ok,true);
    assert.equal(await health(),'');
  }
  const first = await save({text:'昨天没睡好',certainty:'confirmed'});
  assert.match(await health(),/没睡好/);
  const latest = await save({text:'我头疼',certainty:'stated'});
  assert.match(await health(),/头疼/);
  assert.equal((await edit(latest.fact.factId,{scope:'global',text:'我头疼',certainty:'denied',version:1})).ok,true);
  assert.match(await health(),/没睡好/);
  assert.equal((await edit(first.fact.factId,{mode:'correct',text:'已经好了',version:1})).ok,true);
  assert.equal(await health(),'');
  const third = await save({text:'今天好累'});
  assert.match(await health(),/好累/);
  assert.equal((await del(third.fact.factId)).status,200);
  assert.equal(await health(),'');
  const body={text:'感到疲惫'};
  await save({...body,certainty:'stated'});
  assert.match(await health(),/疲惫/);
  await save({...body,certainty:'denied'});
  assert.equal(await health(),'');
  assert.ok(!injectableFacts(actor,store.list({actor,scope:'global'}).items).some(f=>f.text===body.text));
});

test('01 chat/voice 引用他人、否定、提问不进入当天简报，本人直接和简短自述可读',async()=>{
  for (const channel of ['chat','voice']) {
    for (const text of ['同事小张感冒了','我没有头疼','你头疼吗','我是不是感冒了？','他说，头疼','我说的感冒是同事的情况']) {
      assert.equal(recordEvent({actor,channel,text,forceNew:true}).ok,true);
      assert.equal(await health(),'');
    }
  }
  for (const [channel,text,match] of [['chat','今天我有点头疼','头疼'],['voice','没睡好','没睡好']]) {
    assert.equal(recordEvent({actor,channel,text,forceNew:true}).ok,true);
    assert.ok((await health()).includes(match));
  }
});

test('02 两种显式删除均清理各版本事件，保留共享旧源上另一条记忆的独立证据',async()=>{
  const a = (await save({text:'合成旧句A'})).fact;
  const b = (await save({text:'保留独立B'})).fact;
  const projected = [a,b].map(f=>({target:'memory',targetId:f.factId}));
  recordEvent({actor,channel:'memory',text:'这是仅属于A的旧原文',project:projected,forceNew:true});
  await edit(a.factId,{scope:'global',text:'A 更正',version:1});
  assert.equal((await del(a.factId)).status,200);
  assert.equal(store.get(actor,a.factId).code,'not_found');
  const events = listEventsFor(actor);
  assert.ok(!events.some(e=>['这是仅属于A的旧原文','合成旧句A','A 更正'].includes(e.text)));
  assert.ok(events.some(e=>e.text === b.text));
  assert.equal(store.get(actor,b.factId).ok,true);
  assert.equal((await del(b.factId,{version:b.version})).status,200);
  assert.ok(!listEventsFor(actor).some(e=>e.text === b.text));
});

test('02 清理失败显式 503、原事实仍在，撤除故障后重试成功；过期 CAS 无副作用',async()=>{
  const f = (await save({text:'删除失败用例'})).fact;
  assert.equal((await del(f.factId,{version:999})).status,409);
  assert.ok(listEventsFor(actor).some(e=>e.text===f.text));
  db.exec("CREATE TEMP TRIGGER reject_for_test BEFORE UPDATE ON tomorrow_projections BEGIN SELECT RAISE(ABORT,'synthetic'); END");
  try {
    assert.equal((await del(f.factId)).status,503);
    assert.equal(store.get(actor,f.factId).ok,true);
    assert.ok(listEventsFor(actor).some(e=>e.text===f.text));
  } finally { db.exec('DROP TRIGGER reject_for_test'); }
  assert.equal((await del(f.factId)).status,200);
  assert.ok(!listEventsFor(actor).some(e=>e.text===f.text));
});

test('02 JSON 写入已结束而投影迟到，清除后的原文不能恢复为活跃事件',async()=>{
  const written = store.save(actor,{scope:'global',text:'迟到的事件'}).fact;
  assert.equal((await del(written.factId)).status,200);
  let invoked = false;
  const r = projectCurrentMemory(store,actor,written, () => { invoked=true; return {ok:true}; });
  assert.equal(r.skipped,'stale_memory');
  assert.equal(invoked,false);
  assert.ok(!listEventsFor(actor).some(e=>e.text===written.text));
});

test('03 Muse 确认禁提沿用同账号候选，聊天、Feed、推送同源可撤，普通手输不误认他人候选',async()=>{
  const text='样例项目';
  const input={text,subject:'self',certainty:'confirmed',source:'对话抽取 · 你确认的'};
  const candidate={text,scope:'global',subject:'self',type:'taboo'};
  addPending('unrelated-owner',[candidate]);
  assert.equal((await POST(request('POST',{scope:'global',...input}))).status,409);
  const ordinary=await save({text,scope:'global',subject:'self',certainty:'confirmed'});
  assert.equal(ordinary.fact.type,'fact');
  addPending(actor,[candidate]);
  const r=await save(input);
  assert.equal(r.item?.type,'taboo');
  assert.equal((await save(input)).item.id,r.item.id);
  const domain=createSuppressionStore();
  const suppressionRules=domain.list(actor,{includeRevoked:false}).rules;
  assert.equal(suppressionRules.filter(rule=>rule.topic===text).length,1);
  const active = () => injectableFacts(actor,store.list({actor,scope:'global'}).items);
  assert.ok(!active().some(f=>f.text===text));
  const task={id:'sample-task',status:'succeeded',description:text,result:{items:[{what:text}]}};
  const ctx=buildDecideContext({actor,tasks:[task],fbSnapshot:defaultFeedbackStore().fresh(),suppressionRules});
  assert.equal(notificationHoldForTask(task,ctx).hold,true);
  assert.equal(decideTask(task,ctx).suppressed,true);
  assert.equal(domain.revoke(actor,r.item.id).ok,true);
  assert.ok(active().some(f=>f.factId===ordinary.fact.factId));
  assert.equal((await save(input)).duplicate,true);
  assert.ok(active().some(f=>f.factId===ordinary.fact.factId));
});

test('09 同一文本在不同 taskId 或 theme 独立保存，每个绑定内重复提交幂等',async()=>{
  for (const scope of ['task','theme']) {
    const key=scope==='task'?'taskId':'theme';
    const body={scope,text:'相同的事项'};
    const a=await save({...body,[key]:'red'});
    const b=await save({...body,[key]:'blue'});
    assert.notEqual(a.fact.factId,b.fact.factId);
    assert.equal((await save({...body,[key]:'blue'})).duplicate,true);
    assert.deepEqual(store.list({actor,scope,[key]:'blue'}).items.map(f=>f.factId),[b.fact.factId]);
  }
});
