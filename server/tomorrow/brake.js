import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from './feedback.js';

export const BRAKE_RULES = Object.freeze([
  { ruleId:'brake-01', code:'user_muted', label:'任务静音' },
  { ruleId:'brake-02', code:'suppressed', label:'主题屏蔽' },
  { ruleId:'brake-03', code:'exec_failed', label:'执行未成功' },
  { ruleId:'brake-04', code:'user_deferred', label:'稍后提醒' },
  { ruleId:'brake-05', code:'not_now', label:'当前时机' },
  { ruleId:'brake-06', code:'user_dismiss', label:'已忽略' },
  { ruleId:'brake-07', code:'user_not_interested', label:'不感兴趣' },
  { ruleId:'brake-08', code:'candidate_ineligible', label:'候选不可投递' },
  { ruleId:'brake-99', code:'unclassified', label:'待核实的暂缓' },
].map(Object.freeze));

const validId = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 512 && !value.includes('\0');
export const brakeRuleForCode = code => BRAKE_RULES.find(rule => rule.code === code) || null;
export function brakeRecordOf({ taskId, gate } = {}) {
  if (!gate || typeof gate !== 'object' || gate.hold !== true) return null;
  const rule = brakeRuleForCode(gate.code) || brakeRuleForCode('unclassified');
  const reason = typeof gate.reason === 'string' && gate.reason.trim()
    ? gate.reason : '当前条件尚未满足，需要你确认这条是否应该告诉你';
  return { object:'brake', taskId, hold:true, code:gate.code, brakeRuleId:rule.ruleId,
    reason:reason.length >= 4 && ![gate.code,rule.ruleId,rule.label].includes(reason) ? reason : '暂缓原因：' + reason,
    negotiable:true, feedbackAction:{ label:'这条其实该告诉我', method:'POST', path:'/api/tomorrow/brakes/override', body:{taskId} } };
}

export function withBrake(taskId, gate) {
  const record = brakeRecordOf({taskId,gate});
  return record ? {...gate,...record} : gate;
}

const fail = () => ({ok:false,code:'brake.storage_error',message:'刹车协商记录不可用，请稍后重试'});
const invalid = () => ({ok:false,code:'brake.invalid_input',message:'需要有效的账号与任务编号'});
const signature = gate => typeof gate?.contextKey === 'string' ? gate.contextKey : null;
const clock = now => typeof now === 'function' ? now() : now;
export const brakePath = () => process.env.TOMORROW_BRAKE_PATH || path.join(process.env.STORE_DATA_DIR || path.join(process.cwd(),'data'),'brake.json');

export function createBrakeStore({filePath=brakePath(),now=Date.now}={}) {
  const evaluated = new Map();
  const key = (actor,taskId) => JSON.stringify([actor,taskId]);
  const read = () => {
    let state;
    try {state=JSON.parse(fs.readFileSync(filePath,'utf8'));}
    catch(error) {if(error.code==='ENOENT')return {version:1,overrides:[]};throw error;}
    if(state?.version!==1 || !Array.isArray(state.overrides) || state.overrides.some(row=>
      !validId(row?.actor)||!validId(row?.taskId)||!Number.isFinite(Date.parse(row.acceptedAt))||
      (row.contextKey!==null&&typeof row.contextKey!=='string')||
      (row.expiresAt!==null&&!Number.isFinite(Date.parse(row.expiresAt))))) throw new Error('Invalid brake state');
    if(new Set(state.overrides.map(row=>key(row.actor,row.taskId))).size!==state.overrides.length)throw new Error('Duplicate brake override');
    return state;
  };
  const active = (row,gate) => row && row.contextKey===signature(gate) &&
    (row.expiresAt===null || clock(now)<Date.parse(row.expiresAt));
  const evaluate = ({actor,taskId,gate}={}) => {
    const record=brakeRecordOf({taskId,gate});if(!record)return null;
    evaluated.set(key(actor,taskId),gate);
    const row=read().overrides.find(row=>row.actor===actor&&row.taskId===taskId);
    return active(row,gate) ? {...record,hold:false,overridden:true,acceptedAt:row.acceptedAt} : record;
  };
  return {
    evaluate,
    listOverrides({actor}={}) {return read().overrides.filter(row=>row.actor===actor).map(row=>({...row}));},
    acceptManualOverride({actor,taskId,gate,expiresAt=null}={}) {
      if(!validId(actor)||!validId(taskId)||(expiresAt!==null&&!Number.isFinite(Date.parse(expiresAt))))return invalid();
      try {
        return withFileLock(filePath,()=>{
          const state=read(),basis=gate||evaluated.get(key(actor,taskId));
          const current=state.overrides.find(row=>row.actor===actor&&row.taskId===taskId);
          const contextKey=signature(basis);
          const duplicate=!!current && current.contextKey===contextKey && active(current,basis);
          const override=duplicate?current:{actor,taskId,acceptedAt:new Date(clock(now)).toISOString(),contextKey,expiresAt};
          if(!duplicate){
            state.overrides=state.overrides.filter(row=>!(row.actor===actor&&row.taskId===taskId));state.overrides.push(override);
            if(!persistStateAtomic(filePath,state).ok)return fail();
          }
          const record=brakeRecordOf({taskId,gate:basis||{hold:true,code:'unclassified',reason:'你明确要求这条应该告诉你，后续仍可重新评估'}});
          return {ok:true,override:{...override},record:{...record,hold:false,overridden:true},duplicate};
        });
      } catch {return fail();}
    },
    revoke({actor,taskId}={}) {
      if(!validId(actor)||!validId(taskId))return invalid();
      try {return withFileLock(filePath,()=>{
        const state=read(),before=state.overrides.length;
        state.overrides=state.overrides.filter(row=>!(row.actor===actor&&row.taskId===taskId));
        if(state.overrides.length===before)return {ok:true,removed:false};
        return persistStateAtomic(filePath,state).ok?{ok:true,removed:true}:fail();
      });} catch{return fail();}
    },
  };
}

export const acceptManualOverride = input => createBrakeStore().acceptManualOverride(input);
