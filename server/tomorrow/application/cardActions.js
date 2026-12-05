import { createHash } from 'node:crypto';
import { readCardTask, cardReceiptCommand } from '../readModels/cardActions.js';
import { readTodayFeed } from './feed.js';
import { savedResultFacts } from '../evidenceChain.js';
import { presentBrief } from '../presentation/brief.js';
import { presentCardContract } from '../presentation/feed.js';

const fail=(status,code,message)=>({status,body:{ok:false,object:'error',code,message}});

// ③ 第 1 轮版本权威联动：任务内容版本只认 store 投影的权威 task.version（正整数）；
// 缺失/非法视为「暂无权威版本」，不用 updatedAt/createdAt 冒充（口径与 card-api/reportPolicy 一致）。
export function authoritativeTaskVersion(task){
  return Number.isInteger(task?.version)&&task.version>=1?task.version:null;
}
// 回执绑定散列：version 是权威内容版本（name/description 变化、result/checkpoint 写入都会推进），
// 必须并入散列，旧版本卡片动作的回执确认才会被识别为内容已变（card.task_changed）。
function revision(task){return createHash('sha256').update(JSON.stringify([task.id,task.version,task.status,task.disposition,task.result,task.outputFiles])).digest('hex');}
function link(task,origin){
  const urls=[task.result?.evidence?.url,...(task.outputFiles||[]).map(f=>typeof f==='string'?f:f?.url)];
  for(const value of urls){
    if(typeof value!=='string'||!value.trim()||/[\\\u0000-\u0020]/u.test(value))continue;
    try{const u=new URL(value,origin);if(['http:','https:'].includes(u.protocol)&&!u.username&&!u.password)return u.href;}catch{}
  }
  return null;
}
// ① 原卡片引用：kind=当时判断卡的形态（give_now/give_brief），summary=卡片结论；读不到就显式 null，不编。
function cardReferenceOf(decision,elements){
  return {kind:typeof decision==='string'?decision:null,summary:typeof elements?.conclusion==='string'?elements.conclusion:null};
}
export async function readTaskCard(actor,taskId,stateHeader){
  const task=readCardTask(actor,taskId);
  if(!task)return fail(404,'card.not_found','任务不存在');
  const feed=await readTodayFeed(actor,stateHeader,{});
  if(feed.status!==200)return feed;
  const item=feed.body.items.find(i=>i.id===taskId);
  const eligible=!!item && ['give_now','give_brief'].includes(item.decision)&&!item.suppressed;
  const brief=presentBrief(savedResultFacts(task));
  const card=presentCardContract({id:taskId,title:task.name,brief,decision:item?.decision,
    timing:{createdAt:task.createdAt,dueAt:task.dueAt??null,freshUntil:brief.source.freshUntil},
    eligible,hasLink:!!link(task,'https://placeholder.invalid')});
  return {status:200,body:{ok:true,task,card,eligible,revision:revision(task),taskVersion:authoritativeTaskVersion(task)}};
}
// ② 对话上下文注入协议（解析侧，纯函数）：前端 composer 已填「关于「标题」（任务 taskId）：」；
// 后端从下一句话解析该引用。支持可选版本尾巴（任务 taskId@v3）；无关文本返回 null。
export function parseCardReference(text){
  if(typeof text!=='string')return null;
  const m=/[（(]\s*任务\s*([A-Za-z0-9][A-Za-z0-9._-]{0,127})(?:@v(\d{1,9}))?\s*[）)]/u.exec(text);
  if(!m)return null;
  return {taskId:m[1],...(m[2]!==undefined?{taskVersion:Number(m[2])}:{})};
}
// ② 解析并解析卡片引用：任务必须存在且属于当前账号；版本一律以权威 task.version 为准。
// 引用自带的版本与权威不一致 → stale（不拒绝对话，标记过期供核对）；解析失败不抛异常。
export async function resolveCardReference(actor,text,stateHeader){
  const ref=parseCardReference(text);
  if(!ref)return {referenced:false};
  try{
    const card=await readTaskCard(actor,ref.taskId,stateHeader);
    if(card.status!==200)return {referenced:true,taskId:ref.taskId,ok:false,status:409,
      code:card.status===404?'card.reference_task_missing':'card.reference_task_unavailable',
      message:card.body?.message||'引用的任务当前不可用，请刷新后核对'};
    const task=card.body.task;
    const authoritative=authoritativeTaskVersion(task);
    const stale=ref.taskVersion!==undefined&&(authoritative===null||ref.taskVersion!==authoritative);
    return {referenced:true,taskId:ref.taskId,ok:true,reference:{
      taskId:ref.taskId,taskVersion:authoritative,
      card:cardReferenceOf(card.body.card?.decision,card.body.card?.elements),
      title:typeof task?.name==='string'?task.name:null,stale}};
  }catch{
    return {referenced:true,taskId:ref.taskId,ok:false,status:503,code:'card.reference_storage_error',message:'卡片引用暂时无法解析，请稍后重试'};
  }
}
// ③ 卡片动作提交时校验 taskVersion（可选携带）：非法 → 400；权威版本缺失 → 409 unavailable；
// 与权威不一致（旧版本卡片）→ 409 过期。不携带保持兼容（旧前端仍可用，回执侧另有 revision 兜底）。
function validateSubmittedTaskVersion(task,input){
  if(input?.taskVersion===undefined)return null;
  if(!Number.isInteger(input.taskVersion)||input.taskVersion<1)return fail(400,'card.invalid_task_version','任务版本无效，请刷新后核对');
  const authoritative=authoritativeTaskVersion(task);
  if(authoritative===null)return fail(409,'card.task_version_unavailable','该任务暂无权威版本，请刷新后核对');
  if(input.taskVersion!==authoritative)return fail(409,'card.task_version_stale','任务内容已更新，这张卡片已过期，请刷新后重试');
  return null;
}
export async function runCardAction({actor,taskId,input,origin,stateHeader}){
  try{
    const current=await readTaskCard(actor,taskId,stateHeader);
    if(current.status!==200)return current;
    if(!current.body.eligible)return fail(409,'card.ineligible','这条任务当前不适合操作，请刷新后核对');
    const {task}=current.body;
    const versionCheck=validateSubmittedTaskVersion(task,input);
    if(versionCheck)return versionCheck;
    if(input.stage==='ack'){
      if(!['opened','filled','blocked'].includes(input.outcome)||typeof input.receiptId!=='string')return fail(400,'card.invalid_ack','动作回执无效');
      const r=cardReceiptCommand(actor,{taskId,receiptId:input.receiptId,outcome:input.outcome,revision:current.body.revision},false);
      return r.ok?{status:200,body:{object:'card-action',...r,receiptKind:'browser_report_only'}}:fail(r.status,r.code,'动作回执未写入，请刷新核对');
    }
    if(!['open','reply'].includes(input.action)||typeof input.requestId!=='string'||!/^[A-Za-z0-9._-]{1,100}$/.test(input.requestId))
      return fail(400,'card.invalid_action','动作或请求编号无效');
    const url=input.action==='open'?link(task,origin):null;
    if(input.action==='open'&&!url)return fail(409,'card.no_safe_link','这条任务没有可打开的有效链接');
    // ①「问问」上下文：任务 + 权威版本 + 原卡片 kind/summary 引用（供对话下一句话引用）。
    const taskVersion=authoritativeTaskVersion(task);
    const r=cardReceiptCommand(actor,{taskId,requestId:input.requestId,type:input.action==='open'?'web.open':'chat.composer.fill',
      revision:current.body.revision,url,taskVersion,
      replyContext:{taskId,taskVersion,card:cardReferenceOf(current.body.card?.decision,current.body.card?.elements),
        conversationId:task.conversationId||'main',title:task.name}},true);
    return r.ok?{status:200,body:{object:'card-action',...r,taskVersion,executed:false,receiptKind:'browser_report_only'}}:fail(r.status,r.code,'请求编号已绑定其他动作');
  }catch{return fail(503,'card.storage_error','卡片动作暂时不可用，请重试');}
}
