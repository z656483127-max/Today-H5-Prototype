// User-ratified object/version policy: a report narrows only the reported object
// version (presentation/auto-delivery). No topic generalization, score or threshold.
// Withdrawal = the feedback row is gone, so the narrowing stops on the next read.
// A changed target version no longer matches and is judged again from scratch.
export function objectReportFor({actor,task,feedback,env=process.env}){
 if(env.MANAGE_BYPASS!=='1')return {active:false,feedbackIds:[]};
 if(!task||typeof task.id!=='string'||!feedback||typeof feedback.listFeedback!=='function')return {active:false,feedbackIds:[],unavailable:true};
 const version=task.version??task.updatedAt??task.createdAt;
 if(version===undefined)return {active:false,feedbackIds:[],unavailable:true};
 const rows=feedback.listFeedback({actor,taskId:task.id}).filter(f=>f.actor===actor&&f.taskId===task.id&&f.kind==='rating'&&f.rating==='down'&&f.reportScope==='task_version'&&f.reportTargetVersion===version);
 return {active:rows.length>0,feedbackIds:rows.map(f=>f.feedbackId),version};
}
