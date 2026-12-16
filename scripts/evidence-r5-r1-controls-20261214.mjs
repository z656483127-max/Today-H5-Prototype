import fs from 'node:fs';
const BASE='http://127.0.0.1:3820';
let COOKIE='';
{const r=await fetch(BASE+'/api/tomorrow/authn/login',{method:'POST',headers:{'content-type':'application/json',origin:BASE,referer:BASE+'/login','x-requested-with':'fetch'},body:JSON.stringify({username:'beta05',password:(process.env.BETA05_PASSWORD || '')})});const m=/tomorrow_session=([^;]+)/.exec(r.headers.getSetCookie().join(';'));COOKIE='tomorrow_session='+m[1];}
const H=e=>({cookie:COOKIE,origin:BASE,referer:BASE+'/tomorrow.html','x-requested-with':'fetch',...e});
async function g(u){const r=await fetch(BASE+u,{headers:H(),cache:'no-store'});const t=await r.text();let b=null;try{b=JSON.parse(t)}catch{};return{status:r.status,body:b,text:t};}
async function tasks(){const r=await g('/api/tomorrow/tasks?limit=200');const b=r.body||{};return b.items||b.tasks||[];}
async function chat(text,conv,turnId){const t0=Date.now();const r=await fetch(BASE+'/api/chat',{method:'POST',headers:H({'content-type':'application/json'}),body:JSON.stringify({text,conversationId:conv,turnId})});const raw=await r.text();const events=[];for(const block of raw.split(/\n\n+/)){const e=/^event:\s*(.+)$/m.exec(block);const d=/^data:\s*(.+)$/m.exec(block);if(!e)continue;let data=null;if(d){try{data=JSON.parse(d[1])}catch{data=d[1]}}events.push({event:e[1].trim(),data});}let reply='';for(const ev of events)if(ev.event==='message.delta'&&ev.data&&typeof ev.data.delta==='string')reply+=ev.data.delta;return{status:r.status,ms:Date.now()-t0,events,reply:reply.replace(/\s+/g,' ').trim()};}
const after=JSON.parse(fs.readFileSync('D:/r3tmp/r1-repro-after.json','utf8'));
const out={at:new Date().toISOString(),base:BASE,taskDetails:[],sameTurnRetry:null,nonTaskControls:[]};
const all=await tasks();
const wanted=[['带豆包去洗澡','76'],['把报销单交给财务','76'],['把合同寄给客户','76'],['带豆包去洗澡',after.freshControl.conversationId]];
for(const [title,conv] of wanted){
  const ts=all.filter(t=>(String(t.title||t.name)===title)&&String(t.conversationId||'')===conv).sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||'')));
  const t=ts[0];
  if(!t){out.taskDetails.push({title,conv,found:false});continue;}
  const tw=await g('/api/tomorrow/tasks/'+encodeURIComponent(t.id)+'/work');
  const mem=(tw.body&&tw.body.memoryRefs)||[];
  let anchor=null;
  if(mem[0]){const fid=typeof mem[0]==='string'?mem[0]:mem[0].factId;const an=await g('/api/tomorrow/memory/'+encodeURIComponent(fid)+'/anchors');anchor={factId:fid,status:an.status,workRefs:((an.body&&an.body.anchors&&an.body.anchors.workRefs)||[]).map(w=>({kind:w.kind,id:w.id,via:w.via}))};}
  out.taskDetails.push({title,conv,found:true,id:t.id,titleActual:t.title||t.name,createdAt:t.createdAt||null,conversationId:t.conversationId||null,status:t.status||null,disposition:t.disposition||null,dueAt:t.dueAt??null,duePrecision:t.duePrecision??null,taskMemoryRefsTop:(t.memoryRefs||[]).length,taskWorkMemoryRefs:mem.length,taskWorkArtifacts:(tw.body&&tw.body.artifacts||[]).length,anchor});
}
// 同 turn 重试：用第一个 after 尝试的 turnId 重发
{const a=after.attempts[0];const before=(await tasks()).length;const res=await fetch(BASE+'/api/chat',{method:'POST',headers:H({'content-type':'application/json'}),body:JSON.stringify({text:a.phrase,conversationId:a.conversationId,turnId:a.turnId})});const raw=await res.text();const evs=[...raw.matchAll(/^event:\s*(.+)$/gm)].map(m=>m[1].trim());const afterN=(await tasks()).length;out.sameTurnRetry={phrase:a.phrase,turnId:a.turnId,status:res.status,eventNames:[...new Set(evs)],tasksBefore:before,tasksAfter:afterN,tasksUnchanged:before===afterN,bodyHead:raw.slice(0,260)};}
// 非 task 语句不误建（新会话避免长历史与污染）
const controls=[
 {kind:'memory',text:'记住：我喜欢喝乌龙茶',conv:'r5-ctrl-mem-'+Date.now()},
 {kind:'event',text:'明天8点半提醒我上课',conv:'r5-ctrl-event-'+Date.now()},
 {kind:'routine',text:'以后每天9点提醒我上课',conv:'r5-ctrl-routine-'+Date.now()},
 {kind:'chat',text:'我上次让你提醒我什么来着？',conv:'r5-ctrl-chat-'+Date.now()},
 {kind:'document',text:'帮我写一份周报模板',conv:'r5-ctrl-doc-'+Date.now()},
];
for(const c of controls){const old=new Set((await tasks()).map(t=>String(t.id||t.taskId)));const r=await chat(c.text,c.conv,'r5-ctrl-'+c.kind+'-'+Date.now());await new Promise(z=>setTimeout(z,1200));const now=await tasks();const newT=now.filter(t=>!old.has(String(t.id||t.taskId)));const taskCreate= r.events.some(e=>(e.event==='tool.started'&&e.data&&e.data.tool==='task_create')||(e.event==='tool.result'&&e.data&&e.data.tool==='task_create'&&e.data.ok===true));out.nonTaskControls.push({kind:c.kind,text:c.text,status:r.status,ms:r.ms,eventNames:[...new Set(r.events.map(e=>e.event))],taskCreate,newTasks:newT.map(t=>t.title||t.name),reply:r.reply.slice(0,220),intent:(()=>{const e=r.events.find(x=>x.event==='intent.route');return e&&e.data&&{intent:e.data.intent,target:e.data.target,reasonCode:e.data.reasonCode};})()});console.log('control',c.kind,'status='+r.status,'events='+[...new Set(r.events.map(e=>e.event))].join(','),'newTasks='+newT.length,'reply='+r.reply.slice(0,85));}
fs.writeFileSync('D:/r3tmp/r1-after-controls.json',JSON.stringify(out,null,2)+'\n');
console.log('TASKS',JSON.stringify(out.taskDetails.map(t=>({title:t.title,found:t.found,id:t.id,conv:t.conversationId,mem:t.taskWorkMemoryRefs,anchor:t.anchor&&t.anchor.workRefs.length}))).slice(0,1600));
console.log('RETRY',JSON.stringify(out.sameTurnRetry).slice(0,400));
