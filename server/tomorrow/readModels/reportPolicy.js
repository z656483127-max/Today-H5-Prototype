// User-ratified object/version policy: a report narrows only the reported object
// version (presentation/auto-delivery). No topic generalization, score or threshold.
// Withdrawal = the feedback row is gone, so the narrowing stops on the next read.
// A changed target version no longer matches and is judged again from scratch.
// 接缝③+①：版本只认任务权威 task.version；无版本/非法版本 → unavailable（不用 updatedAt/createdAt 冒充）。
export function objectReportFor({actor,task,feedback,env=process.env}){
 if(!task||typeof task.id!=='string'||!feedback||typeof feedback.listFeedback!=='function')return {active:false,feedbackIds:[],unavailable:true};
 const version=task.version;
 if(version===undefined||version===null)return {active:false,feedbackIds:[],unavailable:true};
 if(!((typeof version==='number'&&Number.isFinite(version))||(typeof version==='string'&&version.length>0)))return {active:false,feedbackIds:[],unavailable:true};
 // 旧管理入口写的 report 仍只在 MANAGE_BYPASS=1 时参与判定（保持原口径）；
 // 新一代用户卡片反馈入口写入的 report 带 reportSource='card-feedback'，它属于普通用户能力，
 // 不依赖管理总开关：在 MANAGE_BYPASS=0 的生产默认下同样只收窄「本人 × 同任务 × 同版本」，换版本/他人/撤回即失效。
 const gated=env.MANAGE_BYPASS!=='1';
 const rows=feedback.listFeedback({actor,taskId:task.id}).filter(f=>f.actor===actor&&f.taskId===task.id&&f.kind==='rating'&&f.rating==='down'&&f.reportScope==='task_version'&&f.reportTargetVersion===version&&(!gated||f.reportSource==='card-feedback'));
 if(gated&&!rows.length)return {active:false,feedbackIds:[]};
 return {active:rows.length>0,feedbackIds:rows.map(f=>f.feedbackId),version};
}
