import { createHash } from 'node:crypto';
import { readCardTask, cardReceiptCommand } from '../readModels/cardActions.js';
import { readTodayFeed } from './feed.js';
import { savedResultFacts } from '../evidenceChain.js';
import { presentBrief } from '../presentation/brief.js';
import { presentCardContract } from '../presentation/feed.js';

const fail=(status,code,message)=>({status,body:{ok:false,object:'error',code,message}});
function revision(task){return createHash('sha256').update(JSON.stringify([task.id,task.status,task.disposition,task.result,task.outputFiles])).digest('hex');}
function link(task,origin){
  const urls=[task.result?.evidence?.url,...(task.outputFiles||[]).map(f=>typeof f==='string'?f:f?.url)];
  for(const value of urls){
    if(typeof value!=='string'||!value.trim()||/[\\\u0000-\u0020]/u.test(value))continue;
    try{const u=new URL(value,origin);if(['http:','https:'].includes(u.protocol)&&!u.username&&!u.password)return u.href;}catch{}
  }
  return null;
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
  return {status:200,body:{ok:true,task,card,eligible,revision:revision(task)}};
}
export async function runCardAction({actor,taskId,input,origin,stateHeader}){
  try{
    const current=await readTaskCard(actor,taskId,stateHeader);
    if(current.status!==200)return current;
    if(!current.body.eligible)return fail(409,'card.ineligible','这条任务当前不适合操作，请刷新后核对');
    const {task}=current.body;
    if(input.stage==='ack'){
      if(!['opened','filled','blocked'].includes(input.outcome)||typeof input.receiptId!=='string')return fail(400,'card.invalid_ack','动作回执无效');
      const r=cardReceiptCommand(actor,{taskId,receiptId:input.receiptId,outcome:input.outcome,revision:current.body.revision},false);
      return r.ok?{status:200,body:{object:'card-action',...r,receiptKind:'browser_report_only'}}:fail(r.status,r.code,'动作回执未写入，请刷新核对');
    }
    if(!['open','reply'].includes(input.action)||typeof input.requestId!=='string'||!/^[A-Za-z0-9._-]{1,100}$/.test(input.requestId))
      return fail(400,'card.invalid_action','动作或请求编号无效');
    const url=input.action==='open'?link(task,origin):null;
    if(input.action==='open'&&!url)return fail(409,'card.no_safe_link','这条任务没有可打开的有效链接');
    const r=cardReceiptCommand(actor,{taskId,requestId:input.requestId,type:input.action==='open'?'web.open':'chat.composer.fill',
      revision:current.body.revision,url,replyContext:{taskId,conversationId:task.conversationId||'main',title:task.name}},true);
    return r.ok?{status:200,body:{object:'card-action',...r,executed:false,receiptKind:'browser_report_only'}}:fail(r.status,r.code,'请求编号已绑定其他动作');
  }catch{return fail(503,'card.storage_error','卡片动作暂时不可用，请重试');}
}
