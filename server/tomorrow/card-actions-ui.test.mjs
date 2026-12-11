import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';
const source=tomorrowPageSource();
const functions=source.slice(source.indexOf('  function cardActionButtons('),source.indexOf('  function showTaskDetail('));
function fixture({popup=true,prepare=true,ack=true,draft=''}={}){
 const calls=[],messages=[],input={value:draft,focus(){this.focused=true;}},win={closed:false,location:{},close(){this.closed=true;}};
 const c={apiSend:async(m,p,b)=>{calls.push(b);return b.stage==='ack'?{ok:ack}:{ok:prepare,data:{receipt:{id:'receipt',type:b.action==='open'?'web.open':'chat.composer.fill',url:'https://example.com/result',replyContext:{title:'虚构任务',conversationId:'main'}}}};},
 window:{open(){return popup?win:null;},location:{href:'https://tomorrow.test/'}},URL,Date,Math,Promise,
 showToast:m=>messages.push(m),composerInput:input,autoGrow(){},convById:()=>true,switchConv(){},closeSubs(){},goTab(){},closeDrawer(){},esc:v=>String(v).replace(/</g,'&lt;'),fmtWhen:String};
 vm.createContext(c);vm.runInContext(functions,c);return {c,calls,messages,input,win};
}
test('real UI scripts compile and production mappings consume server card contract',()=>{
 /* import map tag content is JSON, not a UI script (task card section 8 hook); excluded from the "real UI scripts compile" assertion */
  for(const m of source.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g))if(!/type=["']importmap["']/.test(m[0]))new vm.Script(m[1]);
 assert.match(source,/cardContract:it\.card \|\| null/);assert.match(source,/cardContract:t\.card \|\| null/);
 assert.match(source,/cardActionButtons\(c, 'data-cact'\)/);assert.match(source,/performCardAction\(task,button\.getAttribute/);
});
test('open calls actual browser window only after server preparation; records browser report separately',async()=>{
 const f=fixture();assert.equal(await f.c.performCardAction({id:'task'},'open'),true);
 assert.equal(f.win.location.href,'https://example.com/result');assert.equal(f.win.opener,null);assert.equal(f.calls[1].outcome,'opened');
 assert.match(f.messages.at(-1),/页面是否加载成功/);
});
test('popup blocking and failed preparation cannot claim success',async()=>{
 const blocked=fixture({popup:false});assert.equal(await blocked.c.performCardAction({id:'task'},'open'),false);assert.equal(blocked.calls[1].outcome,'blocked');
 const denied=fixture({prepare:false});assert.equal(await denied.c.performCardAction({id:'task'},'open'),false);assert.equal(denied.win.closed,true);assert.equal(denied.calls.length,1);
});
test('reply fills composer with task association, never auto-sends or overwrites draft',async()=>{
 const f=fixture();assert.equal(await f.c.performCardAction({id:'task'},'reply'),true);assert.match(f.input.value,/虚构任务.*任务 task/);assert.equal(f.calls[1].outcome,'filled');
 const d=fixture({draft:'我的草稿'});assert.equal(await d.c.performCardAction({id:'task'},'reply'),false);assert.equal(d.input.value,'我的草稿');assert.equal(d.calls.length,0);
});
test('ack failure and simultaneous double click are explicit, no duplicate browser action',async()=>{
 const f=fixture({ack:false}),c={id:'task'};const a=f.c.performCardAction(c,'reply'),b=f.c.performCardAction(c,'reply');assert.equal(await b,false);assert.equal(await a,false);assert.equal(f.calls.length,2);assert.match(f.messages.at(-1),/回执未保存/);
});
test('disabled actions absent; missing uncertainty stays unknown and saved text is escaped',()=>{
 const f=fixture();assert.equal(f.c.cardActionButtons({cardContract:{elements:{actions:[{id:'open',enabled:false}]}}},'data-cact'),'');
 const html=f.c.cardDetailElements({id:'task',cardContract:{elements:{conclusion:'<script>',sources:{taskId:'task'},uncertainty:{recorded:false},actions:[]}}});assert.match(html,/尚未记录/);assert.match(html,/&lt;script>/);assert.doesNotMatch(html,/<script>/);
});

test('task list detail fetches actual server projection; failed fetch never shows stale local detail',async()=>{
 const code=source.slice(source.indexOf('  function openDetail('),source.indexOf('  /* 任务详情补充块'));
 const shown=[],messages=[],c={taskDetailReadRevision:0,S:{tasks:[{id:'task',remote:true}]},document:{documentElement:{getAttribute:()=> 'tasks'}},apiSend:async()=>({ok:true,data:{task:{id:'task',card:{version:1}}}}),showTaskDetail:t=>shown.push(t),mapTaskItem:t=>t,showToast:t=>messages.push(t),apiErr:()=> 'unavailable',encodeURIComponent};
 vm.createContext(c);vm.runInContext(code,c);await c.openDetail(0);assert.equal(shown[0].card.version,1);
 c.apiSend=async()=>({ok:false});await c.openDetail(0);assert.equal(shown.length,1);assert.match(messages[0],/读取失败/);
});
