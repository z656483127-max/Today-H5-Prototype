import {storeForOwner} from '@/server/tomorrow/application/persistence';
import {ownerWriteSession} from '@/server/tomorrow/ownerRead';
import {parseJsonObject} from '@/server/tomorrow/parseJsonObject';
import {readTodayFeed} from '@/server/tomorrow/application/feed';
import {generateCardJson} from '@/server/tomorrow/generate/service';
export const runtime='nodejs';export const dynamic='force-dynamic';
// 接缝③+①：taskVersion 只认任务权威 version；updatedAt/createdAt 不再冒充版本（无 version → 409）。
const validVersion=(v)=>(typeof v==='number'&&Number.isFinite(v))||(typeof v==='string'&&v.length>0);
export async function POST(request){
 if(process.env.CARD_SCHEMA_V2!=='1')return Response.json({object:'error',code:'card_v2.disabled'},{status:404});
 const session=ownerWriteSession(request);if(!session.ok)return session.response;
 const headers={...session.headers,'Cache-Control':'private, no-store'};
 const error=(code,status)=>Response.json({object:'error',code},{status,headers});
 const parsed=await parseJsonObject(request);if(!parsed.ok)return Response.json(parsed.error,{status:parsed.status,headers});
 const body=parsed.body,id=body.taskId??body.feedItem?.id;
 if(Object.keys(body).some(k=>!['taskId','feedItem'].includes(k))||typeof id!=='string'||!id||id.length>200||body.taskId&&body.feedItem?.id&&body.taskId!==body.feedItem.id)return error('card_v2.invalid_input',400);
 try{
 const tasks=storeForOwner(session.actor).tasks;
 const task=tasks.get(id);if(!task)return error('card_v2.not_found',404);
 const taskVersion=task.version;
 if(!validVersion(taskVersion))return error('card_v2.task_version_unavailable',409);
 const feed=await readTodayFeed(session.actor,request.headers.get('x-tomorrow-state'));
 if(feed.status!==200)return error('card_v2.feed_unavailable',503);
 const item=feed.body.items.find(x=>x.id===id);if(!item||!item.card||!['give_now','give_brief'].includes(item.decision)||item.suppressed)return error('card_v2.not_found',404);
 const actionPayloads={};for(const a of item.card.elements.actions??[]){if(a.type==='chat.composer.fill')actionPayloads[a.id]={text:item.card.elements.title};else if(a.type==='web.open'&&(item.brief?.source?.url??item.brief?.url))actionPayloads[a.id]={url:item.brief.source?.url??item.brief.url};}
 const result=generateCardJson(item.card,{dialect:'feed/v1',kind:'task',actionPayloads});
 if(!result.ok)return error(result.code??'card_v2.invalid_contract',422);
 const current=tasks.get(id);if(!current)return error('card_v2.not_found',404);
 const currentVersion=current.version;if(!validVersion(currentVersion))return error('card_v2.task_version_unavailable',409);
 if(currentVersion!==taskVersion)return error('card_v2.task_version_conflict',409);
 return Response.json({card:result.card,taskVersion},{headers});
 }catch{return error('card_v2.unavailable',503);}
}
