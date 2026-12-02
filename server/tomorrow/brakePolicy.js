import { createHash } from 'node:crypto';
import { createBrakeStore, withBrake } from './brake.js';
import { notificationHoldForTask } from './readModels/notificationHold.js';
import { screenEntry } from './pushService.js';
import { candidatePipelineEnabled, readRoutedTasks } from './candidatePipeline.js';
import { storeForOwner } from './authn/ownerStore.js';
import { defaultFeedbackStore } from './feedback.js';
import { createSuppressionStore } from './suppression.js';
import { createSceneStore, SCENES } from './sceneContext.js';

const SOFT_CODES = new Set(['user_muted','suppressed','user_deferred','not_now','user_dismiss','user_not_interested']);
export const negotiableGate = gate => gate?.hold === true && SOFT_CODES.has(gate.code);

// Bind the correction to the current constraint sources, not just a label such as "dismiss".
// A new feedback record, changed task disposition, or changed suppression invalidates the correction.
export function reviewNotificationBrake(task, ctx, {scene='work',hour=new Date(ctx.now).getHours(),store=createBrakeStore({now:()=>ctx.now})}={}) {
  const gate=notificationHoldForTask(task,ctx,withBrake)||screenEntry({entry:{taskId:task.id},scene,hour,now:ctx.now});
  if(!gate.hold)return gate;
  const basis={code:gate.code,reason:gate.reason,status:task.status,disposition:task.disposition||'pending',
    taskState:ctx.fbS.getTaskState({actor:ctx.actor,taskId:task.id})||null,
    feedbacks:ctx.fbS.listFeedback({actor:ctx.actor,taskId:task.id}),rules:ctx.suppressionRules,scene};
  const raw={...gate,contextKey:createHash('sha256').update(JSON.stringify(basis)).digest('hex')};
  if(!negotiableGate(gate))return {...raw,canOverride:false};
  const evaluated=store.evaluate({actor:ctx.actor,taskId:task.id,gate:raw});
  return {...raw,...evaluated,blocked:evaluated.hold,canOverride:true,
    overrideScope:'task_current_constraints',
    negotiationNote:'仅对这条任务当前已有的软约束作一次例外，最长24小时；不撤销原反馈或全局规则，出现新约束后重新判断'};
}

export function reviewOwnedTaskBrake({actor,taskId,now=Date.now(),store=createBrakeStore()}={}) {
  try {
    const taskStore=storeForOwner(actor),task=taskStore.tasks.get(taskId);
    if(!task)return {ok:false,status:404,code:'brake.not_found',message:'任务不存在'};
    if(task.status!=='succeeded')return {ok:false,status:409,code:'brake.execution_incomplete',message:'任务尚未成功完成，请先核对执行结果'};
    if(candidatePipelineEnabled()){
      const routed=readRoutedTasks({actor,taskStore,now,taskId,limit:1});
      if(!routed.ok)return {...routed,status:503};
      if(!routed.tasks.length)return {ok:false,status:409,code:'brake.candidate_ineligible',message:'来源已过期或未通过准入，请先核实来源，不能强行投递'};
    }
    const fbS=defaultFeedbackStore().fresh();
    if(fbS.error)return {ok:false,status:503,code:'feedback.storage_error',message:'反馈不可读，未放行'};
    const suppressionRules=createSuppressionStore().list(actor,{includeRevoked:false}).rules;
    const selected=createSceneStore().get(actor).scene,scene=SCENES.includes(selected)?selected:'work';
    const gate=reviewNotificationBrake(task,{actor,now,fbS,suppressionRules},{scene,store});
    return {ok:true,task,gate};
  }catch{return {ok:false,status:503,code:'brake.storage_error',message:'无法读取协商依据，请稍后重试'};}
}
