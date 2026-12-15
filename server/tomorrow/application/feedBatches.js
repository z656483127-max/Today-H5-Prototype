// L4 read-only date projections + 历史日读取（第4轮最小闭环）：
//   - 列表 readFeedBatches = 「当前分组」：用户主动打开今日页 → 数据源用 Feed 的「今日浏览视图」
//     （view=today：今天相关的全部任务，含判定 later/skip；判定结果照常保留），实时计算日期分组；
//     batchId 只按 dayKey 派生（day-YYYY-MM-DD，同日分页 day-YYYY-MM-DD-<offset>），
//     内容指纹不再进入身份——内容变化不影响已发布批次身份。
//   - readFeedBatches({dayKey}) = 「指定历史日」：只服务该日批次（可游标翻页），历史读取语义不变
//     （仍走默认 Feed：把当前被撤回（不再给/降档）或禁提（屏蔽链）的卡保留下来、复用 suppressed
//     标记，ADOPT-ROLLBACK：不静默丢掉历史里已受控的卡）。
//   - readFeedBatch = 单批兼容读（day-* id），按 dayKey 最小重算历史日，不做持久快照。
// Existing Feed remains the sole admission/judgment authority.
import {createHash,randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';
import {readTodayFeed} from './feed.js';
import {storeForOwner} from './persistence.js';
import {generateCardJson} from '../generate/service.js';
const ephemeral=randomBytes(32),ttl=15*60*1000;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail=(code,status=400)=>({status,body:{object:'error',code}});
const DAY_KEY=/^\d{4}-\d{2}-\d{2}$/,DAY_BATCH=/^day-(\d{4}-\d{2}-\d{2})(?:-(\d{1,6}))?$/;
function keyFor(env){const secret=env.FEED_BATCHES_CURSOR_SECRET;if(secret!==undefined&&(typeof secret!=='string'||secret.length<32))throw Error('secret');return secret?createHash('sha256').update(secret).digest():ephemeral;}
function seal(value,key){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);const bytes=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64url');}
function open(token,key){if(typeof token!=='string'||token.length>8192||!/^[A-Za-z0-9_-]+$/.test(token))throw Error('cursor');const bytes=Buffer.from(token,'base64url');if(bytes.length<29)throw Error('cursor');const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));decipher.setAuthTag(bytes.subarray(12,28));return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString());}
function formatter(zone){const f=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'});return value=>{const parts=Object.fromEntries(f.formatToParts(value).map(p=>[p.type,p.value]));return `${parts.year}-${parts.month}-${parts.day}`;};}
function stamp(value){if(typeof value!=='number'&&typeof value!=='string')return null;const n=typeof value==='number'?value:Date.parse(value);return Number.isFinite(n)&&Math.abs(n)<=8.64e15?n:null;}
function labelFor(day,today,yesterday){return day===today?'今天':day===yesterday?'昨天':day==='unknown'?'日期待确认':day>today?'未来':'更早';}
// 稳定身份：只绑定 dayKey（及同日分页位），不含内容指纹——内容变化不改已发布批次身份。
function stableBatchId(day,offset){return offset===0?'day-'+day:'day-'+day+'-'+offset;}
function validDayKey(value){if(typeof value!=='string'||!DAY_KEY.test(value))return false;const at=Date.parse(value+'T12:00:00Z');return Number.isFinite(at)&&new Date(at).toISOString().slice(0,10)===value;}
export async function readFeedBatches(actor,stateHeader,{env=process.env,cursor,limit,dayKey,timeZone='Asia/Shanghai',nowMs=Date.now(),feed=readTodayFeed,ownerStore=storeForOwner}={}){
 if(env.FEED_BATCHES!=='1')return fail('feed_batches.disabled',404);
 if(typeof actor!=='string'||!actor.trim())return fail('feed_batches.unauthorized',401);
 let calendar,key,position=null;
 try{calendar=formatter(timeZone);calendar(nowMs);key=keyFor(env);}catch{return fail('feed_batches.invalid_configuration');}
 if(dayKey!==undefined&&!validDayKey(dayKey))return fail('feed_batches.invalid_day_key');
 const historical=dayKey!==undefined;
 if(cursor!==undefined){try{position=open(cursor,key);}catch{return fail('feed_batches.invalid_cursor');}}
 const size=limit===undefined?(position?.limit??5):Number(limit);
 if(!Number.isSafeInteger(size)||size<1||size>10||limit!==undefined&&!/^\d+$/.test(String(limit)))return fail('feed_batches.invalid_limit');
 const scope=digest([actor,timeZone,stateHeader??null,dayKey??null]);
 if(position&&(position.v!==1||position.scope!==scope||position.limit!==size||!Number.isFinite(position.at)||position.at>nowMs||!Array.isArray(position.pending)||position.pending.length>3))return fail('feed_batches.invalid_cursor');
 if(position&&nowMs-position.at>ttl)return fail('feed_batches.cursor_expired',410);
 try{
 // 当前分组 = 用户主动看今日页（浏览语义）：取「今日浏览视图」数据源，今天相关的全部任务都进批次
 // （判定为 later/skip 的也进，decision 照常保留），不再只取「此刻该给」的推送候选；
 // 指定历史日 = 历史读取语义不变：仍走默认 Feed（撤回/禁提复用 suppressed 标记，不新增可见性）。
 // R7.2 QA hotfix（feed cursor 409）：同一轮翻页复用 cursor.at 作为 feed 的 now，保证 deliveryId / plannedRelay.pushedAt
 // 在后续页（稍后时刻重新请求）仍一致；否则 fingerprint 对整组 items 做 hash 必判 snapshot_changed。真实内容变化仍由 fingerprint/version 拦。
 const feedNow=position?.at??nowMs;
 const result=await feed(actor,stateHeader,historical?{history:true}:{history:true,view:'today',timeZone,now:feedNow});if(result.status!==200)return result;
 const store=ownerStore(actor),groups=new Map();
 for(const item of result.body.items){
  const presented=['give_now','give_brief'].includes(item.decision)&&item.suppressed!==true;
  // 历史日读取：被撤回（当前不给/降档）或禁提（屏蔽链）的卡保留，内容不变、复用 suppressed 标记；
  // 今日浏览视图（当前分组）：Feed 已按「今天相关」过滤，这里只排除禁提，defer/drop 如实进入今日批次。
  const browsed=!historical&&item.suppressed!==true;
  const controlled=historical&&!presented&&(item.suppressed===true||item.decision==='skip');
  if(!presented&&!browsed&&!controlled)continue;
  const task=store.tasks.get(item.id);if(!task)throw Error('missing_task');
  const at=stamp(Object.hasOwn(item,'createdAt')?item.createdAt:task.createdAt);const day=at===null?'unknown':calendar(at);
  if(historical&&day!==dayKey)continue;
  if(Object.hasOwn(item,'taskVersion')&&((task.version??task.updatedAt??task.createdAt??null)!==item.taskVersion||task.createdAt!==item.createdAt))return fail('feed_batches.snapshot_changed',409);
  const taskVersion=task.version??task.updatedAt??task.createdAt??null;
  let card=item.card;
  if(env.CARD_SCHEMA_V2==='1'){const actionPayloads={};for(const a of card?.elements?.actions??[]){if(a.type==='chat.composer.fill')actionPayloads[a.id]={text:card.elements.title};else if(a.type==='web.open'&&(item.brief?.source?.url??item.brief?.url))actionPayloads[a.id]={url:item.brief.source?.url??item.brief.url};}const converted=generateCardJson(card,{env,dialect:'feed/v1',kind:'task',actionPayloads});if(!converted.ok)return fail('feed_batches.card_invalid',422);card=converted.card;}
  const rows=groups.get(day)??[];rows.push({...item,card,taskVersion,suppressed:presented?item.suppressed===true:(historical?true:false)});groups.set(day,rows);
 }
 const days=[...groups.keys()].sort((a,b)=>a==='unknown'?1:b==='unknown'?-1:b.localeCompare(a));
 // Bind full payload: a changed decision, version, source, order or membership invalidates pagination.
 const fingerprint=digest(historical?[dayKey,groups.get(dayKey)??[]]:days.map(day=>[day,groups.get(day)]));
 if(position&&position.fingerprint!==fingerprint)return fail('feed_batches.snapshot_changed',409);
 // 显式历史日没有可读数据：如实空结果，不编批次。
 if(historical&&!groups.has(dayKey))return {status:200,body:{object:'feed-batches',batches:[],nextCursor:null,hasMore:false,serverTime:new Date(nowMs).toISOString()}};
 let pending=position?.pending??(historical?[{day:dayKey,offset:0}]:[]),before=position?.before??null;
 if(pending.some(p=>!p||typeof p.day!=='string'||!Number.isSafeInteger(p.offset)||p.offset<0||!groups.has(p.day)||p.offset>=groups.get(p.day).length))return fail('feed_batches.invalid_cursor');
 if(historical&&(pending.length!==1||pending[0].day!==dayKey))return fail('feed_batches.invalid_cursor');
 const candidates=historical?[]:days.filter(day=>before===null||days.indexOf(day)>days.indexOf(before));
 while(!historical&&pending.length<3&&candidates.length){const day=candidates.shift();pending.push({day,offset:0});before=day;}
 const today=calendar(nowMs),yesterday=new Date(Date.parse(today+'T12:00:00Z')-86400000).toISOString().slice(0,10),batches=[],next=[];
 for(const p of pending){const rows=groups.get(p.day),items=rows.slice(p.offset,p.offset+size),more=p.offset+items.length<rows.length;
  batches.push({batchId:stableBatchId(p.day,p.offset),dayKey:p.day,label:labelFor(p.day,today,yesterday),items,count:items.length,hasMore:more});
  if(more)next.push({day:p.day,offset:p.offset+items.length});
 }
 const hasMore=next.length>0||candidates.length>0;
 const nextCursor=hasMore?seal({v:1,scope,limit:size,at:position?.at??nowMs,pending:next,before,fingerprint},key):null;
 return {status:200,body:{object:'feed-batches',batches,nextCursor,hasMore,serverTime:new Date(nowMs).toISOString()}};
 }catch{return fail('feed_batches.unavailable',503);}
}
// 单批兼容读（供 /feed/batches/[batchId] 永久链接）：按 day-* id 解析 dayKey/offset，
// 最小重算该历史日（不做持久快照，publishedAt 不再声称）；未知/异日批次显式 404。
export async function readFeedBatch(actor,batchId,{env=process.env,stateHeader=null,timeZone='Asia/Shanghai',nowMs=Date.now(),feed=readTodayFeed,ownerStore=storeForOwner}={}){
 if(env.FEED_BATCHES!=='1')return fail('feed_batches.disabled',404);
 if(typeof actor!=='string'||!actor.trim())return fail('feed_batches.unauthorized',401);
 const match=typeof batchId==='string'?DAY_BATCH.exec(batchId):null;
 if(!match)return fail('feed_batches.invalid_batch_id');
 const result=await readFeedBatches(actor,stateHeader,{env,timeZone,nowMs,feed,ownerStore,dayKey:match[1]});
 if(result.status!==200)return result;
 const batch=result.body.batches.find(row=>row.batchId===batchId);
 if(!batch)return fail('feed_batches.not_found',404);
 return {status:200,body:{object:'feed-batch',batch:{...batch,serverTime:result.body.serverTime}}};
}
