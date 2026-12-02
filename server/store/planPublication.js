import {candidatePipelineEnabled,getPublishedSource,publishCandidate as routeCandidatePublication} from '../tomorrow/candidatePipeline.js';

// Task completion and candidate publication are separate durable facts. A retry may repair
// publication after the task committed; it must never execute the task a second time.
export function routeCandidateForCompletedPlan(result, actor) {
  if (!candidatePipelineEnabled() || !result.ok) return result;
  const {run,task} = result;
  const evidence = run?.draft?.evidence;
  const fact = run?.draft?.items?.map(item => item.what).filter(Boolean).join('；') || task?.name;
  let admission;
  try {
    const prior = getPublishedSource({actor,sourceKind:'plan',sourceId:run?.id});
    if (!prior.ok) admission = prior;
    else if (prior.publication) admission = prior.publication;
    else {
      // User dismiss/defer/suppression are revocable presentation constraints, read
      // afresh by Feed/push. Freezing them here would make a withdrawal ineffective.
      admission = routeCandidatePublication({
        actor, sourceKind:'plan', sourceId:run?.id,
        source:{id:run?.id,name:'用户确认的任务草案',draftVersion:run?.draftVersion},
        payload:{fact,evidences:[{text:evidence?.sourceText,url:evidence?.url,observedAt:evidence?.occurredAt}],
          freshUntil:evidence?.freshUntil || task?.result?.freshUntil},
        target:{type:'task',id:task?.id},
      });
    }
  } catch {
    admission = {ok:false,code:'candidate_queue.storage_error',status:503,message:'任务已保存，候选接线失败，请重试确认'};
  }
  if (!admission.ok) return {...result,ok:false,status:admission.status || 503,
    code:admission.code,reasonCode:admission.reasonCode,error:admission.message,
    taskCommitted:true,taskId:task?.id,candidateAdmission:admission};
  return {...result,candidateAdmission:admission};
}
