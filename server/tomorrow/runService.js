// Frozen Run drafts: POST generates once; GET/stream/confirm read the same version.
import {createHash} from 'node:crypto';
import {createMemoryStore} from './memory.js';
import { prepareRulePlan, prepareModelRunDraft, readFrozenPlan, prepareRunPayload, resolveRunDraft, splitDraft } from '../store/planDrafts.js';
export { splitDraft };
import {completedPlanResult} from './taskProjection.js';
import {runOne} from './taskWorker.js';
import {planTaskId, earliestDueOf} from './planService.js';
import {isCancelled,markCancelled,clearCancelled,accumulatedOf,fullTextOf,resetAccumulated} from './runStream.js';
import {routeCandidateForCompletedPlan} from '../store/planPublication.js';

const hash=s=>createHash('sha256').update(String(s)).digest('hex');
const bad=(status,error,code)=>({ok:false,status,error,code,...(status===403?{forbidden:true}:{})});
const idOK=x=>typeof x==='string'&&!!x.trim()&&x.length<=128&&!x.includes('\0');
export const RUN_STATUSES=['accepted','previewing','awaiting_confirm','executing','succeeded','failed','cancelled'];
export function runIdOf(operationId){return 'run-'+hash('run|'+operationId).slice(0,16);}
export {payloadHashOf} from '../store/planDrafts.js';

function input(args,mode) {
  if(typeof args.text!=='string'||!args.text.trim()||args.text.length>2000||!idOK(args.actor)||!idOK(args.operationId))return bad(400,'text/operationId/actor invalid');
  return prepareRunPayload(args.text.trim(),args.memoryRefs,mode);
}

function existingResult(taskStore,run,prepared,args,mode) {
  if(run.actor!==args.actor)return bad(403,'operationId owned by another actor');
  if(run.payloadHash!==prepared.payloadHash||run.plannerMode!==mode)return bad(409,'同operationId的输入、模式或引用不一致');
  if(run.status==='cancelled')return bad(409,'run cancelled');
  if(!run.draftVersion){
    if(mode==='fake')return bad(run.status==='accepted'?202:409,run.status==='accepted'?'草案生成中，请读回或取消后重新整理':'生成未完成，请新建整理请求');
    if(!['accepted','previewing','awaiting_confirm'].includes(run.status))return bad(409,'旧Run未冻结，请新建整理请求');
    const gen=prepareRulePlan(run.text,{freeze:true});if(!gen.ok)return bad(400,gen.error);
    const saved=taskStore.runs.setDraft({id:run.id,expectedVersion:0,draft:gen.draft,plannerMode:'rule'});
    if(!saved.ok)return bad(409,'Run已变化，请读回');
  }
  const read=readbackRun(taskStore,{runId:run.id,actor:args.actor,memoryStore:args.memoryStore});
  return read.ok?{...read,duplicate:true}:read;
}

export function acceptRun(taskStore,args) {
  const prepared=input(args,'rule');if(!prepared.ok)return prepared;
  const existed=taskStore.runs.getByOperation(args.operationId);
  if(existed)return existingResult(taskStore,existed,prepared,args,'rule');
  const context=resolveRunDraft(args.actor,prepared.refs,args.memoryStore);if(!context.ok)return context;
  const gen=prepareRulePlan(prepared.text,{freeze:true});if(!gen.ok)return bad(400,gen.error);
  const draft=gen.draft;if(!draft)return bad(422,'规则草案不符合快照契约');
  const id=runIdOf(args.operationId);
  const created=taskStore.runs.create({id,operationId:args.operationId,actor:args.actor,text:prepared.text,payloadHash:prepared.payloadHash,memoryRefs:prepared.refs,status:'previewing',draft,draftVersion:1,plannerMode:'rule'});
  if(!created.created){const row=taskStore.runs.getByOperation(args.operationId);return row?existingResult(taskStore,row,prepared,args,'rule'):bad(409,'Run ID conflict');}
  return {...readbackRun(taskStore,{runId:id,actor:args.actor,memoryStore:args.memoryStore}),duplicate:false};
}

export async function acceptConfiguredRun(taskStore,args) {
  const mode=args.mode ?? process.env.TOMORROW_PLANNER_MODE ?? 'rule';
  if(mode==='rule')return acceptRun(taskStore,args);
  if(mode!=='fake')return bad(503,'该整理模式尚未接入；真实模型保持关闭');
  const prepared=input(args,mode);if(!prepared.ok)return prepared;
  const existed=taskStore.runs.getByOperation(args.operationId);
  if(existed)return existingResult(taskStore,existed,prepared,args,mode);
  const context=resolveRunDraft(args.actor,prepared.refs,args.memoryStore);if(!context.ok)return context;
  const id=runIdOf(args.operationId),providerRequestId=args.operationId;
  const reserved=taskStore.runs.create({id,operationId:args.operationId,actor:args.actor,text:prepared.text,payloadHash:prepared.payloadHash,memoryRefs:prepared.refs,status:'accepted',plannerMode:mode,providerRequestId});
  if(!reserved.created){const row=taskStore.runs.getByOperation(args.operationId);return row?existingResult(taskStore,row,prepared,args,mode):bad(409,'Run ID conflict');}
  const generated=await prepareModelRunDraft({text:prepared.text,actor:args.actor,requestId:providerRequestId,memoryRefs:prepared.refs,memoryStore:args.memoryStore,gateway:args.gateway,signal:args.signal});
  if(!generated.ok){taskStore.runs.failGeneration({id,error:generated.error});return generated;}
  const draft=generated.draft;
  if(!draft){taskStore.runs.failGeneration({id,error:'invalid_snapshot'});return bad(422,'草案校验失败');}
  if(!taskStore.runs.setDraft({id,expectedVersion:0,draft,plannerMode:mode,providerRequestId}).ok)return bad(409,'生成期间Run已变化，未采纳草案');
  return {...readbackRun(taskStore,{runId:id,actor:args.actor,memoryStore:args.memoryStore}),duplicate:false};
}

export function questionsOf(draft) {
  const items=draft?.items||[];
  const qs=[...(draft?.uncertainties||[])];
  for(const it of items){
    const what=it?.what||'';
    const suppliedNote=/用户补充第\d+项说明：/.test(it.sourceQuote||'');
    const needsContact=!suppliedNote && /联系|发给|交给|转交|发送|致电|打电话|通知|询价/.test(what);
    const vagueRef=/那个|这个|他|她|它|哪|某/.test(what);
    if(!it.when) qs.push('「'+what+'」的具体时间？');
    else if(needsContact) qs.push('「'+what+'」的联系对象或联系方式？');
    else if(vagueRef&&!suppliedNote) qs.push('「'+what+'」具体指什么？');
  }
  return qs;
}

export function readbackRun(taskStore,{runId,actor,memoryStore=createMemoryStore()}={}) {
  const run=taskStore.runs.get(runId);if(!run)return bad(404,'run not found');
  if(actor!==undefined&&actor!==null&&run.actor!==actor)return bad(403,'not run owner');
  if(run.status==='accepted'&&!run.draftVersion)return bad(202,'草案尚未就绪，可稍后读回或取消');
  if(!run.draftVersion&&run.status==='succeeded')return {ok:true,run,draft:null,draftVersion:0,mode:run.plannerMode,readOnly:true,stream:{text:'',status:'legacy',replayed:false}};
  const checked=readFrozenPlan(run);if(!checked.ok)return checked;
  // Completed runs are historical records. Do not hydrate them with current memory.
  const historical = run.status === 'succeeded' && run.memoryRefs?.length > 0;
  const context = historical ? checked : resolveRunDraft(run.actor,run.memoryRefs||[],memoryStore,checked.draft);
  if(!context.ok)return context;
  const draft=context.draft,live=historical?null:accumulatedOf(runId);
  const stream=live&&live.draftVersion===run.draftVersion?{status:live.done?'done':(live.status || 'streaming'),chunks:live.chunks,text:live.text,replayed:false}:{status:'idle',chunks:0,text:fullTextOf(run,draft),replayed:true};
  return {ok:true,run,draft,draftVersion:run.draftVersion,mode:run.plannerMode,stream,auditWarnings:auditWarningsOf(run)};
}

export async function clarifyRun(taskStore,{runId,actor,draftVersion,itemIndex,when,note=null,revisionId,memoryStore=createMemoryStore()}) {
  const run=taskStore.runs.get(runId);if(!run)return bad(404,'run not found');
  if(run.actor!==actor)return bad(403,'not run owner');
  const isNote=note!==null&&note!==undefined;
  const field=isNote?'note':'when';
  const value=isNote?note:when;
  if(!idOK(revisionId)||!Number.isInteger(draftVersion)||draftVersion<1||!Number.isInteger(itemIndex)||typeof value!=='string'||!value.trim()||value.length>200)return bad(400,'补答内容/版本/修订ID非法');
  if(!['previewing','awaiting_confirm'].includes(run.status))return bad(409,'当前状态不可修订');
  const revisionHash=hash(JSON.stringify({draftVersion,itemIndex,field,value:value.trim()}));
  if(run.lastRevisionId===revisionId){if(run.lastRevisionHash!==revisionHash)return bad(409,'同修订ID不同内容');return {...readbackRun(taskStore,{runId,actor,memoryStore}),duplicate:true};}
  if(run.draftVersion!==draftVersion)return bad(409,'草案版本已变化，请读回后重试');
  const checked=readFrozenPlan(run);if(!checked.ok)return checked;
  if(itemIndex<0||itemIndex>=checked.draft.items.length)return bad(400,'事项索引非法');
  return memoryStore.withReferences(actor,run.memoryRefs||[],()=>{
    const context=resolveRunDraft(actor,run.memoryRefs||[],memoryStore);if(!context.ok)return context;
    const draft=checked.draft,item=draft.items[itemIndex];
    if(field==='note'){
      // 非时间补答（缺对象/联系方式/指代）：写入 note 并追加来源，降级待确认
      const line='用户补充第'+(itemIndex+1)+'项说明：'+value.trim();
      const priorNote=['对象/联系方式未提供，未编造','时间未提供，未编造'].includes(item.note)?'':item.note;
      item.note=(priorNote?priorNote+'；':'')+value.trim();
      item.sourceQuote+='\n'+line;
      item.confirmNeeded=!item.when;
      draft.evidence.sourceText+='\n'+line;draft.evidence.quotes=[...new Set([...(draft.evidence.quotes||[]),line])];
    } else {
      const line='用户补充第'+(itemIndex+1)+'项时间：'+value.trim();
      item.when=value.trim();item.sourceQuote+='\n'+line;
      if(item.note==='时间未提供，未编造'||item.note==='时间表达需确认，未自动合成日期'){item.note=null;item.confirmNeeded=false;}
      draft.evidence.sourceText+='\n'+line;draft.evidence.quotes=[...new Set([...(draft.evidence.quotes||[]),line])];
      if(draft.items.every(i=>i.when))draft.uncertainties=draft.uncertainties.filter(u=>u!=='部分事项未给出时间，已标为待确认');
      if(draft.items.every(i=>/\d{1,2}[:：]\d{2}/.test(i.when||'')))draft.uncertainties=draft.uncertainties.filter(u=>u!=='未提供具体时间点（仅到时段），未自动补出精确时间');
    }
    if(/用户补充第\d+项说明：/.test(item.sourceQuote||''))item.confirmNeeded=!item.when;
    const unresolvedContact=draft.items.some(i=>/联系|发给|交给|转交|发送|致电|打电话|通知|询价/.test(i.what)&&!/用户补充第\d+项说明：/.test(i.sourceQuote||''));
    if(!unresolvedContact)draft.uncertainties=draft.uncertainties.filter(u=>u!=='涉及联系人/对象信息缺失，未编造，请自行补充');
    draft.revisedAt=new Date(Date.now()).toISOString();
    if(!taskStore.runs.setDraft({id:runId,expectedVersion:draftVersion,draft,plannerMode:run.plannerMode,providerRequestId:run.providerRequestId,revisionId,revisionHash}).ok)return bad(409,'草案已被其他操作修改');
    resetAccumulated(runId);return readbackRun(taskStore,{runId,actor,memoryStore});
  });
}

function reconcileCompletedRun(taskStore, run, draftVersion) {
  // A task may commit before the process records the matching Run outcome.
  // Recover only the exact frozen draft already executed for this Run.
  if (['executing', 'failed'].includes(run.status) && run.taskId === planTaskId(run.operationId)) {
    const completed = taskStore.tasks.get(run.taskId);
    let result = completed?.result ?? null;
    if (result === null && typeof completed?.result_json === 'string') {
      try {
        result = JSON.parse(completed.result_json);
      } catch {
        return null;
      }
    }
    if (completed?.status === 'succeeded' && result?.runId === run.id && result?.draftVersion === draftVersion) {
      taskStore.runs.updateStatus({ id: run.id, status: 'succeeded', resultRef: run.taskId, error: auditWarningsOf(run).length ? run.error : null });
      return { ok: true, duplicate: true, reconciled: true, auditWarnings:auditWarningsOf(run), run: taskStore.runs.get(run.id), task: completed };
    }
  }
  return null;
}
function auditWarningsOf(run) {
  return typeof run.error==='string' && run.error.startsWith('audit_degraded:') ? run.error.slice(15).split(',').filter(Boolean) : [];
}

// 冻结草案的幂等执行体：确认与恢复共用，保证同 Run 重复执行结果一致（runId/draftVersion 回写供对账匹配）。
// 兄弟任务（第 2..N 件）：id = 主任务 id + '-' + 序号，存在即跳过（重复确认/对账重放都只建一次）。
async function ensureSiblingTasks(taskStore, run, draft, mainTaskId, workerId) {
  const parts = splitDraft(draft);
  if (!parts) return [];
  const ids = [];
  for (let i = 1; i < parts.length; i++) {
    const id = mainTaskId + '-' + i;
    ids.push(id);
    if (taskStore.tasks.get(id)) continue;
    const created = taskStore.tasks.create({ id, name: parts[i].title, description: draft.evidence.sourceText, status: 'queued',
      taskType: 'plan', labels: ['plan-item', mainTaskId], createdAt: new Date(Date.now()).toISOString() });
    if (created && created.ok === false) continue;
    const due = earliestDueOf(parts[i]);
    if (due.dueAt !== null) taskStore.tasks.update(id, { dueAt: due.dueAt, duePrecision: due.precision });
    const sub = parts[i];
    await runOne(taskStore, () => ({ ...planHandlerOf(run, sub)(), itemIndex: i, splitFrom: mainTaskId }),
      { workerId, taskId: id, operationId: run.operationId + '#' + i, now: Date.now });
  }
  return ids;
}

async function backfillSiblings(taskStore, run, workerId) {
  try {
    const frozen = readFrozenPlan(run);
    if (frozen.ok && run.taskId) await ensureSiblingTasks(taskStore, run, frozen.draft, run.taskId, workerId);
  } catch { /* 补建失败不改变确认结果，下次重复确认再补 */ }
}

function planHandlerOf(run, draft) {
  return () => ({
    ...completedPlanResult(draft, draft.evidence.sourceText),
    originalText: run.text, runId: run.id, draftVersion: run.draftVersion,
    schemaVersion: draft.schemaVersion, memoryRefs: run.memoryRefs || [],
  });
}

export async function confirmRun(taskStore,args) {
  return routeCandidateForCompletedPlan(await confirmRunCore(taskStore,args),args.actor);
}

async function confirmRunCore(taskStore,{runId,actor,draftVersion,workerId='run-worker',memoryStore=createMemoryStore()}) {
  const run=taskStore.runs.get(runId);if(!run)return bad(404,'run not found');
  if(run.actor!==actor)return bad(403,'not run owner');
  if(!Number.isInteger(draftVersion)||draftVersion<0)return bad(400,'draftVersion required');
  if(run.draftVersion!==draftVersion)return bad(409,'草案版本已变化，请重新预览');
  const reconciled = reconcileCompletedRun(taskStore, run, draftVersion);
  // 主任务已落、兄弟任务没来得及建（进程在两者之间退出）→ 重复确认/对账时补齐（幂等）
  if (reconciled) { await backfillSiblings(taskStore, run, workerId); return reconciled; }
  if(run.status==='succeeded'){await backfillSiblings(taskStore,run,workerId);return {ok:true,duplicate:true,auditWarnings:auditWarningsOf(run),run,task:run.taskId?taskStore.tasks.get(run.taskId):null};}
  if(!['previewing','awaiting_confirm'].includes(run.status))return bad(409,'当前Run状态不可确认');
  const checked=readFrozenPlan(run);if(!checked.ok)return checked;
  return memoryStore.withReferences(actor,run.memoryRefs||[],async()=>{
    // Let cancellation win before the atomic confirmation commit.
    await new Promise(resolve=>setImmediate(resolve));
    const context=resolveRunDraft(actor,run.memoryRefs||[],memoryStore,checked.draft);if(!context.ok)return context;
    const draft=context.draft;
    const taskId=planTaskId(run.operationId);
    // 拆分时主任务只承载第 1 件事（名字/到期/成果都是它的）；不拆时与此前逐字节一致
    const parts=splitDraft(draft);
    const mainDraft=parts?parts[0]:draft;
    const queuedTask={name:mainDraft.title,description:draft.evidence.sourceText};
    if(!taskStore.runs.claimDraft({id:runId,draftVersion,taskId,queuedTask}).ok)return bad(409,'草案已被确认或修改');
    // P1 补写：任务行 due_at（确认落库后按冻结草案事项最早时间写入；
    // 写失败仅缺该列，不改变确认结果；proactiveSpeak/brakePolicy 读端依赖此列）。
    const due = earliestDueOf(mainDraft);
    if (due.dueAt !== null) taskStore.tasks.update(taskId, { dueAt: due.dueAt, duePrecision: due.precision });
    const handler=planHandlerOf(run,mainDraft);
    const result=await runOne(taskStore,handler,{workerId,taskId,operationId:run.operationId,now:Date.now});
    const task=taskStore.tasks.get(taskId);
    if(!result.ok||task?.status!=='succeeded'){taskStore.runs.updateStatus({id:runId,status:'failed',error:result.error||'task_not_completed'});return {...bad(500,result.error||'task_not_completed'),run:taskStore.runs.get(runId),task};}
    const auditWarnings=[...new Set(result.auditWarnings||[])];
    const siblingTaskIds=await ensureSiblingTasks(taskStore,run,draft,taskId,workerId);
    taskStore.runs.updateStatus({id:runId,status:'succeeded',resultRef:taskId,error:auditWarnings.length?'audit_degraded:'+auditWarnings.join(','):null});
    return {ok:true,run:taskStore.runs.get(runId),task,auditWarnings,duplicate:!result.claimed,...(siblingTaskIds.length?{siblingTaskIds}:{})};
  });
}

export function cancelRun(taskStore,{runId,actor,draftVersion=undefined}) {
  const run=taskStore.runs.get(runId);if(!run)return bad(404,'run not found');if(run.actor!==actor)return bad(403,'not run owner');
  // R1（2026-12-13 DSH）：取消必须核对草案版本——旧草稿不得取消新草稿（Codex 交接单问题 1）。
  if(draftVersion!==undefined&&!Number.isInteger(draftVersion))return bad(400,'draftVersion invalid');
  if(Number.isInteger(draftVersion)&&run.draftVersion!==draftVersion)return bad(409,'草案版本已变化，请重新预览');
  if(run.status==='cancelled'){markCancelled(runId);return {ok:true,duplicate:true,run};}
  if(run.status==='executing'&&run.taskId&&taskStore.tasks.get(run.taskId))return bad(409,'执行已提交，请读取任务结果');
  if(['succeeded','failed'].includes(run.status))return bad(409,'run already finished: '+run.status);
  // 存储层原子核对（draft_version + 状态）：读回与写入之间不留竞争窗口；JSON 后端缺该方法时退回原路径。
  if(Number.isInteger(draftVersion)&&typeof taskStore.runs.cancelIfDraft==='function'){
    const c=taskStore.runs.cancelIfDraft({id:runId,draftVersion});
    if(!c.ok){const fresh=taskStore.runs.get(runId);return fresh&&fresh.draftVersion!==draftVersion?bad(409,'草案版本已变化，请重新预览'):bad(409,'当前Run状态不可取消');}
    markCancelled(runId);return {ok:true,run:taskStore.runs.get(runId)};
  }
  taskStore.runs.updateStatus({id:runId,status:'cancelled'});markCancelled(runId);return {ok:true,run:taskStore.runs.get(runId)};
}
export function retryRun(taskStore,{runId,actor}) {
  const run=taskStore.runs.get(runId);if(!run)return bad(404,'run not found');if(run.actor!==actor)return bad(403,'not run owner');
  const reconciled = reconcileCompletedRun(taskStore, run, run.draftVersion);
  if (reconciled) return routeCandidateForCompletedPlan(reconciled,actor);
  if(run.status!=='failed')return bad(409,'only failed run can retry, current: '+run.status);
  const existingTask = run.taskId ? taskStore.tasks.get(run.taskId) : null;
  if (existingTask && ['running','succeeded'].includes(existingTask.status)) return bad(409,'任务已有执行事实，请核对成果后恢复');
  if(!readFrozenPlan(run).ok)return bad(409,'没有可重放草案，请新建整理请求');
  if(run.taskId&&taskStore.tasks.get(run.taskId)?.status==='needs_reconciliation')return bad(409,'任务结果未知，需要对账，不能自动重试');
  taskStore.runs.updateStatus({id:runId,status:'previewing',error:null});clearCancelled(runId);return {ok:true,run:taskStore.runs.get(runId)};
}

export function recoverRun(taskStore, {runId, actor}) {
  const run = taskStore.runs.get(runId);
  if (!run) return bad(404, 'run not found');
  if (run.actor !== actor) return bad(403, 'not run owner');
  const reconciled = reconcileCompletedRun(taskStore, run, run.draftVersion);
  if (reconciled) return routeCandidateForCompletedPlan(reconciled,actor);
  if (run.status === 'succeeded') return routeCandidateForCompletedPlan({ok:true, duplicate:true, auditWarnings:auditWarningsOf(run), run, task:run.taskId ? taskStore.tasks.get(run.taskId) : null},actor);
  return bad(409, '尚无匹配的已完成成果，不能恢复为成功');
}

// 业务断点恢复（显式 recover 续跑）：
// Run 已 executing、任务已 queued（确认事务已提交、Worker 认领前进程退出）或 running 且租约过期时，
// 通过 Worker 原子认领（claimQueued 的 lease_token fencing 保持并发唯一）继续原任务，复用冻结草案。
// 已有成功结果直接复用（reconcileCompletedRun）；结果未知 → needs_reconciliation 对账，绝不自动成功。
export async function resumeRun(taskStore,{runId,actor,workerId='recover-worker',memoryStore=createMemoryStore()}) {
  const base=recoverRun(taskStore,{runId,actor});
  if(base.ok||base.status!==409)return base;
  const run=taskStore.runs.get(runId);
  if(run.status==='executing'&&run.taskId===planTaskId(run.operationId)&&run.draftVersion>=1){
    const task=taskStore.tasks.get(run.taskId);
    if(!task)return bad(409,'任务缺失，无法恢复','task_missing');
    if(task.status==='needs_reconciliation')return {...bad(409,'任务结果未知，需要对账','reconciliation_required'),run,task,receiptStatus:'unknown'};
    if(!['queued','running'].includes(task.status))return base;
    const checked=readFrozenPlan(run);if(!checked.ok)return checked;
    return memoryStore.withReferences(actor,run.memoryRefs||[],async()=>{
      const context=resolveRunDraft(actor,run.memoryRefs||[],memoryStore,checked.draft);if(!context.ok)return context;
      const draft=context.draft;
      const result=await runOne(taskStore,planHandlerOf(run,draft),{workerId,taskId:run.taskId,operationId:run.operationId,now:Date.now});
      const after=taskStore.tasks.get(run.taskId);
      if(result.claimed&&result.ok&&after?.status==='succeeded'){
        const auditWarnings=[...new Set(result.auditWarnings||[])];
        taskStore.runs.updateStatus({id:runId,status:'succeeded',resultRef:run.taskId,error:auditWarnings.length?'audit_degraded:'+auditWarnings.join(','):null});
        return routeCandidateForCompletedPlan({ok:true,recovered:true,run:taskStore.runs.get(runId),task:after,auditWarnings},actor);
      }
      if(result.claimed&&!result.ok){
        if(after?.status==='needs_reconciliation'){
          // 结果未知：任务已转对账；Run 保持 executing 等待对账结果，不冒称失败/成功
          return {...bad(409,'任务结果未知，需要对账','reconciliation_required'),run:taskStore.runs.get(runId),task:after,receiptStatus:result.receiptStatus};
        }
        taskStore.runs.updateStatus({id:runId,status:'failed',error:result.error||'task_not_completed'});
        return {...bad(500,result.error||'task_not_completed'),run:taskStore.runs.get(runId),task:after};
      }
      // 本次未认领：已被并发 recover 接管
      const reconciled=reconcileCompletedRun(taskStore,run,run.draftVersion);
      if(reconciled)return routeCandidateForCompletedPlan(reconciled,actor);
      const current=taskStore.tasks.get(run.taskId);
      if(current?.status==='needs_reconciliation')return {...bad(409,'任务结果未知，需要对账','reconciliation_required'),run:taskStore.runs.get(runId),task:current};
      if(current?.status==='running')return bad(409,'任务已被接管，正在执行，请稍后读回','task_in_flight');
      return bad(409,'任务状态不可恢复为成功','task_not_recoverable');
    });
  }
  return base;
}
