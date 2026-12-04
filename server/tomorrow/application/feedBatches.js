// L4 read-only date projections. Existing Feed remains the sole admission/judgment authority.
import {createHash,randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';
import {readTodayFeed} from './feed.js';
import {storeForOwner} from './persistence.js';
import {generateCardJson} from '../generate/service.js';
const ephemeral=randomBytes(32),ttl=15*60*1000;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail=(code,status=400)=>({status,body:{object:'error',code}});
function keyFor(env){const secret=env.FEED_BATCHES_CURSOR_SECRET;if(secret!==undefined&&(typeof secret!=='string'||secret.length<32))throw Error('secret');return secret?createHash('sha256').update(secret).digest():ephemeral;}
function seal(value,key){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);const bytes=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64url');}
function open(token,key){if(typeof token!=='string'||token.length>8192||!/^[A-Za-z0-9_-]+$/.test(token))throw Error('cursor');const bytes=Buffer.from(token,'base64url');if(bytes.length<29)throw Error('cursor');const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));decipher.setAuthTag(bytes.subarray(12,28));return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString());}
function formatter(zone){const f=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'});return value=>{const parts=Object.fromEntries(f.formatToParts(value).map(p=>[p.type,p.value]));return `${parts.year}-${parts.month}-${parts.day}`;};}
function stamp(value){if(typeof value!=='number'&&typeof value!=='string')return null;const n=typeof value==='number'?value:Date.parse(value);return Number.isFinite(n)&&Math.abs(n)<=8.64e15?n:null;}
export async function readFeedBatches(actor,stateHeader,{env=process.env,cursor,limit,timeZone='Asia/Shanghai',nowMs=Date.now(),feed=readTodayFeed,ownerStore=storeForOwner}={}){
 if(env.FEED_BATCHES!=='1')return fail('feed_batches.disabled',404);
 if(typeof actor!=='string'||!actor.trim())return fail('feed_batches.unauthorized',401);
 let calendar,key,position=null;
 try{calendar=formatter(timeZone);calendar(nowMs);key=keyFor(env);}catch{return fail('feed_batches.invalid_configuration');}
 if(cursor!==undefined){try{position=open(cursor,key);}catch{return fail('feed_batches.invalid_cursor');}}
 const size=limit===undefined?(position?.limit??5):Number(limit);
 if(!Number.isSafeInteger(size)||size<1||size>10||limit!==undefined&&!/^\d+$/.test(String(limit)))return fail('feed_batches.invalid_limit');
 const scope=digest([actor,timeZone,stateHeader??null]);
 if(position&&(position.v!==1||position.scope!==scope||position.limit!==size||!Number.isFinite(position.at)||position.at>nowMs||!Array.isArray(position.pending)||position.pending.length>3))return fail('feed_batches.invalid_cursor');
 if(position&&nowMs-position.at>ttl)return fail('feed_batches.cursor_expired',410);
 try{
 const result=await feed(actor,stateHeader,{history:true});if(result.status!==200)return result;
 const store=ownerStore(actor),groups=new Map();
 for(const item of result.body.items){
  if(!['give_now','give_brief'].includes(item.decision)||item.suppressed===true)continue;
  const task=store.tasks.get(item.id);if(!task)throw Error('missing_task');
  if(Object.hasOwn(item,'taskVersion')&&((task.version??task.updatedAt??task.createdAt??null)!==item.taskVersion||task.createdAt!==item.createdAt))return fail('feed_batches.snapshot_changed',409);
  const at=stamp(Object.hasOwn(item,'createdAt')?item.createdAt:task.createdAt);const day=at===null?'unknown':calendar(at);
  const taskVersion=task.version??task.updatedAt??task.createdAt??null;
  let card=item.card;
  if(env.CARD_SCHEMA_V2==='1'){const actionPayloads={};for(const a of card?.elements?.actions??[]){if(a.type==='chat.composer.fill')actionPayloads[a.id]={text:card.elements.title};else if(a.type==='web.open'&&(item.brief?.source?.url??item.brief?.url))actionPayloads[a.id]={url:item.brief.source?.url??item.brief.url};}const converted=generateCardJson(card,{env,dialect:'feed/v1',kind:'task',actionPayloads});if(!converted.ok)return fail('feed_batches.card_invalid',422);card=converted.card;}
  const rows=groups.get(day)??[];rows.push({...item,card,taskVersion,suppressed:item.suppressed===true});groups.set(day,rows);
 }
 const days=[...groups.keys()].sort((a,b)=>a==='unknown'?1:b==='unknown'?-1:b.localeCompare(a));
 // Bind full payload: a changed decision, version, source, order or membership invalidates pagination.
 const fingerprint=digest(days.map(day=>[day,groups.get(day)]));
 if(position&&position.fingerprint!==fingerprint)return fail('feed_batches.snapshot_changed',409);
 let pending=position?.pending??[],before=position?.before??null;
 if(pending.some(p=>!p||typeof p.day!=='string'||!Number.isSafeInteger(p.offset)||p.offset<0||!groups.has(p.day)||p.offset>=groups.get(p.day).length))return fail('feed_batches.invalid_cursor');
 const candidates=days.filter(day=>before===null||days.indexOf(day)>days.indexOf(before));
 while(pending.length<3&&candidates.length){const day=candidates.shift();pending.push({day,offset:0});before=day;}
 const today=calendar(nowMs),yesterday=new Date(Date.parse(today+'T12:00:00Z')-86400000).toISOString().slice(0,10),batches=[],next=[];
 for(const p of pending){const rows=groups.get(p.day),items=rows.slice(p.offset,p.offset+size),more=p.offset+items.length<rows.length;
  batches.push({batchId:'batch-'+digest([actor,p.day,p.offset,size,fingerprint]).slice(0,24),dayKey:p.day,label:p.day===today?'今天':p.day===yesterday?'昨天':p.day==='unknown'?'日期待确认':p.day>today?'未来':'更早',items,count:items.length,hasMore:more});
  if(more)next.push({day:p.day,offset:p.offset+items.length});
 }
 const hasMore=next.length>0||candidates.length>0;
 const nextCursor=hasMore?seal({v:1,scope,limit:size,at:position?.at??nowMs,pending:next,before,fingerprint},key):null;
 return {status:200,body:{object:'feed-batches',batches,nextCursor,hasMore,serverTime:new Date(nowMs).toISOString()}};
 }catch{return fail('feed_batches.unavailable',503);}
}
